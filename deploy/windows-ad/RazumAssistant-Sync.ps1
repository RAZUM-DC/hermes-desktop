#Requires -Version 5.1
<#
.SYNOPSIS
  Выкладывает новую версию «РАЗУМ Ассистент» (msi) из GitHub Releases в папки раздачи.

.DESCRIPTION
  Запускается по расписанию (раз в 2 часа) на сервере в домене с выходом на
  github.com. Учётка задачи — сервисная (лучше gMSA) с правом записи только в
  папки раздачи пакетов (НЕ в папку со скриптами).

  Ход:
    1. Последний релиз RAZUM-DC/hermes-desktop через API GitHub (репозиторий
       публичный, токен не нужен).
    2. Скачивает hermes-desktop-<версия>.msi, сверяет SHA-256 с тем, что публикует
       GitHub, и подпись: сертификат CN=Razum по отпечатку, от цепочки допустима
       одна претензия — недоверенный корень (как в самом приложении).
    3. В каждую папку раздачи кладёт <версия>\hermes-desktop-<версия>.msi и
       <версия>\manifest.json (с отметкой pilot_since — когда версия впервые
       ушла пилоту), затем пишет:
         current-pilot.json — последний релиз, сразу (пилотные ПК, Install -Ring Pilot);
         current.json       — самую новую из выложенных версий, которая пробыла
                              у пилота не меньше -PromoteAfterDays дней (при частых
                              релизах версия для всех всё равно двигается, с задержкой).
       hold.txt в папке раздачи замораживает оба файла (для отката и разбирательств).
       Версии назад не двигает (если релиз на GitHub удалили), кроме -AllowDowngrade.
       При самом первом запуске current.json создаётся сразу.
    4. Хранит последние -Keep версий, старые папки удаляет — только свои
       (с файлом .razum-sync) и никогда те, на которые ссылаются манифесты.

  Журнал: <WorkDir>\sync.log и журнал событий «Приложение», источник
  RazumAssistantSync (1000 опубликовано всем, 1001 пилоту, 1002 hold.txt,
  2000 ошибка, 2001 ошибка по одной папке). Источник событий нужно один раз
  зарегистрировать от администратора (см. README), у gMSA на это нет прав.

.PARAMETER Destination
  Одна или несколько папок раздачи пакетов через запятую, например
  \\ast-fs\soft\RazumAssistant,\\ekb-fs\soft\RazumAssistant (через -File — одной строкой).

.PARAMETER PromoteAfterDays
  Сколько дней версия должна пробыть у пилота, прежде чем уйти всем (current.json).
  0 — сразу всем, без пилотной волны.

.PARAMETER Proxy
  Прокси для выхода в интернет, если нужен (http://proxy:3128).

.EXAMPLE
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Scripts\RazumAssistant-Sync.ps1 -Destination \\ast-fs\soft\RazumAssistant,\\ekb-fs\soft\RazumAssistant
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string[]]$Destination,
    [string]$Repo = 'RAZUM-DC/hermes-desktop',
    [ValidateRange(0, 60)][int]$PromoteAfterDays = 2,
    [ValidateRange(2, 50)][int]$Keep = 5,
    [switch]$AllowDowngrade,
    [string]$Proxy,
    [switch]$ProxyUseDefaultCredentials,
    [string]$WorkDir = (Join-Path $env:ProgramData 'RazumAssistantSync')
)

Set-StrictMode -Version 2.0
# При запуске через powershell.exe -File список «a,b» приходит одной строкой — делим сами.
$Destination = @($Destination | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # иначе Invoke-WebRequest в 5.1 качает в разы медленнее
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# Тот же список, что в RazumAssistant-Install.ps1 и src/main/app/update-signature.ts.
$PinnedThumbprints = @('DCDEB567CE9D0D723BBF68DF2663BA19BC409AD6')
$EventSource = 'RazumAssistantSync'
$Marker = '.razum-sync'
$LogFile = Join-Path $WorkDir 'sync.log'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:EventLogOk = $false

function Initialize-Log {
    if (-not (Test-Path -LiteralPath $WorkDir)) { New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null }
    if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt 1MB)) { Move-Item -LiteralPath $LogFile "$LogFile.1" -Force }
    try { $script:EventLogOk = [System.Diagnostics.EventLog]::SourceExists($EventSource) } catch { $script:EventLogOk = $false }
}

