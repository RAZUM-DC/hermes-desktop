#Requires -Version 5.1
<#
.SYNOPSIS
  Убирает у пользователя копию «РАЗУМ Ассистент», поставленную через setup.exe в
  профиль, когда на компьютере уже стоит общая (msi) той же или более новой версии.

.DESCRIPTION
  Без этого после раскатки msi у тех, кто раньше ставил setup.exe, будет два
  приложения: два одинаковых ярлыка, одно обновляется само, другое — политикой.

  Запускается задачей планировщика ОТ ИМЕНИ ПОЛЬЗОВАТЕЛЯ (Group Policy
  Preferences → Конфигурация пользователя → Назначенные задания) при входе и раз
  в день. Права администратора не нужны: копия лежит в профиле.

  Ход:
    1. msi-версии на компьютере нет — выход.
    2. В HKCU нет записи удаления копии из профиля (…\Programs\hermes-desktop) — выход.
    3. Копия из профиля новее msi (она обновляется сама и может опережать) — выход:
       старая версия на общих с новой данных (%APPDATA%) — риск. Удалим, когда
       msi догонит.
    4. Автозапуск (HKCU\...\Run, значение com.hermes.desktop) указывает на копию
       из профиля — переписываем на msi-версию с тем же ключом --hidden. Иначе
       копия из профиля стартует при каждом входе раньше этой задачи и никогда
       не будет закрыта.
    5. Копия из профиля сейчас запущена — выход, попробуем в следующий раз (после
       шага 4 при следующем входе она уже не запустится).
    6. Тихий штатный деинсталлятор (/currentuser /S). Данные пользователя
       (%APPDATA%: история, настройки, вход) он не трогает — msi-версия
       использует ту же папку.
    7. Регистрирует ссылки razum-assistant:// на msi-версию (деинсталлятор копии
       удаляет этот ключ). Если автозапуск был включён (и не выключен в диспетчере
       задач) — запускает msi-версию в трей (--hidden) с обычным приоритетом.

  Журнал: %LOCALAPPDATA%\RazumAssistant\remove-user-copy.log.

.PARAMETER DryRun
  Только записать в журнал, что было бы сделано.
#>
[CmdletBinding()]
param([switch]$DryRun)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$UpgradeCode = '{B3929F3E-71E0-5DB7-B65E-525DA7BF3BFD}'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$RunValue = 'com.hermes.desktop'          # имя пишет Electron: AppUserModelId приложения
$ProgramFiles64 = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
$MachineExe = Join-Path $ProgramFiles64 'hermes-agent\hermes-agent.exe'
$LogDir = Join-Path $env:LOCALAPPDATA 'RazumAssistant'
$LogFile = Join-Path $LogDir 'remove-user-copy.log'

function Write-Log {
    param([string]$Message)
    if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt 256KB)) { Move-Item -LiteralPath $LogFile "$LogFile.1" -Force }
    $prefix = if ($DryRun) { 'DryRun: ' } else { '' }
    Add-Content -LiteralPath $LogFile -Value ('{0} {1}{2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $prefix, $Message) -Encoding UTF8
}

function Invoke-Com {
    param($Object, [string]$Name, [object[]]$Arguments = @(), [string]$Kind = 'GetProperty')
    # Запятая: коллекции (StringList) иначе разворачиваются при возврате из функции,
    # и вызывающий получает $null вместо объекта. Прямой синтаксис $list.Count у этих
    # объектов в PowerShell молча возвращает $null — поэтому только InvokeMember.
    return , ($Object.GetType().InvokeMember($Name, [System.Reflection.BindingFlags]$Kind, $null, $Object, $Arguments))
}

function ConvertTo-FullVersion {
    param([string]$Text)
    $parts = @($Text.Trim().Split('.') | ForEach-Object { [int]$_ })
    while ($parts.Count -lt 4) { $parts += 0 }
    return New-Object System.Version($parts[0], $parts[1], $parts[2], $parts[3])
}

function Get-MachineVersion {
    # Наибольшая установленная msi-версия по UpgradeCode; $null — msi нет.
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $codes = Invoke-Com $installer 'RelatedProducts' @($UpgradeCode)
    $best = $null
    for ($i = 0; $i -lt (Invoke-Com $codes 'Count'); $i++) {
        $v = Invoke-Com $installer 'ProductInfo' @((Invoke-Com $codes 'Item' @($i)), 'VersionString')
        if ($v) { $fv = ConvertTo-FullVersion $v; if (($null -eq $best) -or ($fv -gt $best)) { $best = $fv } }
    }
    return $best
}

function Get-UserCopy {
    # Запись удаления, которую пишет setup.exe (NSIS, perMachine: false).
    $root = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
    if (-not (Test-Path $root)) { return $null }
    foreach ($key in Get-ChildItem $root) {
        $p = Get-ItemProperty $key.PSPath
        $u = if ($p.PSObject.Properties.Name -contains 'UninstallString') { [string]$p.UninstallString } else { '' }
        if ($u -match '"([^"]*\\Programs\\hermes-desktop\\Uninstall hermes-agent\.exe)"') {
            $dir = Split-Path $Matches[1] -Parent
            return [pscustomobject]@{ Key = $key.PSChildName; Uninstaller = $Matches[1]; Dir = $dir; Exe = (Join-Path $dir 'hermes-agent.exe') }
        }
    }
    return $null
}

