# Windows AD deployment

PowerShell scripts in `deploy/windows-ad/` install and update the per-machine MSI on domain computers through Group Policy, without a reboot.

## Why not Group Policy software installation

Software installation in a GPO runs only at boot and knows one MSI version, so every release needs a manual GPO edit and users must reboot.

The MSI is per-machine (`C:\Program Files\hermes-agent\`) and the app disables its own auto-update there ([[desktop-updates]]), so something has to deliver new versions. A Group Policy Preferences scheduled task (SYSTEM) does it: it arrives with the background policy refresh and its "on task creation" trigger installs at once.

## Scripts

Three scripts split the work between one server, every computer and every user.

- `RazumAssistant-Sync.ps1` — on a server with GitHub access: takes `hermes-desktop-<version>.msi` from the latest release, checks its SHA-256 against the GitHub asset digest and the signature, copies it with a `manifest.json` (stamped `pilot_since`) to `<share>\\<version>\\`, points `current-pilot.json` at the latest release and `current.json` at the newest version that has been with the pilot for `-PromoteAfterDays`. `hold.txt` freezes both; versions never move back without `-AllowDowngrade`; it keeps the last five version folders it created (marked with `.razum-sync`).
- `RazumAssistant-Install.ps1` — on each computer as SYSTEM (`-Ring Pilot` reads `current-pilot.json`): compares the manifest with the installed version found by the MSI `UpgradeCode`, prefetches the MSI into a work folder created with a SYSTEM/Administrators-only ACL, keeps it open read-only for others until msiexec ends, re-checks SHA-256, signature, `UpgradeCode` and `ProductVersion`, and right before installing re-checks `pause.txt` and defers while any process from the install folder runs (or closes them with `-StopRunningApp`). `allow-downgrade.txt` permits a rollback, `-DryRun` checks everything without installing.
- `RazumAssistant-RemoveUserCopy.ps1` — as the user: once the MSI of the same or newer version is present, points the `com.hermes.desktop` Run entry at the MSI executable, then silently uninstalls the per-user NSIS copy (`…\\Programs\\hermes-desktop`) when it is not running, keeping user data, re-registers `razum-assistant://` for the MSI executable (the NSIS uninstaller deletes that key) and starts the MSI copy hidden at normal priority if autostart was on.

## Signature check

Both server and computer accept a package only under the rules of [[update-signature]]: a pinned thumbprint and, when Windows reports `UnknownError`, a chain whose only problem is `UntrustedRoot`.

`NotTrusted` (the certificate explicitly distrusted) and `HashMismatch` are rejected, so distrusting the certificate on a computer also stops these scripts.

## Windows Installer COM from PowerShell

WindowsInstaller objects have no type library for PowerShell, so direct property syntax such as `$list.Count` silently returns `$null`.

The scripts call everything through `InvokeMember` and return collections with a leading comma to stop pipeline unrolling.

## Constants shared with the app

The scripts pin the same values as the app, so a certificate or package identity change must update them too.

`UpgradeCode {B3929F3E-71E0-5DB7-B65E-525DA7BF3BFD}` is derived from `appId` and stays constant across versions, which makes each MSI a major upgrade of the previous one. The signer thumbprint list mirrors [[src/main/app/update-signature.ts#PINNED_UPDATE_THUMBPRINTS]].