function Write-Log {
    param([string]$Message, [ValidateSet('Info', 'Warn', 'Error')][string]$Level = 'Info', [int]$EventId = 0)
    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level.ToUpper(), $Message
    Write-Verbose $line
    try { Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 } catch { }   # сбой файла не глушит событие
    if ($EventId -and $script:EventLogOk) {
        $type = @{ Info = 'Information'; Warn = 'Warning'; Error = 'Error' }[$Level]
        try { Write-EventLog -LogName Application -Source $EventSource -EventId $EventId -EntryType $type -Message $Message } catch { }
    }
}

function Get-WebArgs {
    param([hashtable]$Headers)
    $a = @{ UseBasicParsing = $true; Headers = $Headers }
    if ($Proxy) {
        $a.Proxy = $Proxy
        if ($ProxyUseDefaultCredentials) { $a.ProxyUseDefaultCredentials = $true }
    }
    return $a
}

function Test-PackageSignature {
    # Как src/main/app/update-signature.ts: закреплённый отпечаток; от цепочки
    # допустима одна претензия — недоверенный корень. NotTrusted и HashMismatch — отказ.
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

function Write-FileAtomic {
    # Замена существующего файла одной операцией: клиент не увидит «файла нет».
    param([string]$Path, [string]$Text)
    $tmp = "$Path.tmp"
    [System.IO.File]::WriteAllText($tmp, $Text, $Utf8NoBom)
    for ($try = 1; ; $try++) {
        try {
            # [NullString]::Value — без резервной копии; $null PowerShell превратил бы в пустую строку.
            if (Test-Path -LiteralPath $Path) { [System.IO.File]::Replace($tmp, $Path, [NullString]::Value) }
            else { [System.IO.File]::Move($tmp, $Path) }
            return
        } catch {
            if ($try -ge 5) { throw }
            Start-Sleep -Seconds 2       # файл держит читающий клиент — подождём
        }
    }
}

function Read-JsonFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try { return (Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}

function Get-AgeDays {
    param([string]$IsoUtc)
    try {
        $t = [datetime]::Parse($IsoUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AdjustToUniversal, AssumeUniversal')
        return ((Get-Date).ToUniversalTime() - $t).TotalDays
    } catch { return -1 }
}

function Get-ManifestVersion {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $v = [string](Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json).version
        if ($v -match '^\d+\.\d+\.\d+$') { return $v }
    } catch { }
    return $null
}

$exitCode = 0
try {
    Initialize-Log
    Write-Log "старт; репозиторий $Repo; папки: $($Destination -join ', ')"

    $api = Get-WebArgs @{ 'User-Agent' = 'razum-assistant-sync'; 'Accept' = 'application/vnd.github+json' }
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" @api
    $version = ([string]$rel.tag_name).TrimStart('v')
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "странный тег релиза: $($rel.tag_name)" }
    $assetName = "hermes-desktop-$version.msi"
    $asset = @($rel.assets | Where-Object { $_.name -eq $assetName }) | Select-Object -First 1
    if ($null -eq $asset) { throw "в релизе $version нет $assetName" }
    $expected = $null
    if (($asset.PSObject.Properties.Name -contains 'digest') -and ([string]$asset.digest -match '^sha256:([0-9a-fA-F]{64})$')) {
        $expected = $Matches[1].ToUpperInvariant()
    }
    if (-not $expected) { throw "GitHub не дал SHA-256 для $assetName — без него пакет не выкладываем" }
    # В 5.1 дата приходит строкой, в 7.x — уже DateTime.
    $published = if ($rel.published_at -is [datetime]) { $rel.published_at.ToUniversalTime() } else {
        [datetime]::Parse([string]$rel.published_at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AdjustToUniversal, AssumeUniversal') }
    $ageDays = ((Get-Date).ToUniversalTime() - $published).TotalDays
    Write-Log ("последний релиз: {0} от {1:yyyy-MM-dd HH:mm} UTC ({2:N1} дн.), {3} МБ" -f $version, $published, $ageDays, [math]::Round($asset.size / 1MB))

    # Скачиваем один раз в локальный кэш, дальше раскладываем по папкам.
    $cache = Join-Path $WorkDir $version
    if (-not (Test-Path -LiteralPath $cache)) { New-Item -ItemType Directory -Path $cache -Force | Out-Null }
    $local = Join-Path $cache $assetName
    if (-not ((Test-Path -LiteralPath $local) -and ((Get-FileHash -LiteralPath $local -Algorithm SHA256).Hash -eq $expected))) {
        Write-Log "скачиваю $($asset.browser_download_url)"
        $dl = Get-WebArgs @{ 'User-Agent' = 'razum-assistant-sync' }
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile "$local.part" @dl
        Move-Item -LiteralPath "$local.part" -Destination $local -Force
    }
    $hash = (Get-FileHash -LiteralPath $local -Algorithm SHA256).Hash
    if ($hash -ne $expected) { throw "SHA-256 скачанного пакета ($hash) не совпал с GitHub ($expected)" }
    Test-PackageSignature -Path $local
    Write-Log 'пакет проверен: SHA-256 и подпись CN=Razum'

    $nowIso = (Get-Date).ToUniversalTime().ToString('s') + 'Z'

    $failed = 0
    foreach ($dest in $Destination) {
        try {
            if (-not (Test-Path -LiteralPath $dest)) { throw "папка недоступна: $dest" }
            $verDir = Join-Path $dest $version
            if (-not (Test-Path -LiteralPath $verDir)) { New-Item -ItemType Directory -Path $verDir -Force | Out-Null }
            [System.IO.File]::WriteAllText((Join-Path $verDir $Marker), $version, $Utf8NoBom)
            $target = Join-Path $verDir $assetName
            if (-not ((Test-Path -LiteralPath $target) -and ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -eq $expected))) {
                Copy-Item -LiteralPath $local -Destination "$target.part" -Force
                Move-Item -LiteralPath "$target.part" -Destination $target -Force
                if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $expected) { throw "после копирования хэш не совпал: $target" }
                Write-Log "$dest : пакет $version выложен"
            }
            # Манифест версии рядом с пакетом: откат = скопировать его в current.json.
            # pilot_since — когда версия впервые ушла пилоту; по нему считается задержка для всех.
            $verManifestPath = Join-Path $verDir 'manifest.json'
            $prev = Read-JsonFile $verManifestPath
            $pilotSince = if ($prev -and ($prev.PSObject.Properties.Name -contains 'pilot_since') -and $prev.pilot_since) { [string]$prev.pilot_since } else { $nowIso }
            $verJson = [ordered]@{
                version     = $version
                file        = "$version/$assetName"
                sha256      = $expected.ToLowerInvariant()
                published   = $published.ToString('s') + 'Z'
                source      = [string]$rel.html_url
                pilot_since = $pilotSince
            } | ConvertTo-Json
            if (-not $prev -or -not ($prev.PSObject.Properties.Name -contains 'pilot_since')) { Write-FileAtomic -Path $verManifestPath -Text $verJson }

            if (Test-Path -LiteralPath (Join-Path $dest 'hold.txt')) {
                # hold.txt замораживает оба кольца: иначе ручной откат пилота Sync вернул бы назад.
                Write-Log "$dest : hold.txt — current.json и current-pilot.json не меняются" -Level Warn -EventId 1002
            }
            else {
                # Пилот — всегда последний релиз.
                $pilotPath = Join-Path $dest 'current-pilot.json'
                $curPilot = Get-ManifestVersion $pilotPath
                if ($curPilot -ne $version) {
                    if ($curPilot -and ([version]$curPilot -gt [version]$version) -and -not $AllowDowngrade) {
                        Write-Log "$dest : в current-pilot.json версия $curPilot новее релиза $version — назад не двигаю (-AllowDowngrade)" -Level Warn
                    } else {
                        Write-FileAtomic -Path $pilotPath -Text $verJson
                        Write-Log "$dest : current-pilot.json → $version (было: $curPilot) — пилоту" -EventId 1001
                    }
                }

                # Всем — самая новая из выложенных версий, которая пробыла у пилота PromoteAfterDays.
                # Так при частых релизах версия для всех всё равно двигается, с задержкой.
                $mainPath = Join-Path $dest 'current.json'
                $curMain = Get-ManifestVersion $mainPath
                $candidate = $null; $candidateText = $null
                foreach ($d in @(Get-ChildItem -LiteralPath $dest -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' })) {
                    $m = Read-JsonFile (Join-Path $d.FullName 'manifest.json')
                    if (-not $m -or [string]$m.version -ne $d.Name) { continue }
                    if (-not (Test-Path -LiteralPath (Join-Path $d.FullName ("hermes-desktop-{0}.msi" -f $d.Name)))) { continue }
                    $since = if ($m.PSObject.Properties.Name -contains 'pilot_since') { [string]$m.pilot_since } else { '' }
                    if ((Get-AgeDays $since) -lt $PromoteAfterDays) { continue }
                    if (($null -eq $candidate) -or ([version]$d.Name -gt [version]$candidate)) {
                        $candidate = $d.Name
                        $candidateText = Get-Content -LiteralPath (Join-Path $d.FullName 'manifest.json') -Raw -Encoding UTF8
                    }
                }
                if (-not $curMain -and -not $candidate) {
                    # Самый первый запуск: придерживать нечего, публикуем последнюю сразу.
                    $candidate = $version; $candidateText = $verJson
                }
                if ($candidate -and $candidate -ne $curMain) {
                    if ($curMain -and ([version]$candidate -lt [version]$curMain) -and -not $AllowDowngrade) {
                        # Свежее, чем то, что прошло пилот, уже у всех (выложено вручную) — не трогаем.
                    } else {
                        Write-FileAtomic -Path $mainPath -Text $candidateText
                        Write-Log "$dest : current.json → $candidate (было: $curMain) — всем" -EventId 1000
                    }
                }
            }

            # Чистка — отдельно: её сбой (пакет занят клиентом) не отменяет публикацию.
            try {
                $keepNames = @($version, (Get-ManifestVersion (Join-Path $dest 'current.json')), (Get-ManifestVersion (Join-Path $dest 'current-pilot.json'))) | Where-Object { $_ }
                $ours = @(Get-ChildItem -LiteralPath $dest -Directory | Where-Object {
                        ($_.Name -match '^\d+\.\d+\.\d+$') -and (Test-Path -LiteralPath (Join-Path $_.FullName $Marker))
                    } | Sort-Object { [version]$_.Name } -Descending)
                foreach ($old in @($ours | Select-Object -Skip $Keep | Where-Object { $keepNames -notcontains $_.Name })) {
                    # Маркер — последним: если пакет занят клиентом, папку дочистим в следующий раз.
                    Get-ChildItem -LiteralPath $old.FullName -Force | Where-Object { $_.Name -ne $Marker } | Remove-Item -Recurse -Force
                    Remove-Item -LiteralPath $old.FullName -Recurse -Force
                    Write-Log "$dest : удалена старая версия $($old.Name)"
                }
            } catch {
                Write-Log "$dest : чистка старых версий не удалась (повторим в следующий раз): $($_.Exception.Message)" -Level Warn
            }
        }
        catch {
            $failed++
            Write-Log "$dest : ошибка: $($_.Exception.Message)" -Level Error -EventId 2001
        }
    }
    if ($failed) { $exitCode = 1 }

    # В кэше сервера — только текущая версия.
    Get-ChildItem -LiteralPath $WorkDir -Directory | Where-Object { $_.Name -ne $version } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Write-Log 'готово'
}
catch {
    $exitCode = 1
    [Console]::Error.WriteLine("RazumAssistant-Sync: ошибка: $($_.Exception.Message)")
    try { Write-Log "ошибка: $($_.Exception.Message)" -Level Error -EventId 2000 } catch { }
}
exit $exitCode
