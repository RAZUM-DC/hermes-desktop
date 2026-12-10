#Requires -Version 5.1
<#
.SYNOPSIS
  Ставит или обновляет «РАЗУМ Ассистент» (msi, на весь компьютер) из папки раздачи.

.DESCRIPTION
  Запускается задачей планировщика от SYSTEM. Задачу раздаёт групповая политика
  (Group Policy Preferences → Назначенные задания), поэтому перезагрузка не нужна:
  задача появляется при фоновом обновлении политики (до ~2 часов) и срабатывает
  по триггеру «При создании или изменении задачи».

  Ход:
    1. <Share>\pause.txt — ничего не делать (рубильник).
    2. <Share>\current.json (или current-pilot.json для -Ring Pilot) — какую
       версию ставить; его пишет RazumAssistant-Sync.ps1.
    3. Установленная версия — по UpgradeCode пакета через Windows Installer.
       Та же — выход. Новее и в папке нет allow-downgrade.txt — выход; есть —
       удалить и поставить указанную (откат).
    4. Пакет заранее копируется в защищённую папку C:\ProgramData\RazumAssistant
       (только SYSTEM и администраторы) — даже если приложение сейчас открыто,
       чтобы при следующей возможности установка заняла секунды. Файл держится
       открытым (остальным — только чтение) до конца msiexec. Сверяются SHA-256
       из манифеста, подпись (CN=Razum по отпечатку, цепочка — как в самом
       приложении), UpgradeCode и ProductVersion внутри msi.
    5. Перед установкой — ещё раз pause.txt и запущено ли приложение (любой
       процесс из C:\Program Files\hermes-agent). Запущено — обновление
       откладывается; с -StopRunningApp приложение закрывается. Первая
       установка не откладывается.
    6. msiexec /i … /qn /norestart; проверка версии после установки.

  Журналы: C:\ProgramData\RazumAssistant\deploy.log, msi-<версия>.log, журнал
  событий «Приложение», источник RazumAssistantDeploy (1000 установлено,
  1001 отложено, 1002 пауза, 1003 нужна перезагрузка, 1004 откат, 1005 рабочая
  папка была чужой и отложена в сторону, 2000 ошибка).
  Необязательно: <Share>\status\<ИМЯ_ПК>.json, если у компьютеров есть право
  записи в папку status (сводка для информации, не для решений).

.PARAMETER Share
  Папка раздачи пакетов, например \\ast-fs\soft\RazumAssistant.

.PARAMETER Ring
  Main (по умолчанию) — current.json; Pilot — current-pilot.json.

.PARAMETER StopRunningApp
  Если приложение запущено — закрыть его перед установкой. Для вечернего триггера.
  Обратно оно не запускается: стартует при следующем входе (автозапуск) или вручную.

.PARAMETER DryRun
  Всё проверить (версии, хэш, подпись, свойства msi) и записать в журнал, но не
  ставить. Из повышенной консоли — как есть; без прав администратора — только
  с -WorkDir в свою папку.

.PARAMETER JitterMinutes
  Случайная пауза перед загрузкой, чтобы ПК не качали из папки раздачи разом.
  В первые 15 минут после включения ПК пауза не делается.

.EXAMPLE
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \\razum.local\NETLOGON\RazumAssistant\RazumAssistant-Install.ps1 -Share \\ast-fs\soft\RazumAssistant
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Share,
    [ValidateSet('Main', 'Pilot')][string]$Ring = 'Main',
    [switch]$StopRunningApp,
    [switch]$DryRun,
    [ValidateRange(0, 240)][int]$JitterMinutes = 20,
    [string]$WorkDir
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# --- константы пакета ---------------------------------------------------------
# UpgradeCode не меняется между версиями (выводится из appId tools.razum.hermes-desktop).
$UpgradeCode = '{B3929F3E-71E0-5DB7-B65E-525DA7BF3BFD}'
# Отпечатки сертификатов подписи релизов (CN=Razum, O=Razum, C=RU; до 23.09.2031).
# Тот же список, что в src/main/app/update-signature.ts и RazumAssistant-Sync.ps1.
$PinnedThumbprints = @('DCDEB567CE9D0D723BBF68DF2663BA19BC409AD6')
$EventSource = 'RazumAssistantDeploy'
# Каталог установки msi (APPLICATIONFOLDER = ProgramFiles64Folder\hermes-agent).
# ProgramW6432 — чтобы не промахнуться, если скрипт случайно запустят 32-битным.
$ProgramFiles64 = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
$InstallDir = Join-Path $ProgramFiles64 'hermes-agent'

