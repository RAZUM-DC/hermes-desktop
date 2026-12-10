#Requires -Version 5.1
<#
.SYNOPSIS
  Ставит или обновляет «РАЗУМ Ассистент» (msi, на весь компьютер) из общей папки.

.DESCRIPTION
  Запускается задачей планировщика от SYSTEM. Задачу раздаёт групповая политика
  (Group Policy Preferences → Scheduled Tasks), поэтому перезагрузка не нужна:
  задача появляется при фоновом обновлении политики (до ~2 часов) и сразу
  срабатывает по триггеру «При создании или изменении задачи».

  Что делает:
    1. Читает <Share>\current.json — какую версию ставить (его пишет
       RazumAssistant-Sync.ps1).
    2. Если в <Share> лежит pause.txt — ничего не делает (рубильник).
    3. Сравнивает с установленной версией (по UpgradeCode пакета, через
       Windows Installer). Та же или новее — выходит.
    4. Копирует msi в C:\ProgramData\RazumAssistant\cache, сверяет SHA-256 из
       current.json и подпись (сертификат CN=Razum по отпечатку).
    5. Если установленная копия приложения сейчас запущена — откладывает
       обновление до следующего срабатывания (при включении ПК — точно успеет).
       Первую установку не откладывает.
    6. msiexec /i … /qn /norestart, проверяет результат.

  Журналы: C:\ProgramData\RazumAssistant\deploy.log, msi-<версия>.log и журнал
  событий Windows «Приложение», источник RazumAssistantDeploy.
  Необязательно: <Share>\status\<ИМЯ_ПК>.json — если у компьютеров есть право
  записи в папку status.

.PARAMETER Share
  Папка раздачи, например \\razum.local\soft\RazumAssistant.

.PARAMETER Force
  Ставить, даже если приложение запущено.

.PARAMETER DryRun
  Всё проверить (версии, хэш, подпись) и записать в журнал, но не ставить.

.PARAMETER JitterMinutes
  Случайная пауза перед загрузкой, чтобы ПК не качали из общей папки разом.
  В первые 15 минут после включения ПК пауза не делается.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File \\srv\soft\RazumAssistant\scripts\RazumAssistant-Install.ps1 -Share \\srv\soft\RazumAssistant
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Share,
    [switch]$Force,
    [switch]$DryRun,
    [ValidateRange(0, 240)][int]$JitterMinutes = 20,
    [string]$WorkDir = (Join-Path $env:ProgramData 'RazumAssistant')
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# --- константы пакета ---------------------------------------------------------
# UpgradeCode не меняется между версиями (выводится из appId tools.razum.hermes-desktop).
$UpgradeCode = '{B3929F3E-71E0-5DB7-B65E-525DA7BF3BFD}'
# Отпечатки сертификатов, которыми подписаны релизы (CN=Razum, O=Razum, C=RU;
# до 23.09.2031). Тот же список, что в src/main/app/update-signature.ts.
$PinnedThumbprints = @('DCDEB567CE9D0D723BBF68DF2663BA19BC409AD6')
$ExeName = 'hermes-agent.exe'
$EventSource = 'RazumAssistantDeploy'

$LogFile = Join-Path $WorkDir 'deploy.log'
$CacheDir = Join-Path $WorkDir 'cache'

# --- журнал ------------------------------------------------------------------
function Initialize-Log {
    if (-not (Test-Path $WorkDir)) { New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null }
    if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 1MB)) {
        Move-Item -Path $LogFile -Destination "$LogFile.1" -Force
    }
    try {
        if (-not [System.Diagnostics.EventLog]::SourceExists($EventSource)) {
            New-EventLog -LogName Application -Source $EventSource
        }
        $script:EventLogOk = $true
    } catch { $script:EventLogOk = $false }
}

function Write-Log {
    param([string]$Message, [ValidateSet('Info', 'Warn', 'Error')][string]$Level = 'Info', [int]$EventId = 0)
    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level.ToUpper(), $Message
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Verbose $line
    if ($EventId -and $script:EventLogOk) {
        $type = @{ Info = 'Information'; Warn = 'Warning'; Error = 'Error' }[$Level]
        try { Write-EventLog -LogName Application -Source $EventSource -EventId $EventId -EntryType $type -Message $Message } catch { }
    }
}

