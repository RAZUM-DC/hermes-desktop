# Main Process

The Electron main process keeps the entrypoint small and separates app lifecycle from IPC registration.

## Entrypoint

`src/main/index.ts` performs only pre-ready setup and delegates startup.

[[src/main/index.ts]] applies GPU crash preferences, enables the optional CDP testing port, and calls [[src/main/app/start.ts#startMainProcess]]. This keeps one-off process boot concerns separate from windows, menus, updater wiring, and IPC.

## GPU Fallback

Hardware acceleration is disabled and persisted after a GPU-process crash so machines without a usable GPU (VMs, virtual display adapters) avoid an infinite crash → relaunch loop.

[[src/main/gpu-fallback.ts#applyGpuPreferences]] disables hardware acceleration when a crash flag, relaunch sentinel, or `HERMES_DISABLE_GPU` says so, while keeping SwiftShader WebGL available. Persistent GPU-off fallback is honored by default on Windows/Linux, but macOS clears stale flags unless `HERMES_GPU_FALLBACK=1` forces it, protecting the Office tab from permanent software-rendering lag. [[src/main/gpu-fallback.ts#installGpuCrashGuard]] watches fatal GPU-process exits and relaunches with software rendering where the persistent fallback is enabled.

## App Lifecycle

Lifecycle code owns Electron windows, global app events, and shutdown cleanup.

[[src/main/app/start.ts#startMainProcess]] registers crash logging, IPC handlers, updater handlers, Electron ready/activate/window-all-closed/before-quit events, CSP headers, security hardening, and the main BrowserWindow.

[[src/main/app/start.ts]] also supports the `HERMES_OPEN_DEVTOOLS=1` diagnostic launch path so packaged builds can expose renderer console errors when startup fails before the UI paints.

The packaged renderer keeps its meta CSP aligned with the production response CSP so file-backed startup assets load consistently from `file://` before the main-process header can help.

Because electron-vite emits a bundled main file at `out/main/index.js`, packaged renderer loading resolves `../renderer/index.html` from `__dirname` to reach `out/renderer/index.html`.

## App Chrome Helpers

Menu, updater, and context-menu behavior live in focused modules.

[[src/main/app/menu.ts#buildMenu]] owns the application menu, [[src/main/app/updater.ts#setupUpdater]] owns update IPC and electron-updater events, and [[src/main/app/context-menu.ts#showChatContextMenu]] owns the chat right-click menu.

Release builds keep a Help-menu Developer Tools toggle as a production diagnostics escape hatch without changing renderer sandbox or Node isolation.

## Deep Links

The `razum-assistant://session/<id>` link opens one Hermes session and does nothing else.

[[src/main/deep-link.ts#parseDeepLink]] whitelists host `session` and an id of `[A-Za-z0-9_-]{1,128}`; [[src/main/deep-link.ts#pickDeepLinkFromArgv]] extracts it from Windows/Linux argv and `second-instance`, macOS uses `open-url`. [[src/main/deep-link.ts#createDeepLinkDispatcher]] delivers the latest link with acknowledgement: it keeps the link until the renderer acks its seq (`deep-link-ack`) and re-sends it on every `deep-link-renderer-ready`, so a link sent into a reloading page is not lost and no navigation event has to be caught; preload acks a repeated seq without opening it twice. Unsubscribe, a renderer crash or the window closing pause sending. Layout subscribes only after the saved profile is restored, so the session never opens under `default` by mistake. A link that arrives before the window exists shows it once ready, even after an autostart with `--hidden`.

[[src/renderer/src/screens/Layout/deepLinkOpen.ts#openSessionWithRetry]] retries only transient failures ([[src/renderer/src/screens/Layout/deepLinkOpen.ts#classifySessionError]]: no status, 5xx, 408, 429) after 2, 5 and 10 s, showing «Opening…» with Cancel; 404 means «not found», other 4xx fail at once. [[src/renderer/src/screens/Layout/deepLinkOpen.ts#resolveResumeLoad]] decides each load: an empty history for a linked id is «not found», so a page cannot bind an empty chat to a foreign id, and Retry keeps that check. Cancel gives up only its own link. The most recent action wins: another resume, «New chat», a tab, another agent or another section supersedes a loading session. SSH (legacy) transport errors are no longer turned into an empty history.

[[src/main/deep-link.ts#buildProtocolRegistration]] picks how to register the scheme: the installed exe, the real portable exe (never the temp unpack folder), or nothing in dev unless `HERMES_DEV_REGISTER_PROTOCOL=1`. On Windows the NSIS installer registers and removes it (`build/installer.nsh`); MSI relies on the first launch. See `docs/deep-link.md`.

## IPC Registry

Renderer IPC handlers are isolated from app bootstrap so the registry can be split by domain.

[[src/main/ipc/register.ts#registerIpcHandlers]] currently preserves the existing handler behavior behind one registration function. It receives app-level callbacks for the main window, model-library notifications, connection-config notifications, external URL opening, and active chat abort handles.

The preload contract test also scans updater and voice-overlay registrations, which startup initializes separately. It checks both directions so missing main handlers and unexposed preload channels remain failures.

Wallet and token-balance handlers sit in the same registry: `list-wallets`, `create-wallet`, `import-wallet`, `rename-wallet`, `delete-wallet` (backed by [[wallet-token-balances#Wallet Store]]) and `get-token-balances` (backed by [[wallet-token-balances#Token Balances]]).

## Dotted configuration lookup

Configuration reads follow direct mapping children so a nested feature setting cannot masquerade as a root or parent-level option.

[[src/main/yaml-path.ts#getYamlPath]] walks each dotted segment within its parent block, pins the first segment to column zero, and stops at parent boundaries. Scalar parents cannot be traversed, matching the Agent's nested dictionary lookup semantics for the supported YAML subset.

### Root and parent boundaries

A flat key resolves only at column zero; dotted paths cannot use an indented root or escape their selected parent block.

### Scalar parents

A path through scalar text or an inline collection returns null instead of interpreting later indented text as mapping children.

### Nested siblings

Deep lookups skip unrelated sibling subtrees and comments, support consistent nondefault indentation, and cannot resolve a leaf outside the selected parent.

## Voice transcription IPC

Desktop dictation transcribes locally with GigaAM. A completed recording can be sent to the configured Hermes transcription endpoint after explicit consent for that recording.

[[src/main/ipc/register.ts#registerIpcHandlers]] handles final native and browser captures. On local failure it offers local retry, server transcription through [[src/main/hermes.ts#transcribeAudio]], or cancellation. The native sidecar returns WAV bytes over its local process channel only after a failed final transcription. Browser interim transcription stays local.

The pilot build sets `MAIN_VITE_DICTATION_PILOT=1` at build time. Launching it with `--test-local-dictation-failure` forces the initial final transcription to fail after each recording. The local retry runs the actual model.

## SSH credential persistence

Every RAZUM Desktop SSH `.env` update runs as a remote locked transaction, so overlapping provider and messaging writes preserve unrelated credentials.

[[src/main/ssh-remote.ts#sshSetEnvValue]] sends all mutations through [[src/main/ssh-env-update.ts#REMOTE_ENV_UPDATE_SCRIPT]]. The remote helper locks a stable sibling `.env.lock`, reads the latest file only after acquiring the lock, and replaces it atomically through a same-directory temporary file.

Paths, keys, and values travel as JSON on standard input rather than credential-bearing shell arguments. Existing line endings, unrelated lines, ownership, permissions, ACLs, extended attributes, security labels, and symlink targets are preserved. A new `.env` is created with mode `0600`; unsafe metadata or filesystem failures abort the replacement.

This lock coordinates Desktop writers across processes and connections. Manual tools and Hermes Agent do not use the Desktop lock, so they should not edit the same `.env` concurrently with a Desktop save.

### Concurrent writers

Independent Desktop updates wait for the same remote lock and each read the newest committed file before modifying one key.

### Profile routing and secret transport

The default and named profiles resolve to separate `.env` paths, while every secret stays in the SSH process's standard input and out of its command arguments.

### Failure preservation

Read, validation, fsync, metadata, and replacement failures leave the original credential file unchanged, clean temporary files, and propagate an error to the caller.

## Remote File Delivery

Files the agent produced on a remote Hermes server are fetched through the dashboard's managed-files API, because `/api/media` only serves images from the gateway's own media folders.

[[src/main/remote-files.ts#remoteDownloadFile]] streams `/api/files/download` into `<dest>.part` and renames it only after the whole body arrived, so a dropped connection never leaves a truncated document under the name the user chose. [[src/main/remote-files.ts#remoteFileExists]] probes with a one-byte range request, and [[src/main/remote-files.ts#remoteReadFile]] reads small images into memory for inline display. The save, open and exists handlers in [[src/main/ipc/register.ts]] try this machine's disk first, then this route, then `/api/media` for older servers, and show an error dialog instead of failing silently. The server hands over only files under its managed-files root, which a deployment sets with `HERMES_DASHBOARD_FILES_ROOT`.