$DefaultWorkDir = Join-Path $env:ProgramData 'RazumAssistant'
if (-not $WorkDir) { $WorkDir = $DefaultWorkDir }
$LogFile = Join-Path $WorkDir 'deploy.log'
$CacheDir = Join-Path $WorkDir 'cache'
$script:EventLogOk = $false
$script:LogReady = $false
$script:MovedAside = $null

# --- журнал ------------------------------------------------------------------
function Write-Log {
    # Файл и журнал событий — независимо: сбой одного не глушит другое.
    param([string]$Message, [ValidateSet('Info', 'Warn', 'Error')][string]$Level = 'Info', [int]$EventId = 0)
    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level.ToUpper(), $Message
    Write-Verbose $line
    if ($script:LogReady) { try { Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 } catch { } }
    if ($EventId -and $script:EventLogOk) {
        $type = @{ Info = 'Information'; Warn = 'Warning'; Error = 'Error' }[$Level]
        try { Write-EventLog -LogName Application -Source $EventSource -EventId $EventId -EntryType $type -Message $Message } catch { }
    }
}

function Initialize-EventLog {
    try {
        if (-not [System.Diagnostics.EventLog]::SourceExists($EventSource)) {
            New-EventLog -LogName Application -Source $EventSource
        }
        $script:EventLogOk = $true
    } catch { $script:EventLogOk = $false }
}

function Get-ErrorText {
    # Ошибки COM приходят обёрнутыми в TargetInvocationException — показываем суть.
    param($Exception)
    $e = $Exception
    while ($e.InnerException -and ($e -is [System.Reflection.TargetInvocationException] -or $e -is [System.Management.Automation.MethodInvocationException])) {
        $e = $e.InnerException
    }
    return $e.Message
}

