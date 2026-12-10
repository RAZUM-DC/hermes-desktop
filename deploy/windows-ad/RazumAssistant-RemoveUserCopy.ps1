#Requires -Version 5.1
<#
.SYNOPSIS
  Убирает у пользователя старую копию «РАЗУМ Ассистент», поставленную через
  setup.exe в профиль, когда на компьютере уже стоит общая (msi).

.DESCRIPTION
  Без этого после раскатки msi у тех, кто раньше ставил setup.exe, будет два
  приложения: два ярлыка, одно обновляется само, другое — политикой.

  Запускается задачей планировщика ОТ ИМЕНИ ПОЛЬЗОВАТЕЛЯ (Group Policy
  Preferences → Конфигурация пользователя → Scheduled Tasks), при входе в
  систему и раз в день. Права администратора не нужны: копия лежит в профиле.

  Что делает:
    1. Проверяет, что msi-версия на компьютере уже стоит. Нет — выходит.
    2. Ищет в HKCU запись удаления копии из профиля (…\Programs\hermes-desktop).
       Нет — выходит.
    3. Если эта копия сейчас запущена — выходит, попробует в следующий раз.
    4. Запускает её штатный тихий деинсталлятор (/currentuser /S).
       Данные пользователя (%APPDATA%, история, настройки) он НЕ удаляет —
       msi-версия использует ту же папку, всё сохранится.

  Ссылки razum-assistant:// после удаления копии снова заработают при первом
  запуске msi-версии — приложение само регистрирует схему.

  Журнал: %LOCALAPPDATA%\RazumAssistant\remove-user-copy.log.

.PARAMETER DryRun
  Только записать в журнал, что было бы сделано.
#>
[CmdletBinding()]
param([switch]$DryRun)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$UpgradeCode = '{B3929F3E-71E0-5DB7-B65E-525DA7BF3BFD}'
$ExeName = 'hermes-agent.exe'
$LogDir = Join-Path $env:LOCALAPPDATA 'RazumAssistant'
$LogFile = Join-Path $LogDir 'remove-user-copy.log'

function Write-Log {
    param([string]$Message)
    if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 256KB)) { Move-Item $LogFile "$LogFile.1" -Force }
    Add-Content -Path $LogFile -Value ('{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
}

function Test-MachineInstall {
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $codes = $installer.RelatedProducts($UpgradeCode)
    return ($codes.Count -gt 0)
}

function Get-UserCopy {
    # Запись удаления, которую пишет установщик setup.exe (NSIS, perMachine: false).
    $root = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
    if (-not (Test-Path $root)) { return $null }
    foreach ($key in Get-ChildItem $root) {
        $p = Get-ItemProperty $key.PSPath
        $u = if ($p.PSObject.Properties.Name -contains 'UninstallString') { [string]$p.UninstallString } else { '' }
        if ($u -match '"([^"]*\\Programs\\hermes-desktop\\Uninstall hermes-agent\.exe)"') {
            $quiet = if ($p.PSObject.Properties.Name -contains 'QuietUninstallString') { [string]$p.QuietUninstallString } else { '' }
            return [pscustomobject]@{
                Key         = $key.PSChildName
                Uninstaller = $Matches[1]
                Dir         = Split-Path $Matches[1] -Parent
                Quiet       = $quiet
            }
        }
    }
    return $null
}

try {
    if (-not (Test-MachineInstall)) { exit 0 }          # общей версии ещё нет — копию не трогаем
    $copy = Get-UserCopy
    if ($null -eq $copy) { exit 0 }                       # копии в профиле нет — всё уже чисто

    if (-not (Test-Path $copy.Uninstaller)) {
        Write-Log "деинсталлятор не найден: $($copy.Uninstaller) — пропускаю"
        exit 0
    }

    $running = @(Get-CimInstance Win32_Process -Filter "Name='$ExeName'" -ErrorAction SilentlyContinue |
            Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($copy.Dir, [StringComparison]::OrdinalIgnoreCase) })
    if ($running.Count -gt 0) {
        Write-Log "копия из профиля запущена ($($copy.Dir)) — попробую в следующий раз"
        exit 0
    }

    if ($DryRun) {
        Write-Log "DryRun: удалил бы копию из профиля: $($copy.Uninstaller) /currentuser /S"
        exit 0
    }

    Write-Log "удаляю копию из профиля: $($copy.Dir)"
    $p = Start-Process -FilePath $copy.Uninstaller -ArgumentList '/currentuser', '/S' -Wait -PassThru
    # Деинсталлятор NSIS копирует себя во временную папку и сразу возвращает
    # управление — ждём, пока исчезнет запись удаления.
    $deadline = (Get-Date).AddMinutes(3)
    while ((Get-Date) -lt $deadline -and (Get-UserCopy)) { Start-Sleep -Seconds 3 }

    if (Get-UserCopy) {
        Write-Log "копия не удалилась за 3 минуты (код деинсталлятора $($p.ExitCode))"
        exit 1
    }
    Write-Log 'копия из профиля удалена; данные пользователя сохранены'
    exit 0
}
catch {
    try { Write-Log "ошибка: $($_.Exception.Message)" } catch { }
    exit 1
}