function Write-Status {
    param([string]$Result, [string]$Installed, [string]$Target, [string]$Detail = '')
    $dir = Join-Path $Share 'status'
    if (-not (Test-Path $dir)) { return }
    try {
        $obj = [ordered]@{
            computer  = $env:COMPUTERNAME
            time      = (Get-Date).ToString('s')
            result    = $Result
            installed = $Installed
            target    = $Target
            detail    = $Detail
        }
        $obj | ConvertTo-Json | Set-Content -Path (Join-Path $dir "$($env:COMPUTERNAME).json") -Encoding UTF8
    } catch { }  # статус — необязательная вещь, без права записи просто пропускаем
}

# --- версии --------------------------------------------------------------------
function ConvertTo-FullVersion {
    # «0.7.20» и «0.7.20.0» должны быть равны: у System.Version отсутствующая часть = -1.
    param([string]$Text)
    $parts = @($Text.Trim().Split('.') | ForEach-Object { [int]$_ })
    while ($parts.Count -lt 4) { $parts += 0 }
    return New-Object System.Version($parts[0], $parts[1], $parts[2], $parts[3])
}

function Get-InstalledVersion {
    # Ищем по UpgradeCode — так находится любая версия пакета, независимо от ProductCode.
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $codes = $installer.RelatedProducts($UpgradeCode)
    $best = $null
    for ($i = 0; $i -lt $codes.Count; $i++) {
        $v = $installer.ProductInfo($codes.Item($i), 'VersionString')
        if ($v) {
            $fv = ConvertTo-FullVersion $v
            if (($null -eq $best) -or ($fv -gt $best)) { $best = $fv }
        }
    }
    return $best
}

function Test-AppRunning {
    # Только копия из Program Files (msi). Копия из профиля пользователя (setup.exe)
    # установке не мешает — это другие файлы.
    $procs = @(Get-CimInstance Win32_Process -Filter "Name='$ExeName'" -ErrorAction SilentlyContinue)
    foreach ($p in $procs) {
        $path = $p.ExecutablePath
        if ($path -and ($path -like "$env:ProgramFiles\*")) { return $true }
    }
    return $false
}

function Test-PackageSignature {
    param([string]$Path)
    $sig = Get-AuthenticodeSignature -FilePath $Path
    # Корень у самоподписанного CN=Razum на ПК может быть не доверенным —
    # тогда статус UnknownError/NotTrusted. Целостность подтверждают отпечаток
    # и SHA-256; подмену содержимого даст HashMismatch, его не пропускаем.
    $okStatus = @('Valid', 'UnknownError', 'NotTrusted')
    if ($okStatus -notcontains [string]$sig.Status) {
        throw "подпись пакета не принята: статус $($sig.Status)"
    }
    if ($null -eq $sig.SignerCertificate) { throw 'пакет не подписан' }
    $tp = $sig.SignerCertificate.Thumbprint.ToUpperInvariant()
    if ($PinnedThumbprints -notcontains $tp) { throw "пакет подписан чужим сертификатом ($tp)" }
}

