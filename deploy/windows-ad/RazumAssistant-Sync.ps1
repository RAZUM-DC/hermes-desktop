#Requires -Version 5.1
<#
.SYNOPSIS
  Выкладывает новую версию «РАЗУМ Ассистент» (msi) из GitHub Releases в папки раздачи.

.DESCRIPTION
  Запускается по расписанию (например, раз в 2 часа) на сервере в домене, у
  которого есть выход на github.com. Учётка задачи — сервисная (лучше gMSA) с
  правом записи только в папки раздачи.

  Что делает:
    1. Берёт последний релиз RAZUM-DC/hermes-desktop через API GitHub
       (репозиторий публичный, токен не нужен).
    2. Скачивает .msi, сверяет SHA-256 с тем, что публикует GitHub, и подпись —
       сертификат CN=Razum по отпечатку. Не сошлось — ничего не выкладывает.
    3. В каждую папку из -Destination кладёт <версия>\hermes-desktop-<версия>.msi
       и затем (последним шагом) переписывает current.json — по нему клиенты
       узнают, что ставить.
    4. Если в папке раздачи лежит hold.txt — пакет выкладывает, но current.json
       не трогает (версию можно придержать, пока разбираетесь).
    5. Хранит последние -Keep версий, старые папки удаляет (только свои —
       помеченные файлом .razum-sync).

  Журнал: <WorkDir>\sync.log и журнал событий «Приложение», источник
  RazumAssistantSync.

.PARAMETER Destination
  Одна или несколько папок раздачи, например
  \\ast-fs\soft\RazumAssistant, \\ekb-fs\soft\RazumAssistant.

.PARAMETER Proxy
  Прокси для выхода в интернет, если нужен (http://proxy:3128).

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Scripts\RazumAssistant-Sync.ps1 -Destination \\ast-fs\soft\RazumAssistant,\\ekb-fs\soft\RazumAssistant
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string[]]$Destination,
    [string]$Repo = 'RAZUM-DC/hermes-desktop',
    [ValidateRange(1, 50)][int]$Keep = 5,
    [string]$Proxy,
    [switch]$ProxyUseDefaultCredentials,
    [string]$WorkDir = (Join-Path $env:ProgramData 'RazumAssistantSync')
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # иначе Invoke-WebRequest в 5.1 качает в разы медленнее
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# Тот же список, что в RazumAssistant-Install.ps1 и src/main/app/update-signature.ts.
$PinnedThumbprints = @('DCDEB567CE9D0D723BBF68DF2663BA19BC409AD6')
$EventSource = 'RazumAssistantSync'
$Marker = '.razum-sync'
$LogFile = Join-Path $WorkDir 'sync.log'

