# Windows AD deployment

PowerShell scripts in `deploy/windows-ad/` install and update the per-machine MSI on domain computers through Group Policy, without a reboot.

## Why not Group Policy software installation

Software installation in a GPO runs only at boot and knows one MSI version, so every release needs a manual GPO edit and users must reboot.

The MSI is per-machine (`C:\Program Files\hermes-agent\`) and the app disables its own auto-update there ([[desktop-updates]]), so something has to deliver new versions. A Group Policy Preferences scheduled task (SYSTEM) does it: it arrives with the background policy refresh and its "on task creation" trigger installs at once.

## Scripts

Three scripts split the work between one server, every computer and every user.

- `RazumAssistant-Sync.ps1` — on a server with GitHub access: takes the latest release MSI, checks its SHA-256 against the GitHub asset digest and the signer thumbprint, copies it to `<share>\<version>\` and only then rewrites `<share>\current.json`. `hold.txt` keeps `current.json` unchanged; it keeps the last five version folders it created (marked with `.razum-sync`).
- `RazumAssistant-Install.ps1` — on each computer as SYSTEM: reads `current.json`, compares with the installed version found by the MSI `UpgradeCode` through the Windows Installer COM API, copies the MSI to a local cache, re-checks SHA-256 and thumbprint, defers an upgrade while the Program Files copy is running, then runs `msiexec /qn /norestart`. `pause.txt` in the share stops it; `-DryRun` checks everything without installing.
- `RazumAssistant-RemoveUserCopy.ps1` — at user logon: once the MSI is present, silently uninstalls the old per-user NSIS copy (`…\Programs\hermes-desktop`) with its own uninstaller, keeping user data, so users do not end up with two apps.

## Constants shared with the app

The scripts pin the same values as the app, so a certificate or package identity change must update them too.

`UpgradeCode {B3929F3E-71E0-5DB7-B65E-525DA7BF3BFD}` is derived from `appId` and stays constant across versions, which makes each MSI a major upgrade of the previous one. The signer thumbprint list mirrors [[src/main/app/update-signature.ts#PINNED_UPDATE_THUMBPRINTS]].