function Read-Manifest {
    $manifestPath = Join-Path $Share 'current.json'
    if (-not (Test-Path $manifestPath)) { throw "нет $manifestPath" }
    $m = Get-Content -Path $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($k in 'version', 'file', 'sha256') {
        if (-not ($m.PSObject.Properties.Name -contains $k) -or [string]::IsNullOrWhiteSpace([string]$m.$k)) {
            throw "в current.json нет поля $k"
        }
    }
    if ($m.version -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') { throw "странная версия в current.json: $($m.version)" }
    if ($m.sha256 -notmatch '^[0-9a-fA-F]{64}$') { throw 'sha256 в current.json не похож на SHA-256' }
    # Путь — только внутри Share: без «..», без абсолютных путей.
    $rel = ([string]$m.file).Replace('/', '\')
    if ($rel -match '(^|\\)\.\.(\\|$)' -or [System.IO.Path]::IsPathRooted($rel)) { throw "недопустимый путь в current.json: $rel" }
    return [pscustomobject]@{
        Version = [string]$m.version
        Path    = Join-Path $Share $rel
        Sha256  = ([string]$m.sha256).ToUpperInvariant()
    }
}

# --- основной ход ----------------------------------------------------------------
$mutex = New-Object System.Threading.Mutex($false, 'Global\RazumAssistantDeploy')
$haveMutex = $false
$exitCode = 0
try {
    Initialize-Log
    $haveMutex = $mutex.WaitOne(0)
    if (-not $haveMutex) { Write-Log 'уже идёт другой запуск — выходим'; exit 0 }

    $mode = if ($DryRun) { ' (DryRun)' } else { '' }
    Write-Log "старт$mode; Share=$Share"

    if (Test-Path (Join-Path $Share 'pause.txt')) {
        Write-Log 'в папке раздачи лежит pause.txt — установка приостановлена' -EventId 1002
        Write-Status -Result 'paused' -Installed '' -Target ''
        exit 0
    }

    $manifest = Read-Manifest
    $target = ConvertTo-FullVersion $manifest.Version
    $installed = Get-InstalledVersion
    $installedText = if ($installed) { $installed.ToString() } else { 'нет' }
    Write-Log "установлено: $installedText; к установке: $target"

    if ($installed -and ($installed -ge $target)) {
        Write-Log 'установлена та же или более новая версия — ничего не делаем'
        Write-Status -Result 'up-to-date' -Installed $installedText -Target $target.ToString()
        exit 0
    }

    if ($installed -and -not $Force -and (Test-AppRunning)) {
        Write-Log "приложение запущено — обновление до $target отложено" -Level Warn -EventId 1001
        Write-Status -Result 'deferred' -Installed $installedText -Target $target.ToString() -Detail 'app running'
        exit 0
    }

    # Пауза, чтобы сотни ПК не тянули ~170 МБ из общей папки одновременно.
    $uptimeMin = ((Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime).TotalMinutes
    if ($JitterMinutes -gt 0 -and $uptimeMin -gt 15 -and -not $DryRun) {
        $sec = Get-Random -Minimum 0 -Maximum ($JitterMinutes * 60)
        Write-Log "пауза $sec с перед загрузкой"
        Start-Sleep -Seconds $sec
    }

    # Копия в локальный кэш: msiexec не должен зависеть от сети посреди установки.
    if (-not (Test-Path $manifest.Path)) { throw "в папке раздачи нет пакета $($manifest.Path)" }
    $verCache = Join-Path $CacheDir $manifest.Version
    if (-not (Test-Path $verCache)) { New-Item -ItemType Directory -Path $verCache -Force | Out-Null }
    $local = Join-Path $verCache (Split-Path $manifest.Path -Leaf)
    $needCopy = $true
    if (Test-Path $local) {
        $needCopy = ((Get-FileHash -Path $local -Algorithm SHA256).Hash -ne $manifest.Sha256)
    }
    if ($needCopy) {
        Copy-Item -Path $manifest.Path -Destination "$local.part" -Force
        Move-Item -Path "$local.part" -Destination $local -Force
    }
    $hash = (Get-FileHash -Path $local -Algorithm SHA256).Hash
    if ($hash -ne $manifest.Sha256) { throw "SHA-256 пакета не совпал с current.json ($hash)" }
    Test-PackageSignature -Path $local
    Write-Log 'пакет проверен: SHA-256 и подпись CN=Razum'

    if ($DryRun) {
        Write-Log 'DryRun — установку не запускаем'
        exit 0
    }

    $msiLog = Join-Path $WorkDir "msi-$($manifest.Version).log"
    $msiArgs = @('/i', "`"$local`"", '/qn', '/norestart', 'REBOOT=ReallySuppress', '/l*v', "`"$msiLog`"")
    Write-Log "msiexec $($msiArgs -join ' ')"
    $p = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList $msiArgs -Wait -PassThru
    $code = $p.ExitCode

    switch ($code) {
        0 { }
        3010 { Write-Log 'msiexec: нужна перезагрузка, чтобы заменить занятые файлы (3010)' -Level Warn }
        1618 {
            Write-Log 'идёт другая установка Windows Installer (1618) — попробуем в следующий раз' -Level Warn -EventId 1001
            Write-Status -Result 'deferred' -Installed $installedText -Target $target.ToString() -Detail 'msiexec 1618'
            exit 0
        }
        default { throw "msiexec завершился с кодом $code, подробности в $msiLog" }
    }

    $after = Get-InstalledVersion
    if (-not $after -or $after -lt $target) { throw "после установки версия $after, ожидали $target" }
    Write-Log "установлена версия $after" -EventId 1000
    Write-Status -Result 'installed' -Installed $after.ToString() -Target $target.ToString()

    # Старые пакеты в кэше больше не нужны.
    Get-ChildItem -Path $CacheDir -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne $manifest.Version } |
        ForEach-Object { Remove-Item -Path $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
}
catch {
    $exitCode = 1
    $msg = "ошибка: $($_.Exception.Message)"
    try { Write-Log $msg -Level Error -EventId 2000 } catch { }
    try { Write-Status -Result 'error' -Installed '' -Target '' -Detail $_.Exception.Message } catch { }
}
finally {
    if ($haveMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
exit $exitCode