function Initialize-Log {
    if (-not (Test-Path $WorkDir)) { New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null }
    if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 1MB)) { Move-Item $LogFile "$LogFile.1" -Force }
    try {
        if (-not [System.Diagnostics.EventLog]::SourceExists($EventSource)) { New-EventLog -LogName Application -Source $EventSource }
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

function Get-WebArgs {
    $a = @{ UseBasicParsing = $true; Headers = @{ 'User-Agent' = 'razum-assistant-sync'; 'Accept' = 'application/vnd.github+json' } }
    if ($Proxy) {
        $a.Proxy = $Proxy
        if ($ProxyUseDefaultCredentials) { $a.ProxyUseDefaultCredentials = $true }
    }
    return $a
}

function Test-PackageSignature {
    param([string]$Path)
    $sig = Get-AuthenticodeSignature -FilePath $Path
    if (@('Valid', 'UnknownError', 'NotTrusted') -notcontains [string]$sig.Status) { throw "подпись пакета не принята: статус $($sig.Status)" }
    if ($null -eq $sig.SignerCertificate) { throw 'пакет не подписан' }
    $tp = $sig.SignerCertificate.Thumbprint.ToUpperInvariant()
    if ($PinnedThumbprints -notcontains $tp) { throw "пакет подписан чужим сертификатом ($tp)" }
}

function Write-FileAtomic {
    param([string]$Path, [string]$Text)
    $tmp = "$Path.tmp"
    [System.IO.File]::WriteAllText($tmp, $Text, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -Path $tmp -Destination $Path -Force
}

$exitCode = 0
try {
    Initialize-Log
    Write-Log "старт; репозиторий $Repo; папки: $($Destination -join ', ')"

    $web = Get-WebArgs
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" @web
    $version = ([string]$rel.tag_name).TrimStart('v')
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "странный тег релиза: $($rel.tag_name)" }
    $asset = @($rel.assets | Where-Object { $_.name -like '*.msi' }) | Select-Object -First 1
    if ($null -eq $asset) { throw "в релизе $version нет .msi" }
    $expected = $null
    if (($asset.PSObject.Properties.Name -contains 'digest') -and ([string]$asset.digest -match '^sha256:([0-9a-fA-F]{64})$')) {
        $expected = $Matches[1].ToUpperInvariant()
    }
    if (-not $expected) { throw "GitHub не дал SHA-256 для $($asset.name) — без него пакет не выкладываем" }
    Write-Log "последний релиз: $version, $($asset.name), $([math]::Round($asset.size / 1MB)) МБ"

    # Скачиваем один раз в локальный кэш, дальше раскладываем по папкам.
    $cache = Join-Path $WorkDir $version
    if (-not (Test-Path $cache)) { New-Item -ItemType Directory -Path $cache -Force | Out-Null }
    $local = Join-Path $cache $asset.name
    if (-not ((Test-Path $local) -and ((Get-FileHash $local -Algorithm SHA256).Hash -eq $expected))) {
        Write-Log "скачиваю $($asset.browser_download_url)"
        $dl = Get-WebArgs
        $dl.Headers = @{ 'User-Agent' = 'razum-assistant-sync' }
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile "$local.part" @dl
        Move-Item "$local.part" $local -Force
    }
    $hash = (Get-FileHash $local -Algorithm SHA256).Hash
    if ($hash -ne $expected) { throw "SHA-256 скачанного пакета ($hash) не совпал с GitHub ($expected)" }
    Test-PackageSignature -Path $local
    Write-Log 'пакет проверен: SHA-256 и подпись CN=Razum'

    $failed = 0
    foreach ($dest in $Destination) {
        try {
            if (-not (Test-Path $dest)) { throw "папка недоступна: $dest" }
            $verDir = Join-Path $dest $version
            if (-not (Test-Path $verDir)) { New-Item -ItemType Directory -Path $verDir -Force | Out-Null }
            Set-Content -Path (Join-Path $verDir $Marker) -Value $version -Encoding ASCII
            $target = Join-Path $verDir $asset.name
            if (-not ((Test-Path $target) -and ((Get-FileHash $target -Algorithm SHA256).Hash -eq $expected))) {
                Copy-Item $local "$target.part" -Force
                Move-Item "$target.part" $target -Force
                if ((Get-FileHash $target -Algorithm SHA256).Hash -ne $expected) { throw "после копирования хэш не совпал: $target" }
                Write-Log "$dest : пакет $version выложен"
            }

            $manifestPath = Join-Path $dest 'current.json'
            $current = $null
            if (Test-Path $manifestPath) {
                try { $current = [string](Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { $current = $null }
            }
            if (Test-Path (Join-Path $dest 'hold.txt')) {
                Write-Log "$dest : hold.txt — current.json оставлен на $current" -Level Warn -EventId 1002
            }
            elseif ($current -ne $version) {
                $manifest = [ordered]@{
                    version   = $version
                    file      = "$version/$($asset.name)"
                    sha256    = $expected.ToLowerInvariant()
                    published = [string]$rel.published_at
                    source    = [string]$rel.html_url
                    synced    = (Get-Date).ToString('s')
                }
                Write-FileAtomic -Path $manifestPath -Text ($manifest | ConvertTo-Json)
                Write-Log "$dest : current.json → $version (было: $current)" -EventId 1000
            }

            # Чистка: только наши папки версий, текущая и hold-версия не трогаются.
            $keepNames = @($version)
            if ($current) { $keepNames += $current }
            $ours = @(Get-ChildItem -Path $dest -Directory | Where-Object {
                    ($_.Name -match '^\d+\.\d+\.\d+$') -and (Test-Path (Join-Path $_.FullName $Marker))
                } | Sort-Object { [version]$_.Name } -Descending)
            $ours | Select-Object -Skip $Keep | Where-Object { $keepNames -notcontains $_.Name } | ForEach-Object {
                Remove-Item $_.FullName -Recurse -Force
                Write-Log "$dest : удалена старая версия $($_.Name)"
            }
        }
        catch {
            $failed++
            Write-Log "$dest : ошибка: $($_.Exception.Message)" -Level Error -EventId 2001
        }
    }
    if ($failed) { $exitCode = 1 }

    # В кэше сервера — только текущая версия.
    Get-ChildItem $WorkDir -Directory | Where-Object { $_.Name -ne $version } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Write-Log 'готово'
}
catch {
    $exitCode = 1
    try { Write-Log "ошибка: $($_.Exception.Message)" -Level Error -EventId 2000 } catch { }
}
exit $exitCode