function Write-Status {
    param([string]$Result, [string]$Installed = '', [string]$Target = '', [string]$Detail = '')
    if ($DryRun) { return }
    $dir = Join-Path $Share 'status'
    if (-not (Test-Path -LiteralPath $dir)) { return }
    try {
        $json = [ordered]@{
            computer = $env:COMPUTERNAME; time = (Get-Date).ToString('s'); ring = $Ring
            result = $Result; installed = $Installed; target = $Target; detail = $Detail
        } | ConvertTo-Json
        [System.IO.File]::WriteAllText((Join-Path $dir "$($env:COMPUTERNAME).json"), $json, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }  # без права записи в status просто пропускаем
}

# --- рабочая папка: только SYSTEM и администраторы ----------------------------
# В C:\ProgramData любой пользователь может создавать папки и файлы и владеет
# созданным. Если рабочая папка (или что-то в ней) не наша — пользователь мог
# подложить файл или junction и подменить пакет между проверкой и msiexec.
$SidSystem = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
$SidAdmins = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')

function Test-Privileged {
    $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    return ($id.User -eq $SidSystem) -or
        (New-Object System.Security.Principal.WindowsPrincipal($id)).IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-TrustedItem {
    # $true — наш; $false — чужой или не удалось проверить; $null — исчез (параллельный запуск).
    param([string]$Path)
    try {
        $item = Get-Item -LiteralPath $Path -Force
        if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
        $owner = (Get-Acl -LiteralPath $Path).GetOwner([System.Security.Principal.SecurityIdentifier])
        # Своя учётка тоже годится: скрипт и так работает от SYSTEM или администратора.
        return ($owner -eq $SidSystem -or $owner -eq $SidAdmins -or $owner -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().User)
    } catch {
        if (-not (Test-Path -LiteralPath $Path)) { return $null }
        return $false
    }
}

function Test-TrustedTree {
    # Обход вручную: Get-ChildItem -Recurse в 5.1 заходит внутрь junction.
    param([string]$Path)
    try { $children = @(Get-ChildItem -LiteralPath $Path -Force) } catch { return (-not (Test-Path -LiteralPath $Path)) }
    foreach ($child in $children) {
        $t = Test-TrustedItem $child.FullName
        if ($null -eq $t) { continue }
        if (-not $t) { return $false }
        if ($child.PSIsContainer -and -not (Test-TrustedTree $child.FullName)) { return $false }
    }
    return $true
}

function New-ProtectedDirectorySecurity {
    $sec = New-Object System.Security.AccessControl.DirectorySecurity
    $sec.SetAccessRuleProtection($true, $false)       # без наследования от ProgramData
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    foreach ($sid in $SidSystem, $SidAdmins) {
        $sec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', $inherit, 'None', 'Allow')))
    }
    return $sec
}

function Initialize-WorkDir {
    if (-not (Test-Privileged)) {
        # Без прав администратора ставить нечем, а защищать папку незачем — атака
        # имеет смысл только против SYSTEM. Разрешаем лишь проверку в своей папке.
        if (-not $DryRun) { throw 'нужны права SYSTEM или администратора (без них — только -DryRun -WorkDir <своя папка>)' }
        if ($WorkDir -eq $DefaultWorkDir) { throw "без прав администратора укажите -WorkDir: $DefaultWorkDir должна принадлежать SYSTEM" }
        if (-not (Test-Path -LiteralPath $WorkDir)) { New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null }
        return
    }
    if (Test-Path -LiteralPath $WorkDir) {
        if (-not ((Test-TrustedItem $WorkDir) -eq $true -and (Test-TrustedTree $WorkDir))) {
            # Переименование не идёт по ссылкам; удалять чужое дерево от SYSTEM не будем.
            $name = '{0}.untrusted-{1}' -f (Split-Path $WorkDir -Leaf), (Get-Date -Format 'yyyyMMddHHmmssfff')
            try { Rename-Item -LiteralPath $WorkDir -NewName $name }
            catch { throw "рабочая папка $WorkDir чужая и её не удалось отодвинуть: $(Get-ErrorText $_.Exception)" }
            $script:MovedAside = Join-Path (Split-Path $WorkDir -Parent) $name
        }
    }
    if (-not (Test-Path -LiteralPath $WorkDir)) {
        # Создаём сразу с нужными правами — без окна, когда папка наследует права ProgramData.
        [void][System.IO.Directory]::CreateDirectory($WorkDir, (New-ProtectedDirectorySecurity))
    } else {
        $acl = Get-Acl -LiteralPath $WorkDir
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRuleSpecific($rule) }
        foreach ($rule in (New-ProtectedDirectorySecurity).Access) { $acl.AddAccessRule($rule) }
        Set-Acl -LiteralPath $WorkDir -AclObject $acl
    }
    # После выставления прав подложить уже ничего нельзя — проверяем, что и раньше не успели.
    if (-not ((Test-TrustedItem $WorkDir) -eq $true -and (Test-TrustedTree $WorkDir))) {
        throw "в рабочей папке $WorkDir чужие файлы или ссылки — установка прервана"
    }
}

# --- Windows Installer ----------------------------------------------------------
function Invoke-Com {
    # У объектов WindowsInstaller нет библиотеки типов для PowerShell: прямой синтаксис
    # вроде $list.Count молча даёт $null — поэтому только InvokeMember. Запятая — чтобы
    # коллекции (StringList) не разворачивались при возврате из функции.
    param($Object, [string]$Name, [object[]]$Arguments = @(), [string]$Kind = 'InvokeMethod')
    return , ($Object.GetType().InvokeMember($Name, [System.Reflection.BindingFlags]$Kind, $null, $Object, $Arguments))
}

function New-Installer { return New-Object -ComObject WindowsInstaller.Installer }

function ConvertTo-FullVersion {
    # «0.7.20» и «0.7.20.0» должны быть равны: у System.Version отсутствующая часть = -1.
    param([string]$Text)
    $parts = @($Text.Trim().Split('.') | ForEach-Object { [int]$_ })
    while ($parts.Count -lt 4) { $parts += 0 }
    return New-Object System.Version($parts[0], $parts[1], $parts[2], $parts[3])
}

function Get-InstalledProducts {
    # Все установленные версии пакета по UpgradeCode: @( @{Code; Version} ).
    $installer = New-Installer
    $codes = Invoke-Com $installer 'RelatedProducts' @($UpgradeCode) 'GetProperty'
    $count = Invoke-Com $codes 'Count' @() 'GetProperty'
    $list = @()
    for ($i = 0; $i -lt $count; $i++) {
        $code = Invoke-Com $codes 'Item' @($i) 'GetProperty'
        $v = Invoke-Com $installer 'ProductInfo' @($code, 'VersionString') 'GetProperty'
        if ($v) { $list += [pscustomobject]@{ Code = $code; Version = (ConvertTo-FullVersion $v) } }
    }
    return , $list
}

function Get-MaxVersion {
    param([object[]]$Products)
    $best = $null
    foreach ($p in $Products) { if (($null -eq $best) -or ($p.Version -gt $best)) { $best = $p.Version } }
    return $best
}

function Get-MsiProperties {
    # UpgradeCode и ProductVersion из самого пакета (база открывается только на чтение).
    param([string]$Path)
    $installer = New-Installer
    $db = Invoke-Com $installer 'OpenDatabase' @($Path, 0)
    $view = Invoke-Com $db 'OpenView' @("SELECT ``Property``, ``Value`` FROM ``Property`` WHERE ``Property`` = 'UpgradeCode' OR ``Property`` = 'ProductVersion'")
    $props = @{}
    try {
        [void](Invoke-Com $view 'Execute')
        while ($true) {
            $rec = Invoke-Com $view 'Fetch'
            if ($null -eq $rec) { break }
            $props[(Invoke-Com $rec 'StringData' @(1) 'GetProperty')] = (Invoke-Com $rec 'StringData' @(2) 'GetProperty')
            [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($rec)
        }
        [void](Invoke-Com $view 'Close')
    } finally {
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($view)
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($db)
    }
    return $props
}

# --- проверки ---------------------------------------------------------------------
function Get-AppProcesses {
    # Процессы из каталога установки msi (приложение и его companion/коннекторы).
    # $null — не удалось узнать; вызывающий считает это «запущено».
    try {
        $prefix = $InstallDir.TrimEnd('\') + '\'
        return , @(Get-CimInstance Win32_Process | Where-Object {
                $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
            })
    } catch { return $null }
}

function Test-PackageSignature {
    # Как src/main/app/update-signature.ts: подпись цела, подписант — закреплённый
    # отпечаток, а от цепочки допустима одна претензия — недоверенный корень.
    # NotTrusted (сертификат явно запрещён) и HashMismatch (файл изменён) — отказ.
    param([string]$Path)
    $sig = Get-AuthenticodeSignature -LiteralPath $Path
    if ($null -eq $sig.SignerCertificate) { throw "пакет не подписан (статус $($sig.Status))" }
    $tp = $sig.SignerCertificate.Thumbprint.ToUpperInvariant()
    if ($PinnedThumbprints -notcontains $tp) { throw "пакет подписан чужим сертификатом ($tp)" }
    switch ([string]$sig.Status) {
        'Valid' { return }
        'UnknownError' {
            $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
            $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
            [void]$chain.Build($sig.SignerCertificate)
            $flags = @($chain.ChainStatus | ForEach-Object { [string]$_.Status } | Sort-Object -Unique)
            if (($flags -join ',') -ne 'UntrustedRoot') { throw "цепочка сертификата не принята: $($flags -join ', ')" }
            return
        }
        default { throw "подпись пакета не принята: статус $($sig.Status)" }
    }
}

function Read-SharedText {
    # Читаем так, чтобы не мешать Sync заменять файл (FILE_SHARE_DELETE).
    param([string]$Path)
    $fs = [System.IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite, Delete')
    try { return (New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)).ReadToEnd() } finally { $fs.Dispose() }
}

function Read-Manifest {
    $name = if ($Ring -eq 'Pilot' -and (Test-Path -LiteralPath (Join-Path $Share 'current-pilot.json'))) { 'current-pilot.json' } else { 'current.json' }
    $manifestPath = Join-Path $Share $name
    if (-not (Test-Path -LiteralPath $manifestPath)) { throw "нет $manifestPath" }
    $m = Read-SharedText $manifestPath | ConvertFrom-Json
    foreach ($k in 'version', 'file', 'sha256') {
        if (-not ($m.PSObject.Properties.Name -contains $k) -or [string]::IsNullOrWhiteSpace([string]$m.$k)) {
            throw "в $name нет поля $k"
        }
    }
    if ($m.version -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') { throw "странная версия в ${name}: $($m.version)" }
    if ($m.sha256 -notmatch '^[0-9a-fA-F]{64}$') { throw "sha256 в $name не похож на SHA-256" }
    # Путь — только внутри Share: без «..», без абсолютных путей, без масок.
    $rel = ([string]$m.file).Replace('/', '\')
    if ($rel -match '(^|\\)\.\.(\\|$)' -or $rel -match '[*?\[\]]' -or [System.IO.Path]::IsPathRooted($rel)) {
        throw "недопустимый путь в ${name}: $rel"
    }
    return [pscustomobject]@{
        Name    = $name
        Version = [string]$m.version
        Path    = Join-Path $Share $rel
        Sha256  = ([string]$m.sha256).ToUpperInvariant()
    }
}

function Test-Paused { return (Test-Path -LiteralPath (Join-Path $Share 'pause.txt')) }

function Invoke-Msiexec {
    param([string[]]$Arguments)
    Write-Log "msiexec $($Arguments -join ' ')"
    $p = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList $Arguments -Wait -PassThru
    return $p.ExitCode
}

# --- основной ход ----------------------------------------------------------------
$exitCode = 0
$lock = $null
$pkgStream = $null
try {
    Initialize-EventLog
    Initialize-WorkDir
    try {
        $lock = [System.IO.File]::Open((Join-Path $WorkDir 'deploy.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    } catch {
        # PowerShell оборачивает исключения .NET-методов в MethodInvocationException.
        $ex = $_.Exception; if ($ex.InnerException) { $ex = $ex.InnerException }
        if ($ex -is [System.IO.IOException] -and ($ex.HResult -band 0xFFFF) -eq 32) { exit 0 }   # занято — идёт другой запуск
        throw
    }
    if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt 1MB)) {
        Move-Item -LiteralPath $LogFile -Destination "$LogFile.1" -Force
    }
    $script:LogReady = $true
    if ($script:MovedAside) { Write-Log "рабочая папка была чужой — отложена в $($script:MovedAside)" -Level Warn -EventId 1005 }

    $mode = if ($DryRun) { ' (DryRun)' } else { '' }
    Write-Log "старт$mode; Share=$Share; Ring=$Ring"

    if (Test-Paused) {
        Write-Log 'в папке раздачи лежит pause.txt — установка приостановлена' -EventId 1002
        Write-Status -Result 'paused'
        exit 0
    }

    $manifest = Read-Manifest
    $target = ConvertTo-FullVersion $manifest.Version
    $products = Get-InstalledProducts
    $installed = Get-MaxVersion $products
    $installedText = if ($installed) { $installed.ToString() } else { 'нет' }
    Write-Log "установлено: $installedText; к установке: $target ($($manifest.Name))"

    $downgrade = $false
    if ($installed -and $installed -eq $target) {
        Write-Log 'установлена эта версия — ничего не делаем'
        Write-Status -Result 'up-to-date' -Installed $installedText -Target $target.ToString()
        exit 0
    }
    if ($installed -and $installed -gt $target) {
        if (-not (Test-Path -LiteralPath (Join-Path $Share 'allow-downgrade.txt'))) {
            Write-Log 'установлена более новая версия — ничего не делаем (для отката нужен allow-downgrade.txt)'
            Write-Status -Result 'newer-installed' -Installed $installedText -Target $target.ToString()
            exit 0
        }
        $downgrade = $true
        Write-Log "откат: $installedText → $target (allow-downgrade.txt)" -Level Warn -EventId 1004
    }

    # Пауза, чтобы сотни ПК не тянули ~170 МБ из папки раздачи одновременно.
    $uptimeMin = ((Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime).TotalMinutes
    if ($JitterMinutes -gt 0 -and $uptimeMin -gt 15 -and -not $DryRun) {
        $sec = Get-Random -Minimum 0 -Maximum ($JitterMinutes * 60)
        Write-Log "пауза $sec с перед загрузкой"
        Start-Sleep -Seconds $sec
        if ((Read-Manifest).Version -ne $manifest.Version) { Write-Log 'за время паузы сменилась версия в манифесте — разберёмся в следующий раз'; exit 0 }
    }

    # Копия в защищённый кэш — заранее, даже если приложение открыто: msiexec не
    # зависит от сети, а при следующей возможности установка займёт секунды.
    if (-not (Test-Path -LiteralPath $manifest.Path)) { throw "в папке раздачи нет пакета $($manifest.Path)" }
    $verCache = Join-Path $CacheDir $manifest.Version
    if (-not (Test-Path -LiteralPath $verCache)) { New-Item -ItemType Directory -Path $verCache -Force | Out-Null }
    $local = Join-Path $verCache ("hermes-desktop-{0}.msi" -f $manifest.Version)
    $needCopy = $true
    if (Test-Path -LiteralPath $local) {
        $needCopy = ((Get-FileHash -LiteralPath $local -Algorithm SHA256).Hash -ne $manifest.Sha256)
    }
    if ($needCopy) {
        Copy-Item -LiteralPath $manifest.Path -Destination "$local.part" -Force
        Move-Item -LiteralPath "$local.part" -Destination $local -Force
    }

    # С этого момента и до конца msiexec файл никто не может изменить или подменить.
    $pkgStream = [System.IO.File]::Open($local, 'Open', 'Read', 'Read')
    $hash = (Get-FileHash -InputStream $pkgStream -Algorithm SHA256).Hash
    if ($hash -ne $manifest.Sha256) { throw "SHA-256 пакета не совпал с манифестом ($hash)" }
    Test-PackageSignature -Path $local
    $props = Get-MsiProperties -Path $local
    if ([string]$props['UpgradeCode'] -ne $UpgradeCode) { throw "в пакете чужой UpgradeCode: $($props['UpgradeCode'])" }
    if ((ConvertTo-FullVersion ([string]$props['ProductVersion'])) -ne $target) {
        throw "в пакете версия $($props['ProductVersion']), а в манифесте $($manifest.Version)"
    }
    Write-Log 'пакет проверен: SHA-256, подпись CN=Razum, UpgradeCode и версия'

    if ($DryRun) {
        $procs = Get-AppProcesses
        $state = if ($null -eq $procs) { 'не удалось проверить процессы' } elseif ($procs.Count) { "приложение запущено ($($procs.Count) процессов)" } else { 'приложение не запущено' }
        Write-Log "DryRun — установку не запускаем; $state"
        exit 0
    }

    # Непосредственно перед установкой: рубильник и запущенность приложения.
    if (Test-Paused) { Write-Log 'появился pause.txt — установку не запускаем' -EventId 1002; Write-Status -Result 'paused'; exit 0 }
    if ($installed) {
        $procs = Get-AppProcesses
        if ($null -ne $procs -and $procs.Count -gt 0 -and $StopRunningApp) {
            Write-Log "закрываю приложение ($($procs.Count) процессов) перед обновлением" -Level Warn
            foreach ($p in $procs) { try { Stop-Process -Id $p.ProcessId -Force } catch { } }
            Start-Sleep -Seconds 5
            $procs = Get-AppProcesses
        }
        if ($null -eq $procs -or $procs.Count -gt 0) {
            $why = if ($null -eq $procs) { 'не удалось проверить процессы' } else { 'приложение запущено' }
            Write-Log "$why — обновление до $target отложено, пакет уже в кэше" -Level Warn -EventId 1001
            Write-Status -Result 'deferred' -Installed $installedText -Target $target.ToString() -Detail $why
            exit 0
        }
    }

    if ($downgrade) {
        foreach ($p in $products) {
            $code = Invoke-Msiexec @('/x', $p.Code, '/qn', '/norestart', 'REBOOT=ReallySuppress', '/l*v', "`"$(Join-Path $WorkDir "msi-remove-$($p.Version).log")`"")
            if ($code -ne 0 -and $code -ne 3010) { throw "удаление версии $($p.Version) для отката: код $code" }
        }
    }

    $msiLog = Join-Path $WorkDir "msi-$($manifest.Version).log"
    $code = Invoke-Msiexec @('/i', "`"$local`"", '/qn', '/norestart', 'REBOOT=ReallySuppress', '/l*v', "`"$msiLog`"")
    switch ($code) {
        0 { $result = 'installed' }
        3010 { $result = 'reboot-pending' }
        1618 {
            Write-Log 'идёт другая установка Windows Installer (1618) — попробуем в следующий раз' -Level Warn -EventId 1001
            Write-Status -Result 'deferred' -Installed $installedText -Target $target.ToString() -Detail 'msiexec 1618'
            exit 0
        }
        default { throw "msiexec завершился с кодом $code, подробности в $msiLog" }
    }

    $after = Get-MaxVersion (Get-InstalledProducts)
    if (-not $after -or $after -ne $target) { throw "после установки версия $after, ожидали $target" }
    if ($result -eq 'reboot-pending') {
        Write-Log "установлена версия $after, но часть файлов заменится только после перезагрузки (3010)" -Level Warn -EventId 1003
    } else {
        Write-Log "установлена версия $after" -EventId 1000
    }
    Write-Status -Result $result -Installed $after.ToString() -Target $target.ToString()

    # Старые пакеты в кэше больше не нужны (кэш наш: ссылок и чужих файлов в нём нет).
    $pkgStream.Dispose(); $pkgStream = $null
    foreach ($d in @(Get-ChildItem -LiteralPath $CacheDir -Directory -Force)) {
        if ($d.Name -ne $manifest.Version -and -not ($d.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
            Remove-Item -LiteralPath $d.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
catch {
    $exitCode = 1
    $msg = Get-ErrorText $_.Exception
    [Console]::Error.WriteLine("RazumAssistant-Install: ошибка: $msg")
    Write-Log "ошибка: $msg" -Level Error -EventId 2000
    Write-Status -Result 'error' -Detail $msg
}
finally {
    if ($pkgStream) { $pkgStream.Dispose() }
    if ($lock) { $lock.Dispose() }
}
exit $exitCode