function Get-RunTarget {
    $p = Get-ItemProperty -LiteralPath $RunKey -ErrorAction SilentlyContinue
    if ($p -and ($p.PSObject.Properties.Name -contains $RunValue)) { return [string]$p.$RunValue }
    return $null
}

function Test-AutostartDisabled {
    # Выключенный в диспетчере задач автозапуск: StartupApproved\Run, первый байт 3.
    $p = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' -ErrorAction SilentlyContinue
    if (-not $p -or -not ($p.PSObject.Properties.Name -contains $RunValue)) { return $false }
    $b = [byte[]]$p.$RunValue
    return ($b.Length -gt 0 -and ($b[0] -band 1))
}

function Register-Protocol {
    # Схема razum-assistant:// на общую версию — как build/installer.nsh. Деинсталлятор
    # копии удаляет этот ключ безусловно, даже если его уже переписала msi-версия.
    $root = 'HKCU:\Software\Classes\razum-assistant'
    New-Item -Path "$root\shell\open\command" -Force | Out-Null
    New-Item -Path "$root\DefaultIcon" -Force | Out-Null
    Set-ItemProperty -LiteralPath $root -Name '(default)' -Value 'URL:razum-assistant'
    Set-ItemProperty -LiteralPath $root -Name 'URL Protocol' -Value ''
    Set-ItemProperty -LiteralPath "$root\DefaultIcon" -Name '(default)' -Value "$MachineExe,0"
    Set-ItemProperty -LiteralPath "$root\shell\open\command" -Name '(default)' -Value "`"$MachineExe`" `"%1`""
}

function Start-MachineApp {
    # Через start /NORMAL: процессы задачи планировщика иначе наследуют её пониженный приоритет.
    Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/c', 'start', '""', '/NORMAL', "`"$MachineExe`"", '--hidden' -WindowStyle Hidden
}

function Get-ProcessesIn {
    param([string]$Dir)
    $prefix = $Dir.TrimEnd('\') + '\'
    return , @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
        })
}

try {
    $machine = Get-MachineVersion
    if (-not $machine -or -not (Test-Path -LiteralPath $MachineExe)) { exit 0 }   # общей версии нет — копию не трогаем
    $copy = Get-UserCopy
    if ($null -eq $copy) { exit 0 }                                                # копии в профиле нет — всё чисто

    if (-not (Test-Path -LiteralPath $copy.Uninstaller)) {
        Write-Log "деинсталлятор копии не найден: $($copy.Uninstaller) — пропускаю"
        exit 0
    }

    # Версию берём из самого exe: запись удаления после автообновлений бывает устаревшей.
    $copyVersion = if (Test-Path -LiteralPath $copy.Exe) { ConvertTo-FullVersion ((Get-Item -LiteralPath $copy.Exe).VersionInfo.FileVersion) } else { $null }
    if ($copyVersion -and $copyVersion -gt $machine) {
        Write-Log "копия из профиля $copyVersion новее общей $machine — ждём, пока общая догонит"
        exit 0
    }

    # Автозапуск → на msi-версию (тот же ключ --hidden, что ставит само приложение).
    $run = Get-RunTarget
    $hadAutostart = [bool]$run -and -not (Test-AutostartDisabled)
    if ($run -and $run.IndexOf($copy.Dir, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        $newRun = "`"$MachineExe`" --hidden"
        if ($DryRun) { Write-Log "переписал бы автозапуск: $run → $newRun" }
        else {
            Set-ItemProperty -LiteralPath $RunKey -Name $RunValue -Value $newRun
            Write-Log "автозапуск переведён на общую версию: $newRun"
        }
    }

    $running = Get-ProcessesIn $copy.Dir
    if ($running.Count -gt 0) {
        Write-Log "копия из профиля запущена ($($running.Count) процессов) — попробую в следующий раз"
        exit 0
    }

    if ($DryRun) {
        Write-Log "удалил бы копию из профиля $copyVersion ($($copy.Dir)): `"$($copy.Uninstaller)`" /currentuser /S"
        exit 0
    }

    Write-Log "удаляю копию из профиля $copyVersion ($($copy.Dir)); общая версия $machine"
    $p = Start-Process -FilePath $copy.Uninstaller -ArgumentList '/currentuser', '/S' -Wait -PassThru
    # Деинсталлятор NSIS может перезапустить себя из временной папки — ждём, пока исчезнет запись.
    $deadline = (Get-Date).AddMinutes(3)
    while ((Get-Date) -lt $deadline -and (Get-UserCopy)) { Start-Sleep -Seconds 3 }
    if (Get-UserCopy) {
        Write-Log "копия не удалилась за 3 минуты (код деинсталлятора $($p.ExitCode))"
        exit 1
    }
    Write-Log 'копия из профиля удалена; данные пользователя сохранены'
    Register-Protocol
    Write-Log 'ссылки razum-assistant:// переведены на общую версию'

    if ($hadAutostart) {
        # Деинсталлятор мог убрать запись автозапуска — возвращаем её на общую версию.
        if (-not (Get-RunTarget)) { Set-ItemProperty -LiteralPath $RunKey -Name $RunValue -Value "`"$MachineExe`" --hidden" }
        if ((Get-ProcessesIn (Split-Path $MachineExe -Parent)).Count -eq 0) {
            Start-MachineApp
            Write-Log 'общая версия запущена в трей'
        }
    }
    exit 0
}
catch {
    try { Write-Log "ошибка: $($_.Exception.Message)" } catch { }
    exit 1
}
