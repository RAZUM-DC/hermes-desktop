import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  Menu,
  Notification,
  dialog,
  clipboard,
} from "electron";
import { extname, join } from "path";
import { randomUUID } from "crypto";
import { readdir, readFile, stat } from "fs/promises";
import type { Attachment } from "../../shared/attachments";
import type { SessionModelOverride } from "../../shared/model-override";
import type { AppLocale } from "../../shared/i18n/types";
import type {
  DesktopSessionContinuationItem,
  DesktopSessionLocalError,
} from "../../shared/session-continuation";
import { stageAttachment, clearStagedAttachments } from "../attachment-staging";
import { uploadRemoteAttachment } from "../remote-upload";
import { persistPromptImageAttachments } from "../session-attachment-store";
import { markAutoTitled, wasAutoTitled } from "../auto-title-store";
import {
  discoverProviderModels,
  getModelContextWindow,
} from "../model-discovery";
import {
  persistSessionContinuation,
  persistSessionLocalError,
} from "../session-continuation-store";
import {
  getSessionContextFolder,
  setSessionContextFolder,
  getRecentSessionContextFolders,
} from "../session-context-folder-store";
import {
  getSessionModelOverride,
  setSessionModelOverride,
} from "../session-model-override-store";
import {
  imageMimeForPath,
  materializeDataUrlToTemp,
  promptSaveDestination,
  readMediaAsDataUrl,
  saveMedia,
  mediaFileExists,
  tempMediaPath,
  writeMediaToPath,
} from "../media";
import { openTerminalInDirectory } from "../terminal-launcher";
import {
  checkInstallStatus,
  verifyInstall,
  runInstall,
  inspectInstallTarget,
  validateHermesHome,
  setHermesHomeOverride,
  getHermesVersion,
  clearVersionCache,
  runHermesDoctor,
  runHermesUpdate,
  checkOpenClawExists,
  runClawMigrate,
  runHermesBackup,
  runHermesImport,
  runHermesDump,
  discoverMemoryProviders,
  readLogs,
  type InstallProgress,
} from "../installer";
import {
  ensureLocalDashboardCompatibility,
  ensureSshDashboardCompatibility,
} from "../hermes-agent-compat";
import {
  addMcpServer,
  installMcpCatalogEntry,
  listMcpCatalog,
  listMcpServers,
  removeMcpServer,
  setMcpServerEnabled,
  testMcpServer,
  type McpServerInput,
} from "../mcp-servers";
import {
  runHermesAuthLogin,
  cancelHermesAuthLogin,
  detectDeviceCode,
} from "../hermes-auth";
import { writeReenrollFlag } from "../companion";
import { listMemoryFacts } from "../memory-bank";
import {
  attachBytes,
  attachFiles,
  attachmentBytes,
  attachmentDataUrl,
  attachmentPath,
  deleteNote,
  listNotes,
  removeAttachment,
  saveNote,
} from "../notes-store";
import type { NoteInput } from "../notes-store";
import {
  isAutostartEnabled,
  isAutostartSupported,
  setAutostart,
} from "../autostart";
import {
  isRemoteMode,
  isRemoteOnlyMode,
  sendMessage,
  transcribeAudio,
  startGateway,
  startGatewayDetailed,
  stopGateway,
  isGatewayRunning,
  testRemoteConnection,
  restartGateway,
  notifyProfileSwitched,
  ensureSshTunnelIfNeeded,
  setSshRemoteApiKey,
  getRemoteAuthHeader,
  bindPendingApproval,
  resolvePendingClarify,
  resolvePendingApproval,
} from "../hermes";
import { captureRegion, captureScreen, ScreenshotError } from "../screenshot";
import type { ScreenshotResponse } from "../../shared/screenshot";
import {
  cancelLocalRecording,
  isVoiceSidecarAvailable,
  partialLocalTranscript,
  startLocalRecording,
  stopLocalRecording,
  transcribeAudioLocally,
} from "../voice-sidecar";
import {
  getDashboardStatus,
  groupsRpc,
  startDashboard,
  stopDashboard,
} from "../dashboard";
import {
  startSshTunnel,
  ensureSshTunnel,
  getSshTunnelUrl,
  stopSshTunnel,
  testSshConnection,
  isSshTunnelActive,
  isSshTunnelHealthy,
} from "../ssh-tunnel";
import {
  getClaw3dStatus,
  setupClaw3d,
  startDevServer,
  stopDevServer,
  startAdapter,
  stopAdapter,
  startAll as startClaw3dAll,
  stopAll as stopClaw3d,
  getClaw3dLogs,
  setClaw3dPort,
  getClaw3dPort,
  setClaw3dWsUrl,
  getClaw3dWsUrl,
  waitForClaw3dReady,
  type Claw3dSetupProgress,
} from "../claw3d";
import { startOfficeStack } from "../office-start";
import {
  readEnv,
  setEnvValue,
  getConfigValue,
  setConfigValue,
  getHermesHome,
  getModelConfig,
  setModelConfig,
  getCredentialPool,
  setCredentialPool,
  addCredentialPoolEntry,
  getConnectionConfig,
  getPublicConnectionConfig,
  normalizeRemoteChatTransport,
  resolveConnectionApiKeyUpdate,
  setConnectionConfig,
  getPlatformEnabled,
  setPlatformEnabled,
  getApiServerKeyStatus,
  invalidateSecretsCache,
  type ConnectionConfig,
} from "../config";
import {
  getAuxiliaryConfig,
  setAuxiliaryTask,
  resetAuxiliaryToAuto,
} from "../auxiliary-config";
import {
  applySessionLocalOverlays,
  listSessions,
  getSessionMessages,
  searchSessions,
  deleteSession,
  deleteSessions,
} from "../sessions";
import {
  syncSessionCache,
  listCachedSessions,
  updateSessionTitle,
} from "../session-cache";
import {
  remoteDeleteSession,
  remoteDeleteSessions,
  remoteGetSessionMessages,
  remoteListCachedSessions,
  remoteListSessions,
  remoteReadMediaAsDataUrl,
  remoteSearchSessions,
  remoteUpdateSessionTitle,
  type RemoteSessionConfig,
} from "../remote-sessions";
import {
  remoteDownloadFile,
  remoteFileExists,
  remoteReadFile,
  type RemoteFileFailure,
} from "../remote-files";
import { t as translate } from "../../shared/i18n";
import {
  remoteGetHermesHome,
  remoteGetHermesVersion,
} from "../remote-metadata";
import {
  remoteAddModel,
  remoteGetModelConfig,
  remoteListModels,
  remoteRemoveModel,
  remoteSetModelConfig,
  remoteUpdateModel,
} from "../remote-models";
import {
  listModels,
  addModel,
  removeModel,
  updateModel,
  type SavedModel,
} from "../models";
import { validateChatReadiness } from "../validation";
import {
  runConfigHealthCheck,
  autoFixIssue,
  readConfigFixLog,
  type IssueCode,
} from "../config-health";
import {
  listProfiles,
  createProfile,
  deleteProfile,
  setActiveProfile,
} from "../profiles";
import {
  setProfileColor,
  setProfileAvatar,
  removeProfileAvatar,
} from "../profile-meta";
import {
  createWallet,
  deleteWallet,
  importWallet,
  listWallets,
  renameWallet,
} from "../wallet-store";
import { getTokenBalances } from "../wallet-balances";
import type { ImportWalletInput } from "../../shared/wallets";
import { getActiveProfileNameSync } from "../utils";
import {
  readMemory,
  addMemoryEntry,
  updateMemoryEntry,
  removeMemoryEntry,
  writeUserProfile,
} from "../memory";
import { readSoul, writeSoul, resetSoul } from "../soul";
import {
  getPlatformToolsets,
  getToolsets,
  setMessagingPlatformToolsetEnabled,
  setToolsetEnabled,
} from "../tools";
import {
  fetchRegistry,
  fetchModelRegistry,
  fetchRegistryDetail,
  listInstalledRegistry,
  installRegistryItem,
  type RegistryKind,
  type RegistryItem,
} from "../registry";
import {
  listInstalledSkills,
  listBundledSkills,
  getSkillContent,
  installSkill,
  uninstallSkill,
} from "../skills";
import {
  listCronJobs,
  createCronJob,
  removeCronJob,
  pauseCronJob,
  resumeCronJob,
  triggerCronJob,
} from "../cronjobs";
import {
  applyMessagingPlatformUpdate,
  buildDesktopMessagingPlatforms,
  fetchRemoteMessagingPlatforms,
  readLocalGatewayPlatformStates,
  testDesktopMessagingPlatform,
  testRemoteMessagingPlatform,
  updateRemoteMessagingPlatform,
} from "../messaging-platforms";
import {
  listBoards as kanbanListBoards,
  currentBoard as kanbanCurrentBoard,
  switchBoard as kanbanSwitchBoard,
  createBoard as kanbanCreateBoard,
  removeBoard as kanbanRemoveBoard,
  listTasks as kanbanListTasks,
  getTask as kanbanGetTask,
  createTask as kanbanCreateTask,
  assignTask as kanbanAssignTask,
  completeTask as kanbanCompleteTask,
  blockTask as kanbanBlockTask,
  unblockTask as kanbanUnblockTask,
  archiveTask as kanbanArchiveTask,
  promoteTask as kanbanPromoteTask,
  scheduleTask as kanbanScheduleTask,
  specifyTask as kanbanSpecifyTask,
  reclaimTask as kanbanReclaimTask,
  commentTask as kanbanCommentTask,
  dispatchOnce as kanbanDispatchOnce,
  listClaw3dHqTasks as kanbanListClaw3dHqTasks,
  type CreateTaskInput,
  listStaffAgents,
  agentKanbanRequest,
  agentMontageArtifact,
} from "../kanban";
import { getAppLocale, setAppLocale } from "../locale";
import {
  browsersToRemind,
  detectBrowserExtension,
  EXTENSION_STORE_URL,
  openExtensionStore,
  readReminderPrefs,
  snoozedPrefs,
  writeReminderPrefs,
  type BrowserId,
} from "../browser-extension";
import {
  sshListInstalledSkills,
  sshGetSkillContent,
  sshInstallSkill,
  sshUninstallSkill,
  sshListBundledSkills,
  sshReadMemory,
  sshAddMemoryEntry,
  sshUpdateMemoryEntry,
  sshRemoveMemoryEntry,
  sshWriteUserProfile,
  sshReadSoul,
  sshWriteSoul,
  sshResetSoul,
  sshGetToolsets,
  sshGetPlatformToolsets,
  sshSetToolsetEnabled,
  sshSetMessagingPlatformToolsetEnabled,
  sshReadEnv,
  sshSetEnvValue,
  sshGetConfigValue,
  sshSetConfigValue,
  sshGetHermesHome,
  sshGetModelConfig,
  sshSetModelConfig,
  sshListSessions,
  sshGetSessionMessages,
  sshSearchSessions,
  sshListProfiles,
  sshCreateProfile,
  sshDeleteProfile,
  sshGatewayStatus,
  sshStartGateway,
  sshStopGateway,
  sshReadRemoteApiKey,
  sshResolveApiServerPort,
  sshReadDirectory,
  sshGetHermesVersion,
  sshReadLogs,
  sshGetPlatformEnabled,
  sshSetPlatformEnabled,
  sshListCachedSessions,
  sshRunDoctor,
  sshListModels,
  sshAddModel,
  sshRemoveModel,
  sshUpdateModel,
  sshRunUpdate,
  sshRunDump,
  sshDiscoverMemoryProviders,
} from "../ssh-remote";

export interface IpcContext {
  activeRuns: Map<string, () => void>;
  getMainWindow: () => BrowserWindow | null;
  notifyConnectionConfigChanged: () => void;
  notifyModelLibraryChanged: () => void;
  openExternalUrl: (rawUrl: unknown) => void;
}

const APP_NAME = process.env.HERMES_DESKTOP_APP_NAME?.trim() || "Hermes One";

type RemoteSessionBridgeConfig = RemoteSessionConfig;

function activeSessionProfile(profile?: string): string {
  return profile?.trim() || getActiveProfileNameSync();
}

function scopedRemoteSessionConfig(
  conn: ConnectionConfig,
  profile?: string,
): RemoteSessionConfig {
  return { ...conn, profile: activeSessionProfile(profile) };
}

async function getSshDashboardSessionConfig(
  conn: ConnectionConfig,
  profile?: string,
): Promise<RemoteSessionBridgeConfig> {
  if (conn.mode !== "ssh" || !conn.ssh)
    throw new Error("SSH connection is not configured.");
  if (!(await sshGatewayStatus(conn.ssh, profile)))
    await sshStartGateway(conn.ssh, profile);
  const remotePort = await sshResolveApiServerPort(conn.ssh, profile);
  await ensureSshTunnel({ ...conn.ssh, remotePort });
  const remoteUrl = getSshTunnelUrl();
  const apiKey = conn.apiKey.trim() || (await sshReadRemoteApiKey(conn.ssh));
  if (!remoteUrl) throw new Error("SSH tunnel is not active.");
  if (!apiKey.trim())
    throw new Error(
      "SSH dashboard sessions need a configured dashboard token or API_SERVER_KEY on the remote Hermes host.",
    );
  setSshRemoteApiKey(apiKey);
  return { remoteUrl, apiKey, profile };
}

async function withSshDashboardSessions<T>(
  conn: ConnectionConfig,
  dashboardOperation: (config: RemoteSessionBridgeConfig) => Promise<T>,
  legacyOperation?: () => Promise<T> | T,
  profile?: string,
): Promise<T> {
  if (conn.sshChatTransport === "legacy") {
    if (legacyOperation) return legacyOperation();
    throw new Error("This SSH session operation requires dashboard transport.");
  }
  try {
    return await dashboardOperation(
      await getSshDashboardSessionConfig(conn, profile),
    );
  } catch (err) {
    if (conn.sshChatTransport === "auto" && legacyOperation)
      return legacyOperation();
    throw err;
  }
}

async function withSshDashboardModelLibrary<T>(
  conn: ConnectionConfig,
  dashboardOperation: (config: RemoteSessionBridgeConfig) => Promise<T>,
  legacyOperation: () => Promise<T> | T,
  profile?: string,
): Promise<T> {
  if (conn.mode !== "ssh" || !conn.ssh)
    throw new Error("SSH connection is not configured.");
  if (conn.sshChatTransport === "legacy") return legacyOperation();
  const compat = await ensureSshDashboardCompatibility(conn.ssh);
  if (!compat.ok) {
    console.warn(
      "[ssh-model-library] Dashboard model-library compatibility check failed",
      compat.error ? compat.detail + ": " + compat.error : compat.detail,
    );
  } else if (compat.applied) {
    try {
      await sshStopGateway(conn.ssh);
    } catch (err) {
      console.warn("[ssh-model-library] Failed to stop patched gateway", err);
    }
    stopSshTunnel();
    await sshStartGateway(conn.ssh, profile);
  }
  return dashboardOperation(await getSshDashboardSessionConfig(conn, profile));
}

async function withRemoteDashboard<T>(
  conn: ConnectionConfig,
  dashboardOperation: () => Promise<T>,
  legacyOperation: () => Promise<T> | T,
): Promise<T> {
  if (conn.remoteChatTransport === "legacy") return legacyOperation();
  try {
    return await dashboardOperation();
  } catch (err) {
    if (conn.remoteChatTransport === "auto") return legacyOperation();
    throw err;
  }
}

async function getActiveDashboardMediaConfig(): Promise<RemoteSessionBridgeConfig | null> {
  const conn = getConnectionConfig();
  if (conn.mode === "remote") {
    if (conn.remoteChatTransport === "legacy") return null;
    if (!conn.remoteUrl.trim() || !conn.apiKey.trim()) return null;
    return { remoteUrl: conn.remoteUrl, apiKey: conn.apiKey };
  }
  if (conn.mode === "ssh") {
    if (conn.sshChatTransport === "legacy") return null;
    try {
      return await getSshDashboardSessionConfig(conn);
    } catch {
      return null;
    }
  }
  return null;
}

/** Inline images are read whole into memory; anything larger is offered as a download instead. */
const REMOTE_INLINE_IMAGE_MAX_BYTES = 25 * 1024 * 1024;
const REMOTE_FILE_PROBE_TTL_MS = { found: 60_000, missing: 10_000 };
const REMOTE_FILE_PROBE_CACHE_LIMIT = 500;
const remoteFileProbeCache = new Map<
  string,
  { exists: boolean; expires: number }
>();

/**
 * Extensions the OS would run rather than display. A file fetched from the
 * server is never handed to the shell with one of these — it can only be saved.
 */
const UNSAFE_TO_OPEN_EXTENSIONS = new Set([
  ".bat",
  ".cmd",
  ".com",
  ".exe",
  ".hta",
  ".jar",
  ".js",
  ".jse",
  ".lnk",
  ".msi",
  ".ps1",
  ".reg",
  ".scr",
  ".vbs",
  ".wsf",
]);

function isDirectMediaSource(src: string): boolean {
  return src.startsWith("data:") || /^https?:\/\//i.test(src);
}

async function readMediaForCurrentConnection(
  filePath: string,
): Promise<string | null> {
  const local = readMediaAsDataUrl(filePath);
  if (local) return local;
  const remote = await getActiveDashboardMediaConfig();
  if (!remote) return null;
  const viaMedia = await remoteReadMediaAsDataUrl(remote, filePath);
  if (viaMedia) return viaMedia;
  // /api/media only serves the gateway's own media folders; an image the agent
  // saved next to its other results comes through the managed-files API.
  const mime = imageMimeForPath(filePath);
  if (!mime) return null;
  const buffer = await remoteReadFile(
    remote,
    filePath,
    REMOTE_INLINE_IMAGE_MAX_BYTES,
  );
  return buffer ? `data:${mime};base64,${buffer.toString("base64")}` : null;
}

async function mediaFileExistsForCurrentConnection(
  filePath: string,
): Promise<boolean> {
  if (mediaFileExists(filePath)) return true;
  const remote = await getActiveDashboardMediaConfig();
  if (!remote) return false;
  // A chat row asks again every time it is mounted, and the transcript is
  // re-read often; remember the answer briefly instead of probing each time.
  const key = `${remote.remoteUrl}\n${filePath}`;
  const cached = remoteFileProbeCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.exists;
  const exists =
    (await remoteFileExists(remote, filePath)) ||
    (await remoteReadMediaAsDataUrl(remote, filePath)) !== null;
  if (remoteFileProbeCache.size >= REMOTE_FILE_PROBE_CACHE_LIMIT) {
    remoteFileProbeCache.clear();
  }
  remoteFileProbeCache.set(key, {
    exists,
    expires:
      Date.now() +
      (exists
        ? REMOTE_FILE_PROBE_TTL_MS.found
        : REMOTE_FILE_PROBE_TTL_MS.missing),
  });
  return exists;
}

/** Tell the user why a file from the server could not be fetched, instead of failing silently. */
function reportRemoteFileFailure(
  win: BrowserWindow | null,
  name: string,
  failure: RemoteFileFailure,
): void {
  const locale = getAppLocale();
  const reason =
    failure.status === 403
      ? translate("chat.media.downloadForbidden", locale)
      : failure.status === 404
        ? translate("chat.media.downloadNotFound", locale)
        : failure.status === null
          ? translate("chat.media.downloadInterrupted", locale)
          : "";
  const technical =
    failure.status === null
      ? failure.message
      : `${failure.message} (HTTP ${failure.status})`.trim();
  const options = {
    type: "error" as const,
    message: translate("chat.media.downloadFailed", locale, { name }),
    detail: [reason, technical].filter(Boolean).join("\n"),
  };
  void (win
    ? dialog.showMessageBox(win, options)
    : dialog.showMessageBox(options));
}

/**
 * Save a media source to a place the user picks. Data URLs, web URLs and files
 * on this machine go the direct way; a path that only exists on the remote
 * Hermes server is streamed down through the managed-files API.
 */
async function saveMediaForCurrentConnection(
  src: string,
  name: string,
  win: BrowserWindow | null,
): Promise<boolean> {
  if (isDirectMediaSource(src) || mediaFileExists(src)) {
    return saveMedia(src, name, win);
  }
  const remote = await getActiveDashboardMediaConfig();
  if (!remote) return saveMedia(src, name, win);

  let dest: string | null;
  try {
    dest = await promptSaveDestination(name, win);
  } catch {
    return false;
  }
  if (!dest) return false;

  const result = await remoteDownloadFile(remote, src, dest);
  if (result.ok) return true;
  // Older servers, and images kept in the gateway's media folders, are only
  // reachable through /api/media.
  const dataUrl = await remoteReadMediaAsDataUrl(remote, src);
  if (dataUrl && (await writeMediaToPath(dataUrl, dest))) return true;
  reportRemoteFileFailure(win, name, result);
  return false;
}

/** Open a media source with the OS default handler, fetching it from the server first when needed. */
async function openMediaForCurrentConnection(
  src: string,
  name: string,
  win: BrowserWindow | null,
): Promise<void> {
  let target: string | null = null;
  if (src.startsWith("data:")) {
    target = materializeDataUrlToTemp(src, name);
  } else if (mediaFileExists(src)) {
    target = src;
  } else {
    const remote = await getActiveDashboardMediaConfig();
    if (!remote) {
      target = src;
    } else if (UNSAFE_TO_OPEN_EXTENSIONS.has(extname(name).toLowerCase())) {
      const locale = getAppLocale();
      const options = {
        type: "warning" as const,
        message: name,
        detail: translate("chat.media.openBlocked", locale),
      };
      void (win
        ? dialog.showMessageBox(win, options)
        : dialog.showMessageBox(options));
      return;
    } else {
      const tempPath = tempMediaPath(src, name);
      const result = await remoteDownloadFile(remote, src, tempPath);
      if (result.ok) {
        target = tempPath;
      } else {
        const dataUrl = await remoteReadMediaAsDataUrl(remote, src);
        target = dataUrl ? materializeDataUrlToTemp(dataUrl, name) : null;
        if (!target) {
          reportRemoteFileFailure(win, name, result);
          return;
        }
      }
    }
  }
  if (!target) return;
  const err = await shell.openPath(target);
  if (err) console.error("[media] open failed:", err);
}

/**
 * Resolve the saved-model library entry for an activated (provider, model) so
 * its `apiMode`/`contextLength` can be mirrored into config.yaml. When several
 * entries share the same provider+model — e.g. two `custom` endpoints exposing
 * the same model id over different transports/base URLs — a bare provider+model
 * `find` would return the wrong one and persist its transport, routing requests
 * over the wrong protocol. Disambiguate by base URL in that case; fall back to
 * the first match when none align (single-entry activations are unaffected).
 */
function resolveLibraryModelEntry(
  provider: string,
  model: string,
  baseUrl: string,
): SavedModel | undefined {
  const matches = listModels().filter(
    (m) => m.provider === provider && m.model === model,
  );
  if (matches.length <= 1) return matches[0];
  const norm = (u: string | undefined): string =>
    (u || "").trim().replace(/\/+$/, "");
  const target = norm(baseUrl);
  return matches.find((m) => norm(m.baseUrl) === target) ?? matches[0];
}

export function registerIpcHandlers(context: IpcContext): void {
  const {
    activeRuns,
    getMainWindow,
    notifyConnectionConfigChanged,
    notifyModelLibraryChanged,
    openExternalUrl,
  } = context;
  const mainWindow = getMainWindow();
  // The flag is compiled into the pilot bundle only. Each new recording
  // simulates the initial failure, while Retry still runs the real model.
  const simulateVoiceFailure =
    (import.meta.env as ImportMetaEnv & { MAIN_VITE_DICTATION_PILOT?: string })
      .MAIN_VITE_DICTATION_PILOT === "1" &&
    process.argv.includes("--test-local-dictation-failure");
  let resolvingVoiceFailure = false;
  async function recoverDictation(
    sender: Electron.WebContents,
    audio: Uint8Array,
    mimeType: string,
    retry: () => Promise<string>,
    profile?: string,
  ): Promise<string> {
    if (!audio.byteLength || resolvingVoiceFailure || sender.isDestroyed())
      return "";
    resolvingVoiceFailure = true;
    const ru = getAppLocale() === "ru";
    try {
      for (;;) {
        const options: Electron.MessageBoxOptions = {
          type: "warning",
          message: ru
            ? "Локальное распознавание не удалось"
            : "Local transcription failed",
          detail: ru
            ? "Повторите распознавание на ПК или разрешите отправить эту запись на сервер РАЗУМ для расшифровки."
            : "Retry on this PC or allow this recording to be sent to the RAZUM server for transcription.",
          buttons: ru
            ? [
                "Повторить локально",
                "Отправить эту запись на сервер РАЗУМ",
                "Отмена",
              ]
            : [
                "Retry locally",
                "Send this recording to the RAZUM server",
                "Cancel",
              ],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
        };
        const owner = getMainWindow();
        const { response } = await (owner && !owner.isDestroyed()
          ? dialog.showMessageBox(owner, options)
          : dialog.showMessageBox(options));
        if (sender.isDestroyed() || response === 2) return "";
        if (response === 1) {
          console.info("[dictation] server transcription explicitly approved");
          return await transcribeAudio(audio, mimeType, profile);
        }
        if (response !== 0) return "";
        try {
          return await retry();
        } catch {
          if (sender.isDestroyed()) return "";
        }
      }
    } finally {
      resolvingVoiceFailure = false;
    }
  }
  // Installation
  ipcMain.handle("check-install", () => {
    return checkInstallStatus();
  });

  ipcMain.handle("verify-install", () => verifyInstall());

  ipcMain.handle("start-install", async (event) => {
    try {
      await runInstall((progress: InstallProgress) => {
        event.sender.send("install-progress", progress);
      }, mainWindow);
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // Pre-install inspection + "use an existing installation" (issue #272).
  ipcMain.handle("inspect-install-target", () => inspectInstallTarget());
  ipcMain.handle("validate-hermes-home", (_event, dir: string) =>
    validateHermesHome(dir),
  );
  ipcMain.handle("adopt-hermes-home", (_event, dir: string) => {
    if (!validateHermesHome(dir)) return false;
    // Persist the choice only. HERMES_HOME is resolved once at module
    // load, so the override takes effect on the next launch — the renderer
    // asks the user to restart. (An app-driven relaunch is unreliable
    // under the dev server, which is torn down with the process.)
    setHermesHomeOverride(dir);
    return true;
  });
  ipcMain.handle("quit-app", () => app.quit());

  // Hermes engine info
  ipcMain.handle("get-hermes-version", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteGetHermesVersion(conn);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetHermesVersion(config),
        () => sshGetHermesVersion(conn.ssh),
      );
    return getHermesVersion();
  });
  ipcMain.handle("refresh-hermes-version", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteGetHermesVersion(conn);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetHermesVersion(config),
        () => sshGetHermesVersion(conn.ssh),
      );
    clearVersionCache();
    return getHermesVersion();
  });
  ipcMain.handle("run-hermes-doctor", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshRunDoctor(conn.ssh);
    return runHermesDoctor();
  });
  ipcMain.handle("run-hermes-update", async (event) => {
    try {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        event.sender.send("install-progress", {
          step: 1,
          totalSteps: 1,
          title: "Updating remote Hermes Agent",
          detail: "Running hermes update over SSH...",
          log: "Running hermes update over SSH...\n",
        });
        await sshRunUpdate(conn.ssh);
        const compat = await ensureSshDashboardCompatibility(conn.ssh);
        if (!compat.ok) {
          event.sender.send("install-progress", {
            step: 1,
            totalSteps: 1,
            title: "Updating remote Hermes Agent",
            detail: "Dashboard compatibility check needs attention.",
            log: `Dashboard compatibility warning: ${
              compat.error ? `${compat.detail}: ${compat.error}` : compat.detail
            }\n`,
          });
        }
        await sshStartGateway(conn.ssh);
        await startSshTunnel(conn.ssh);
        const key = conn.apiKey.trim() || (await sshReadRemoteApiKey(conn.ssh));
        setSshRemoteApiKey(key);
        return { success: true };
      }
      await runHermesUpdate((progress: InstallProgress) => {
        event.sender.send("install-progress", progress);
      });
      const compat = ensureLocalDashboardCompatibility();
      if (!compat.ok) {
        event.sender.send("install-progress", {
          step: 1,
          totalSteps: 1,
          title: "Updating Hermes Agent",
          detail: "Dashboard compatibility check needs attention.",
          log: `Dashboard compatibility warning: ${
            compat.error ? `${compat.detail}: ${compat.error}` : compat.detail
          }\n`,
        });
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // OpenClaw migration
  ipcMain.handle("check-openclaw", () => checkOpenClawExists());
  ipcMain.handle("run-claw-migrate", async (event) => {
    try {
      await runClawMigrate((progress: InstallProgress) => {
        event.sender.send("install-progress", progress);
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // OAuth provider sign-in — spawns `hermes auth add <provider> --type
  // oauth`, streaming the CLI's output to the renderer's sign-in modal.
  ipcMain.handle("oauth-login", (event, provider: string, profile?: string) => {
    // Codex uses a device-code flow: it prints a URL + code instead
    // of opening a browser. Watch the stream for that prompt, then
    // open the page and pre-copy the code so the user just pastes.
    let buffer = "";
    let deviceHandled = false;
    return runHermesAuthLogin(
      provider,
      (chunk) => {
        // The user can close the modal mid-flow before cancelHermesAuthLogin
        // tears down the subprocess; any send on a destroyed sender throws.
        if (event.sender.isDestroyed()) return;
        event.sender.send("oauth-login-progress", chunk);
        if (deviceHandled) return;
        buffer += chunk;
        const device = detectDeviceCode(buffer);
        if (device) {
          deviceHandled = true;
          openExternalUrl(device.url);
          clipboard.writeText(device.code);
          event.sender.send(
            "oauth-login-progress",
            `\n→ Code ${device.code} copied to clipboard — opening browser...\n`,
          );
        }
      },
      profile,
    );
  });
  ipcMain.handle("oauth-login-cancel", () => cancelHermesAuthLogin());

  // Войти снова без рестарта: триггерим повторный enroll в companion.
  ipcMain.handle("companion-reenroll", () => writeReenrollFlag());

  // Configuration (profile-aware)
  ipcMain.handle("get-locale", () => getAppLocale());
  ipcMain.handle("set-locale", (_event, locale: AppLocale) =>
    setAppLocale(locale),
  );

  ipcMain.handle("get-env", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshReadEnv(conn.ssh, profile);
    return readEnv(profile);
  });

  // Pre-send chat readiness — answers "if Send is clicked right now,
  // will it work?". Fail-open semantics: any uncertain state returns
  // `ok: true`, so the renderer never false-blocks a Send.
  type ChatReadinessOverride = Parameters<typeof validateChatReadiness>[1];
  ipcMain.handle(
    "validate-chat-readiness",
    (_event, profile?: string, override?: ChatReadinessOverride) => {
      const conn = getConnectionConfig();
      return validateChatReadiness(profile, override, {
        checkLocalConfig: conn.mode === "local",
      });
    },
  );

  // Config-health audit + per-issue auto-fix. The renderer renders a
  // dismissible banner above the chat input and a full report in the
  // Settings → Diagnose section. Auto-fixes are additive only — never
  // delete; always log to ~/.hermes/logs/config-fixes.log.
  ipcMain.handle("get-config-health", (_event, profile?: string) => {
    return runConfigHealthCheck(profile);
  });

  ipcMain.handle("rerun-config-health", (_event, profile?: string) => {
    return runConfigHealthCheck(profile);
  });

  ipcMain.handle(
    "autofix-config-issue",
    (
      _event,
      code: IssueCode,
      profile?: string,
      context?: Record<string, string>,
    ) => {
      return autoFixIssue(code, profile, context);
    },
  );

  ipcMain.handle("get-config-fix-log", (_event, maxEntries?: number) => {
    return readConfigFixLog(maxEntries);
  });

  ipcMain.handle(
    "set-env",
    async (_event, key: string, value: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        await sshSetEnvValue(conn.ssh, key, value, profile);
        return true;
      }
      setEnvValue(key, value, profile);
      // Restart gateway so it picks up the new API key.
      // The earlier condition had a precedence bug —
      //   `(isGatewayRunning() && _API_KEY) || _TOKEN || HF_TOKEN`
      // — that triggered a restart for `_TOKEN`/`HF_TOKEN` writes even
      // when no local gateway was running, which in remote mode hit the
      // `startGateway` path with no local install (issue #266).
      // restartGateway() now also self-gates on isRemoteMode(), so this
      // is belt-and-braces, but the condition is fixed too for clarity.
      const looksLikeCredential =
        key.endsWith("_API_KEY") ||
        key.endsWith("_TOKEN") ||
        key === "HF_TOKEN";
      if (isGatewayRunning(profile) && looksLikeCredential) {
        restartGateway(profile);
      }
      return true;
    },
  );

  ipcMain.handle("get-config", (_event, key: string, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetConfigValue(conn.ssh, key, profile);
    return getConfigValue(key, profile);
  });

  ipcMain.handle(
    "set-config",
    async (_event, key: string, value: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        await sshSetConfigValue(conn.ssh, key, value, profile);
        return true;
      }
      setConfigValue(key, value, profile);
      return true;
    },
  );

  ipcMain.handle("get-hermes-home", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteGetHermesHome(conn);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetHermesHome(config),
        () => sshGetHermesHome(conn.ssh, profile),
      );
    return getHermesHome(profile);
  });

  ipcMain.handle("get-model-config", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    const scopedProfile = activeSessionProfile(profile);
    if (conn.mode === "remote")
      return withRemoteDashboard(
        conn,
        () =>
          remoteGetModelConfig(scopedRemoteSessionConfig(conn, scopedProfile)),
        () => getModelConfig(profile),
      );
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetModelConfig(config),
        () => sshGetModelConfig(conn.ssh!, profile),
        scopedProfile,
      );
    return getModelConfig(profile);
  });

  ipcMain.handle(
    "set-model-config",
    async (
      _event,
      provider: string,
      model: string,
      baseUrl: string,
      profile?: string,
    ) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote") {
        return withRemoteDashboard(
          conn,
          () =>
            remoteSetModelConfig(
              scopedRemoteSessionConfig(conn, scopedProfile),
              provider,
              model,
              baseUrl,
            ),
          () => {
            const prev = getModelConfig(profile);
            // Same library-mirroring as the pure-local path below: carry the
            // activated model's context-window and api_mode into config.yaml
            // so this local fallback write doesn't leave a stale transport.
            const libEntry = resolveLibraryModelEntry(provider, model, baseUrl);
            setModelConfig(
              provider,
              model,
              baseUrl,
              profile,
              libEntry?.contextLength ?? null,
              libEntry?.apiMode ?? null,
            );
            if (
              isGatewayRunning(profile) &&
              (prev.provider !== provider ||
                prev.model !== model ||
                prev.baseUrl !== baseUrl)
            ) {
              restartGateway(profile);
            }
            return true;
          },
        );
      }
      if (conn.mode === "ssh" && conn.ssh) {
        return withSshDashboardSessions(
          conn,
          (config) => remoteSetModelConfig(config, provider, model, baseUrl),
          async () => {
            const prev = await sshGetModelConfig(conn.ssh!, profile);
            await sshSetModelConfig(
              conn.ssh!,
              provider,
              model,
              baseUrl,
              profile,
            );
            if (
              (await sshGatewayStatus(conn.ssh!)) &&
              (prev.provider !== provider ||
                prev.model !== model ||
                prev.baseUrl !== baseUrl)
            ) {
              await sshStopGateway(conn.ssh!);
              await sshStartGateway(conn.ssh!);
            }
            return true;
          },
          scopedProfile,
        );
      }
      const prev = getModelConfig(profile);
      // Mirror the activated model's context-window override and API-protocol
      // mode (if any) into config.yaml so the gauge, the agent's
      // auto-compaction threshold, and the runtime transport all match the
      // model being activated. Passing `null` when the library entry has none
      // clears any stale value left by a previously-active model — critical for
      // `api_mode`, since a leftover `anthropic_messages`/`chat_completions`
      // would otherwise route the new endpoint over the wrong protocol.
      const libEntry = resolveLibraryModelEntry(provider, model, baseUrl);
      setModelConfig(
        provider,
        model,
        baseUrl,
        profile,
        libEntry?.contextLength ?? null,
        libEntry?.apiMode ?? null,
      );

      // Restart gateway when provider, model, or endpoint changes so it picks up new config
      if (
        isGatewayRunning(profile) &&
        (prev.provider !== provider ||
          prev.model !== model ||
          prev.baseUrl !== baseUrl)
      ) {
        restartGateway(profile);
      }

      return true;
    },
  );

  // Auxiliary (side-task) model routing
  ipcMain.handle("get-auxiliary-config", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      // TODO: SSH path for auxiliary config (requires sshGetAuxiliaryConfig)
      return [];
    }
    return getAuxiliaryConfig(profile);
  });

  ipcMain.handle(
    "set-auxiliary-task",
    async (
      _event,
      task: string,
      cfg: { provider: string; model: string; baseUrl: string },
      profile?: string,
    ) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        // TODO: SSH path for auxiliary config (requires sshSetAuxiliaryTask)
        return false;
      }
      setAuxiliaryTask(task, cfg, profile);

      // Restart gateway so it picks up the new auxiliary config
      if (isGatewayRunning(profile)) {
        restartGateway(profile);
      }

      return true;
    },
  );

  ipcMain.handle("reset-auxiliary-config", async (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      // TODO: SSH path for auxiliary config (requires sshResetAuxiliaryConfig)
      return false;
    }
    resetAuxiliaryToAuto(profile);

    // Restart gateway so it picks up the reset
    if (isGatewayRunning(profile)) {
      restartGateway(profile);
    }

    return true;
  });

  // API_SERVER_KEY management — lets the renderer detect a missing key and
  // generate one with a button click (local mode) or show instructions (remote/SSH).
  // Additive shape: `hasKey` stays the required primary field; `providerId` /
  // `checkedAt` are optional extras for a follow-up Settings/Gateway UI.
  ipcMain.handle("get-api-server-key-status", (_event, profile?: string) =>
    getApiServerKeyStatus(profile),
  );

  // Drops the cached secrets-provider values so the next status check re-reads
  // the vault — lets the renderer's "Refresh from vault" button take effect
  // immediately instead of waiting out the cache TTL.
  ipcMain.handle("invalidate-secrets-cache", () => {
    invalidateSecretsCache();
  });

  ipcMain.handle(
    "generate-api-server-key",
    async (_event, profile?: string) => {
      const { randomUUID } = await import("crypto");
      const key = `desk-${randomUUID()}`;
      // Write to both the active profile .env and the default .env so the
      // gateway (which reads the profile .env) and the desktop (which reads
      // the default .env as fallback) both see the same key.
      setEnvValue("API_SERVER_KEY", key, profile);
      if (profile && profile !== "default") {
        setEnvValue("API_SERVER_KEY", key);
      }
      // Restart gateway so it picks up the new key immediately.
      if (isGatewayRunning(profile)) {
        stopGateway(profile, true);
        await new Promise<void>((r) => setTimeout(r, 800));
        startGateway(profile);
      }
      return { key };
    },
  );

  // Connection mode (local / remote / ssh)
  ipcMain.handle("is-remote-mode", () => isRemoteMode());
  ipcMain.handle("is-remote-only-mode", () => isRemoteOnlyMode());
  ipcMain.handle("get-connection-config", () => getPublicConnectionConfig());
  ipcMain.handle("is-ssh-tunnel-active", () => isSshTunnelActive());

  ipcMain.handle(
    "set-connection-config",
    (
      _event,
      mode: "local" | "remote" | "ssh",
      remoteUrl: string,
      apiKey?: string,
    ) => {
      const existing = getConnectionConfig();
      setConnectionConfig({
        ...existing,
        mode,
        remoteUrl,
        apiKey: resolveConnectionApiKeyUpdate(
          existing,
          mode,
          remoteUrl,
          apiKey,
        ),
      });
      notifyConnectionConfigChanged();
      return true;
    },
  );

  ipcMain.handle(
    "set-connection-chat-transports",
    (_event, remoteChatTransport: unknown, sshChatTransport: unknown) => {
      const current = getConnectionConfig();
      setConnectionConfig({
        ...current,
        remoteChatTransport: normalizeRemoteChatTransport(remoteChatTransport),
        sshChatTransport: normalizeRemoteChatTransport(sshChatTransport),
      });
      notifyConnectionConfigChanged();
      return true;
    },
  );

  ipcMain.handle(
    "set-ssh-config",
    (
      _event,
      host: string,
      port: number,
      username: string,
      keyPath: string,
      remotePort: number,
      localPort: number,
    ) => {
      const current = getConnectionConfig();
      setConnectionConfig({
        ...current,
        mode: "ssh",
        ssh: { host, port, username, keyPath, remotePort, localPort },
      });
      notifyConnectionConfigChanged();
      return true;
    },
  );

  ipcMain.handle(
    "test-remote-connection",
    (_event, url: string, apiKey?: string) => testRemoteConnection(url, apiKey),
  );

  ipcMain.handle(
    "test-ssh-connection",
    (
      _event,
      host: string,
      port: number,
      username: string,
      keyPath: string,
      remotePort: number,
    ) =>
      testSshConnection({
        host,
        port,
        username,
        keyPath,
        remotePort,
        localPort: 19642,
      }),
  );

  ipcMain.handle("start-ssh-tunnel", async () => {
    const conn = getConnectionConfig();
    if (conn.mode !== "ssh") return false;
    if (conn.ssh && !(await sshGatewayStatus(conn.ssh))) {
      await sshStartGateway(conn.ssh);
    }
    await ensureSshTunnel(conn.ssh);
    // Cache the remote API key so chat auth works through the tunnel
    if (conn.ssh) {
      const key = conn.apiKey.trim() || (await sshReadRemoteApiKey(conn.ssh));
      setSshRemoteApiKey(key);
    }
    return true;
  });

  ipcMain.handle("stop-ssh-tunnel", () => {
    stopSshTunnel();
    return true;
  });

  // Chat — lazy-start gateway on first message
  ipcMain.handle(
    "transcribe-audio",
    async (
      _event,
      audio: Uint8Array,
      mimeType: string,
      profile?: string,
    ): Promise<string> => transcribeAudio(audio, mimeType, profile),
  );

  // Локальное, полностью офлайн распознавание речи через сайдкар на Rust
  // (candle + Whisper tiny, GGUF) — не требует запущенного Hermes API
  // server и не уходит в сеть после первой загрузки модели. `wav` — уже
  // декодированный в рендерере 16 kHz mono PCM WAV (см. useVoiceInput.ts).
  ipcMain.handle(
    "transcribe-audio-local",
    async (_event, wav: Uint8Array, language?: string): Promise<string> =>
      transcribeAudioLocally(wav, language),
  );

  ipcMain.handle(
    "is-voice-sidecar-available",
    async (): Promise<boolean> => isVoiceSidecarAvailable(),
  );

  // Запись с микрофона силами сайдкара (cpal → WASAPI shared mode) вместо
  // getUserMedia: на массивах Intel Smart Sound Chromium открывает устройство
  // в raw-режиме и получает от драйвера E_INVALIDARG. Подробности —
  // в комментарии к режиму --record в voice-sidecar.ts.
  ipcMain.handle(
    "voice-record-start",
    async (_event, language?: string): Promise<void> => {
      if (resolvingVoiceFailure)
        throw new Error("Finish the pending dictation first.");
      return startLocalRecording(language);
    },
  );

  ipcMain.handle(
    "voice-record-partial",
    async (): Promise<string> => partialLocalTranscript(),
  );

  ipcMain.handle(
    "voice-record-stop",
    async (event, profile?: string): Promise<string> => {
      const target = activeSessionProfile(profile);
      const result = await stopLocalRecording(simulateVoiceFailure);
      if ("text" in result) return result.text;
      return recoverDictation(
        event.sender,
        result.wav,
        "audio/wav",
        () => transcribeAudioLocally(result.wav, "ru"),
        target,
      );
    },
  );
  ipcMain.handle(
    "voice-browser-final",
    async (
      event,
      audio: Uint8Array,
      mimeType: string,
      wav: Uint8Array | null,
      profile?: string,
    ): Promise<string> => {
      const target = activeSessionProfile(profile);
      const retry = (): Promise<string> => {
        if (!wav)
          return Promise.reject(new Error("Cannot decode recording locally."));
        return transcribeAudioLocally(wav, "ru");
      };
      if (!simulateVoiceFailure && wav) {
        try {
          return await retry();
        } catch {
          // Only the dialog can authorize using the server.
        }
      }
      return recoverDictation(event.sender, audio, mimeType, retry, target);
    },
  );

  ipcMain.handle("voice-record-cancel", async (): Promise<void> => {
    cancelLocalRecording();
  });

  // Скриншот экрана для кнопки в поле ввода: окно убирается с экрана, кадр
  // снимается, окно возвращается. getMainWindow() вызывается здесь, а не
  // берётся из замыкания: на момент регистрации обработчиков окна может ещё
  // не быть. Ошибка возвращается значением, а не исключением — через IPC
  // исключение приезжает в рендерер строкой, по которой уже не понять,
  // отказала система в захвате экрана или что-то сломалось у нас.
  // Same capture, but the user drags a rectangle over the frozen frame first.
  ipcMain.handle(
    "take-screenshot-region",
    async (): Promise<ScreenshotResponse> => {
      try {
        const shot = await captureRegion(getMainWindow());
        if (!shot) return { ok: false, reason: "cancelled", detail: "" };
        return { ok: true, ...shot };
      } catch (e) {
        console.error("[screenshot] region capture failed:", e);
        return {
          ok: false,
          reason: e instanceof ScreenshotError ? e.reason : "error",
          detail: e instanceof Error ? e.message : String(e),
        };
      }
    },
  );

  ipcMain.handle("take-screenshot", async (): Promise<ScreenshotResponse> => {
    try {
      const shot = await captureScreen(getMainWindow());
      return { ok: true, ...shot };
    } catch (e) {
      console.error("[screenshot] capture failed:", e);
      return {
        ok: false,
        reason: e instanceof ScreenshotError ? e.reason : "error",
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  });

  ipcMain.handle(
    "send-message",
    async (
      event,
      message: string,
      profile?: string,
      resumeSessionId?: string,
      history?: Array<{ role: string; content: string }>,
      attachments?: Attachment[],
      contextFolder?: string,
      runId?: string,
      modelOverride?: SessionModelOverride,
    ) => {
      // Each conversation has a stable runId minted by the renderer. Fall back
      // to a generated id for legacy callers so the run is still tracked.
      const chatRunId = runId || `run-${randomUUID()}`;
      if (!isRemoteMode() && !isGatewayRunning(profile)) {
        startGateway(profile);
      }

      await ensureSshTunnelIfNeeded();
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        const gatewayRunning = await sshGatewayStatus(conn.ssh, profile);
        const tunnelHealthy = await isSshTunnelHealthy();
        const remotePort = await sshResolveApiServerPort(conn.ssh, profile);
        if (!gatewayRunning || !tunnelHealthy) {
          await sshStartGateway(conn.ssh, profile);
        }
        await ensureSshTunnel({ ...conn.ssh, remotePort });
        // Always ensure the API key is cached — the key may not have been
        // read yet if the app-launch auto-start failed silently (#212).
        if (!getRemoteAuthHeader().Authorization) {
          const key =
            conn.apiKey.trim() || (await sshReadRemoteApiKey(conn.ssh));
          setSshRemoteApiKey(key);
        }
      }

      // Abort only a prior run under the SAME runId (a re-send in the same
      // conversation). Sibling runs — other background sessions / agents —
      // keep streaming untouched.
      const existing = activeRuns.get(chatRunId);
      if (existing) existing();

      let fullResponse = "";
      let chatSettled = false;
      const chatStartTime = Date.now();
      let resolveChat: (v: { response: string; sessionId?: string }) => void;
      let rejectChat!: (reason?: unknown) => void;
      const promise = new Promise<{ response: string; sessionId?: string }>(
        (res, rej) => {
          resolveChat = res;
          rejectChat = rej;
        },
      );

      // Streaming sends to `event.sender` will throw "Object has been
      // destroyed" if the renderer WebContents goes away mid-response
      // (window closed, reloaded, navigated away). Guard every send so a
      // dead sender doesn't crash the IPC handler, and abort the in-flight
      // chat the first time we see one — there's nobody listening anymore.
      // Every event carries the runId as its first arg so the renderer can
      // route it to the right conversation among several running at once.
      const safeSend = (channel: string, payload: unknown): boolean => {
        if (event.sender.isDestroyed()) return false;
        try {
          event.sender.send(channel, chatRunId, payload);
          return true;
        } catch {
          return false;
        }
      };
      const senderId = event.sender.id;
      let senderDestroyed = false;
      let handle: Awaited<ReturnType<typeof sendMessage>> | undefined;
      const handleSenderDestroyed = (): void => {
        senderDestroyed = true;
        abortRun();
      };
      event.sender.once("destroyed", handleSenderDestroyed);
      const cleanupSender = (): void => {
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener("destroyed", handleSenderDestroyed);
        }
      };

      function abortRun(): void {
        cleanupSender();
        handle?.abort();
        chatSettled = true;
        if (activeRuns.get(chatRunId) === abortRun)
          activeRuns.delete(chatRunId);
        resolveChat({ response: fullResponse });
      }
      const abortThisRun = (): void => abortRun();
      // A transport can reject before sendMessage returns its handle.
      void promise.catch(() => undefined);
      try {
        handle = await sendMessage(
          message,
          {
            onChunk: (chunk) => {
              fullResponse += chunk;
              if (!safeSend("chat-chunk", chunk)) {
                // Renderer is gone — stop generating and resolve with what we
                // have so the awaiting promise doesn't leak.
                abortThisRun();
              }
            },
            onReasoningChunk: (chunk) => {
              // Forward reasoning/thinking tokens on a dedicated channel so
              // the renderer can render the thinking bubble live during the
              // stream rather than waiting for a focus-change refresh (#352).
              // Same renderer-gone abort guard as the content channel.
              if (!safeSend("chat-reasoning-chunk", chunk)) {
                abortThisRun();
              }
            },
            onDone: (sessionId) => {
              chatSettled = true;
              cleanupSender();
              if (activeRuns.get(chatRunId) === abortRun)
                activeRuns.delete(chatRunId);
              try {
                persistPromptImageAttachments(sessionId, message, attachments);
              } catch (err) {
                console.warn(
                  "[sessions] Failed to persist prompt image attachments:",
                  err,
                );
              }
              safeSend("chat-done", sessionId || "");
              resolveChat({ response: fullResponse, sessionId });
              // Desktop notification when window is not focused and response took >10s
              if (
                mainWindow &&
                !mainWindow.isFocused() &&
                Date.now() - chatStartTime > 10000
              ) {
                const preview = fullResponse
                  .replace(/[#*_`~\n]+/g, " ")
                  .trim()
                  .slice(0, 80);
                new Notification({
                  title: APP_NAME,
                  body: preview || "Response ready",
                }).show();
              }
            },
            onSessionStarted: (sessionId) => {
              safeSend("chat-session-started", sessionId);
            },
            onError: (error) => {
              chatSettled = true;
              cleanupSender();
              if (activeRuns.get(chatRunId) === abortRun)
                activeRuns.delete(chatRunId);
              safeSend("chat-error", error);
              rejectChat(new Error(error));
              // Notify on error too if window not focused
              if (mainWindow && !mainWindow.isFocused()) {
                new Notification({
                  title: `${APP_NAME} — Error`,
                  body: error.slice(0, 100),
                }).show();
              }
            },
            onToolProgress: (tool) => {
              safeSend("chat-tool-progress", tool);
            },
            onToolEvent: (toolEvent) => {
              safeSend("chat-tool-event", toolEvent);
            },
            onUsage: (usage) => {
              safeSend("chat-usage", usage);
            },
            onClarify: (req) => {
              safeSend("chat-clarify-request", req);
            },
            onApproval: (req) => {
              // Office one-chat omits runId and has no approval UI.
              if (!runId) return false;
              if (
                !bindPendingApproval(req.requestId, {
                  ownerId: senderId,
                  runId: chatRunId,
                })
              ) {
                return false;
              }
              return safeSend("chat-approval-request", req);
            },
          },
          profile,
          resumeSessionId,
          history,
          attachments,
          contextFolder,
          modelOverride,
        );
      } catch (error) {
        cleanupSender();
        throw error;
      }

      if (senderDestroyed) {
        abortRun();
        rejectChat(new Error("Chat renderer closed before the run started."));
        return promise;
      }
      if (!chatSettled) activeRuns.set(chatRunId, abortRun);
      return promise;
    },
  );

  ipcMain.handle("abort-chat", (_event, runId?: string) => {
    // Abort one run when given its id; with no id (legacy callers) abort all.
    if (runId) {
      activeRuns.get(runId)?.();
      activeRuns.delete(runId);
      return;
    }
    for (const abort of activeRuns.values()) abort();
    activeRuns.clear();
  });

  // Renderer's answer to an inline clarify card. Resolves the pending gateway
  // request for this request_id, which forwards the answer to `clarify.respond`.
  ipcMain.handle(
    "clarify-respond",
    (_event, payload: { requestId: string; answer: string }) => {
      return resolvePendingClarify(
        payload?.requestId ?? "",
        payload?.answer ?? "",
      );
    },
  );

  ipcMain.handle(
    "approval-respond",
    async (
      _event,
      payload:
        | { requestId?: unknown; choice?: unknown; runId?: unknown }
        | undefined,
    ) => {
      return resolvePendingApproval(
        typeof payload?.requestId === "string" ? payload.requestId : "",
        payload?.choice,
        {
          ownerId: _event.sender.id,
          runId: typeof payload?.runId === "string" ? payload.runId : "",
        },
      );
    },
  );

  // Renderer-driven clipboard write (issue #298 — "Copy entire chat").
  // Routed through the main process so it doesn't depend on the renderer's
  // document being focused, which the navigator.clipboard API requires.
  ipcMain.handle("copy-to-clipboard", (_event, text: string) => {
    clipboard.writeText(typeof text === "string" ? text : "");
  });

  // Media — render agent-generated images and save them to disk (#299).
  ipcMain.handle("read-media-file", (_event, filePath: string) =>
    readMediaForCurrentConnection(filePath),
  );
  ipcMain.handle("save-media-file", (event, src: string, name: string) =>
    saveMediaForCurrentConnection(
      src,
      name,
      BrowserWindow.fromWebContents(event.sender),
    ),
  );
  ipcMain.handle("media-file-exists", (_event, filePath: string) =>
    mediaFileExistsForCurrentConnection(filePath),
  );

  // Native right-click menu for a rendered media element (#299): "Open"
  // hands the file to the OS default handler (or a web URL to the browser),
  // "Save as…" writes a copy elsewhere. Labels are passed in from the
  // renderer so the menu honours the active UI locale.
  ipcMain.on(
    "show-media-menu",
    (
      event,
      src: string,
      name: string,
      labels: { open: string; saveAs: string },
    ) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || !src) return;
      const isUrl = /^https?:\/\//i.test(src);
      const template: Electron.MenuItemConstructorOptions[] = [];
      template.push({
        label: labels.open,
        click: () => {
          if (isUrl) {
            openExternalUrl(src);
            return;
          }

          void openMediaForCurrentConnection(src, name, win);
        },
      });
      template.push({
        label: labels.saveAs,
        click: () => {
          void saveMediaForCurrentConnection(src, name, win);
        },
      });
      Menu.buildFromTemplate(template).popup({ window: win });
    },
  );

  // Attachment staging — for pasted blobs that have no filesystem origin.
  ipcMain.handle(
    "stage-attachment",
    (_event, sessionId: string, filename: string, base64Bytes: string) => {
      return stageAttachment(sessionId, filename, base64Bytes);
    },
  );
  ipcMain.handle("clear-staged-attachments", (_event, sessionId: string) => {
    clearStagedAttachments(sessionId);
  });
  // Remote Gateway: binary attachments are uploaded to the agent's server.
  ipcMain.handle(
    "upload-remote-attachment",
    (_event, filename: string, base64Bytes: string, mime?: string) =>
      uploadRemoteAttachment(filename, base64Bytes, mime),
  );

  // Model discovery — fetch the provider's /v1/models for autocomplete.
  ipcMain.handle(
    "discover-provider-models",
    (
      _event,
      provider: string,
      baseUrl: string | undefined,
      apiKey: string | undefined,
      profile?: string,
    ) => {
      return discoverProviderModels(provider, baseUrl, apiKey, profile);
    },
  );

  // Authoritative context-window size for the active model (issue #597).
  // Resolves the real `context_length` from the provider's /models catalogue;
  // returns null when unavailable so the renderer falls back to its heuristic.
  ipcMain.handle(
    "get-model-context-window",
    (
      _event,
      provider: string,
      model: string,
      baseUrl: string | undefined,
      profile?: string,
    ) => {
      return getModelContextWindow(
        provider,
        model,
        baseUrl,
        undefined,
        profile,
      );
    },
  );

  // Gateway
  ipcMain.handle("start-gateway", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      await sshStartGateway(conn.ssh);
      return { success: true, running: true };
    }
    if (conn.mode === "remote") {
      // The remote server runs its own gateway; nothing to start locally.
      // Without this guard we'd fall through to `startGateway()` and
      // spawn a non-existent local hermes-agent (issue #266).
      return {
        success: false,
        running: false,
        error:
          "Remote mode points at an already-running Hermes server. Start or restart the gateway on that remote host.",
      };
    }
    return startGatewayDetailed();
  });
  ipcMain.handle("stop-gateway", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      await sshStopGateway(conn.ssh);
      return true;
    }
    if (conn.mode === "remote") {
      // No local gateway to stop in pure remote mode.
      return true;
    }
    // No profile argument → stops the active profile's gateway, leaving any
    // other profiles' gateways running.
    stopGateway(undefined, true);
    return true;
  });
  ipcMain.handle("restart-gateway", async (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      await sshStopGateway(conn.ssh);
      await sshStartGateway(conn.ssh);
      return sshGatewayStatus(conn.ssh);
    }
    if (conn.mode === "remote") {
      return false;
    }
    return restartGateway(profile);
  });
  ipcMain.handle("gateway-status", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshGatewayStatus(conn.ssh);
    return isGatewayRunning();
  });

  // Dashboard/WebSocket transport probe. This is intentionally separate from
  // the current chat path while we validate the ordered event stream.
  ipcMain.handle("dashboard-status", (_event, profile?: string) =>
    getDashboardStatus(profile),
  );
  ipcMain.handle("start-dashboard", (_event, profile?: string) =>
    startDashboard(profile),
  );
  ipcMain.handle("stop-dashboard", (_event, profile?: string) =>
    stopDashboard(profile),
  );
  ipcMain.handle(
    "groups-rpc",
    (
      _event,
      profile: string | undefined,
      method: string,
      params?: Record<string, unknown>,
    ) => groupsRpc(profile, method, params),
  );

  // Platform toggles (config.yaml platforms section)
  ipcMain.handle("get-platform-enabled", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetPlatformEnabled(conn.ssh, profile);
    return getPlatformEnabled(profile);
  });
  ipcMain.handle(
    "set-platform-enabled",
    async (_event, platform: string, enabled: boolean, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        await sshSetPlatformEnabled(conn.ssh, platform, enabled, profile);
        return true;
      }
      setPlatformEnabled(platform, enabled, profile);
      // Restart gateway so it picks up the new platform config
      if (isGatewayRunning(profile)) {
        restartGateway(profile);
      }
      return true;
    },
  );

  ipcMain.handle(
    "get-messaging-platforms",
    async (_event, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") {
        return fetchRemoteMessagingPlatforms();
      }
      if (conn.mode === "ssh" && conn.ssh) {
        const [envData, enabled, running, platformToolsets] = await Promise.all(
          [
            sshReadEnv(conn.ssh, profile),
            sshGetPlatformEnabled(conn.ssh, profile),
            sshGatewayStatus(conn.ssh),
            sshGetPlatformToolsets(conn.ssh, profile),
          ],
        );
        return buildDesktopMessagingPlatforms(
          envData,
          enabled,
          running,
          platformToolsets,
        );
      }
      const running = isGatewayRunning(profile);
      return buildDesktopMessagingPlatforms(
        readEnv(profile),
        getPlatformEnabled(profile),
        running,
        getPlatformToolsets(profile),
        readLocalGatewayPlatformStates(profile, running),
      );
    },
  );

  ipcMain.handle(
    "update-messaging-platform",
    async (_event, platform: string, update, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") {
        return updateRemoteMessagingPlatform(platform, update);
      }
      if (conn.mode === "ssh" && conn.ssh) {
        await applyMessagingPlatformUpdate(
          platform,
          update,
          (key, value) => sshSetEnvValue(conn.ssh!, key, value, profile),
          (key, enabled) =>
            sshSetPlatformEnabled(conn.ssh!, key, enabled, profile),
          (platformKey, toolsetKey, enabled) =>
            sshSetMessagingPlatformToolsetEnabled(
              conn.ssh!,
              platformKey,
              toolsetKey,
              enabled,
              profile,
            ),
        );
        return { ok: true, platform };
      }
      await applyMessagingPlatformUpdate(
        platform,
        update,
        (key, value) => setEnvValue(key, value, profile),
        (key, enabled) => setPlatformEnabled(key, enabled, profile),
        (platformKey, toolsetKey, enabled) =>
          setMessagingPlatformToolsetEnabled(
            platformKey,
            toolsetKey,
            enabled,
            profile,
          ),
      );
      if (isGatewayRunning(profile)) {
        restartGateway(profile);
      }
      return { ok: true, platform };
    },
  );

  ipcMain.handle(
    "test-messaging-platform",
    async (_event, platform: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") {
        return testRemoteMessagingPlatform(platform);
      }
      if (conn.mode === "ssh" && conn.ssh) {
        const [envData, enabled, running, platformToolsets] = await Promise.all(
          [
            sshReadEnv(conn.ssh, profile),
            sshGetPlatformEnabled(conn.ssh, profile),
            sshGatewayStatus(conn.ssh),
            sshGetPlatformToolsets(conn.ssh, profile),
          ],
        );
        return testDesktopMessagingPlatform(
          platform,
          buildDesktopMessagingPlatforms(
            envData,
            enabled,
            running,
            platformToolsets,
          ),
        );
      }
      const running = isGatewayRunning(profile);
      return testDesktopMessagingPlatform(
        platform,
        buildDesktopMessagingPlatforms(
          readEnv(profile),
          getPlatformEnabled(profile),
          running,
          getPlatformToolsets(profile),
          readLocalGatewayPlatformStates(profile, running),
        ),
      );
    },
  );

  // Sessions
  ipcMain.handle(
    "list-sessions",
    (
      _event,
      limit?: number,
      offset?: number,
      _connectionId?: string,
      profile?: string,
    ) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote")
        return remoteListSessions(
          scopedRemoteSessionConfig(conn, scopedProfile),
          limit,
          offset,
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteListSessions(config, limit, offset),
          () => sshListSessions(conn.ssh!, limit, offset, scopedProfile),
          scopedProfile,
        );
      return listSessions(limit, offset, scopedProfile);
    },
  );

  ipcMain.handle(
    "get-session-messages",
    (_event, sessionId: string, _connectionId?: string, profile?: string) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote")
        return remoteGetSessionMessages(
          scopedRemoteSessionConfig(conn, scopedProfile),
          sessionId,
        ).then((items) =>
          applySessionLocalOverlays(sessionId, items, undefined, scopedProfile),
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) =>
            remoteGetSessionMessages(config, sessionId).then((items) =>
              applySessionLocalOverlays(
                sessionId,
                items,
                undefined,
                scopedProfile,
              ),
            ),
          () =>
            sshGetSessionMessages(conn.ssh!, sessionId, scopedProfile).then(
              (items) =>
                applySessionLocalOverlays(
                  sessionId,
                  items,
                  undefined,
                  scopedProfile,
                ),
            ),
          scopedProfile,
        );
      return getSessionMessages(sessionId, scopedProfile);
    },
  );

  // Images that went out with a prompt. The legacy chat path persists these
  // itself when a turn finishes; the dashboard transport talks to the gateway
  // straight from the renderer, so it calls this instead — without it, remote
  // mode stores nothing and every picture disappears on restart.
  ipcMain.handle(
    "persist-prompt-attachments",
    (
      _event,
      sessionId: string,
      promptText: string,
      attachments?: Attachment[],
    ) => {
      try {
        persistPromptImageAttachments(sessionId, promptText, attachments);
      } catch (err) {
        console.warn("[sessions] Failed to persist prompt attachments:", err);
      }
      return true;
    },
  );

  ipcMain.handle(
    "record-session-continuation",
    (_event, sessionId: string, items: DesktopSessionContinuationItem[]) => {
      persistSessionContinuation(sessionId, items);
      return true;
    },
  );

  ipcMain.handle(
    "record-session-local-error",
    (_event, sessionId: string, error: DesktopSessionLocalError) => {
      persistSessionLocalError(sessionId, error?.error, error?.userContent);
      return true;
    },
  );

  // Per-session linked working folder (issue #27): a desktop-only binding
  // persisted in the local state.db so a re-opened session restores its folder.
  ipcMain.handle("get-session-context-folder", (_event, sessionId: string) => {
    return getSessionContextFolder(sessionId);
  });

  ipcMain.handle(
    "set-session-context-folder",
    (_event, sessionId: string, folder: string | null) => {
      setSessionContextFolder(sessionId, folder);
      return true;
    },
  );

  ipcMain.handle(
    "list-recent-session-context-folders",
    (_event, limit?: number) => {
      const lim = typeof limit === "number" && limit > 0 ? limit : 20;
      const folders = getRecentSessionContextFolders(lim);
      if (folders.length < lim) {
        const cached = listCachedSessions(100);
        const seen = new Set(folders);
        for (const s of cached) {
          if (s.contextFolder && !seen.has(s.contextFolder)) {
            seen.add(s.contextFolder);
            folders.push(s.contextFolder);
            if (folders.length >= lim) break;
          }
        }
      }
      return folders;
    },
  );

  // Per-session model/provider selected from the in-chat picker. This is a
  // desktop-only routing binding and intentionally stores no API keys.
  ipcMain.handle("get-session-model-override", (_event, sessionId: string) => {
    return getSessionModelOverride(sessionId);
  });

  ipcMain.handle(
    "set-session-model-override",
    (_event, sessionId: string, override: SessionModelOverride | null) => {
      setSessionModelOverride(sessionId, override);
      return true;
    },
  );

  ipcMain.handle(
    "delete-session",
    (_event, sessionId: string, _connectionId?: string, profile?: string) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote")
        return remoteDeleteSession(
          scopedRemoteSessionConfig(conn, scopedProfile),
          sessionId,
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteDeleteSession(config, sessionId),
          undefined,
          scopedProfile,
        );
      return deleteSession(sessionId, scopedProfile);
    },
  );

  ipcMain.handle(
    "delete-sessions",
    (
      _event,
      sessionIds: string[],
      _connectionId?: string,
      profile?: string,
    ) => {
      const ids = Array.isArray(sessionIds) ? sessionIds : [];
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote")
        return remoteDeleteSessions(
          scopedRemoteSessionConfig(conn, scopedProfile),
          ids,
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteDeleteSessions(config, ids),
          undefined,
          scopedProfile,
        );
      return deleteSessions(ids, scopedProfile);
    },
  );

  // Profiles
  ipcMain.handle("list-profiles", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshListProfiles(conn.ssh);
    return listProfiles();
  });
  ipcMain.handle(
    "create-profile",
    (_event, name: string, cloneFrom: string | null) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshCreateProfile(conn.ssh, name, cloneFrom);
      return createProfile(name, cloneFrom);
    },
  );
  ipcMain.handle("delete-profile", (_event, name: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshDeleteProfile(conn.ssh, name);
    return deleteProfile(name);
  });
  ipcMain.handle("set-active-profile", (_event, name: string) => {
    if (getConnectionConfig().mode !== "ssh") {
      setActiveProfile(name);
      // The desktop now follows this profile: chat/health resolve their URL
      // from the active profile's own port. Drop the cached health flag so the
      // next check probes the new gateway rather than the previous profile's.
      notifyProfileSwitched();
      // Bring the activated profile's own gateway up if it isn't already —
      // without stopping any other profile's gateway (their bots stay online).
      if (!isRemoteMode() && !isGatewayRunning(name)) {
        startGateway(name);
      }
    }
    return true;
  });

  // Profile appearance (desktop-only avatar + accent colour). Local-only —
  // these write to the local ~/.hermes profile dirs, not the SSH remote.
  ipcMain.handle("set-profile-color", (_event, name: string, color: string) =>
    setProfileColor(name, color),
  );
  ipcMain.handle(
    "set-profile-avatar",
    (_event, name: string, dataUrl: string) => setProfileAvatar(name, dataUrl),
  );
  ipcMain.handle("remove-profile-avatar", (_event, name: string) =>
    removeProfileAvatar(name),
  );

  // Profile wallets are desktop-local and profile-scoped. The renderer only
  // receives public wallet metadata, plus a one-time recovery phrase immediately
  // after create/import.
  ipcMain.handle("list-wallets", (_event, profile?: string) =>
    listWallets(profile),
  );
  ipcMain.handle("create-wallet", (_event, profile?: string, name?: string) =>
    createWallet(profile, name),
  );
  ipcMain.handle("import-wallet", (_event, input: ImportWalletInput) =>
    importWallet(input),
  );
  ipcMain.handle(
    "rename-wallet",
    (_event, profile: string | undefined, id: string, name: string) =>
      renameWallet(profile, id, name),
  );
  ipcMain.handle(
    "delete-wallet",
    (_event, profile: string | undefined, id: string) =>
      deleteWallet(profile, id),
  );
  ipcMain.handle("get-token-balances", (_event, address: string) =>
    getTokenBalances(address),
  );

  // Memory
  ipcMain.handle("read-memory", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshReadMemory(conn.ssh, profile);
    return readMemory(profile);
  });
  ipcMain.handle(
    "add-memory-entry",
    (_event, content: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshAddMemoryEntry(conn.ssh, content, profile);
      return addMemoryEntry(content, profile);
    },
  );
  ipcMain.handle(
    "update-memory-entry",
    (_event, index: number, content: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshUpdateMemoryEntry(conn.ssh, index, content, profile);
      return updateMemoryEntry(index, content, profile);
    },
  );
  ipcMain.handle(
    "remove-memory-entry",
    (_event, index: number, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshRemoveMemoryEntry(conn.ssh, index, profile);
      return removeMemoryEntry(index, profile);
    },
  );
  ipcMain.handle(
    "write-user-profile",
    (_event, content: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshWriteUserProfile(conn.ssh, content, profile);
      return writeUserProfile(content, profile);
    },
  );

  // Soul
  ipcMain.handle("read-soul", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshReadSoul(conn.ssh, profile);
    return readSoul(profile);
  });
  ipcMain.handle("write-soul", (_event, content: string, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshWriteSoul(conn.ssh, content, profile);
    return writeSoul(content, profile);
  });
  ipcMain.handle("reset-soul", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshResetSoul(conn.ssh, profile);
    return resetSoul(profile);
  });

  // Tools
  ipcMain.handle("get-toolsets", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetToolsets(conn.ssh, profile);
    return getToolsets(profile);
  });
  ipcMain.handle(
    "set-toolset-enabled",
    (_event, key: string, enabled: boolean, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshSetToolsetEnabled(conn.ssh, key, enabled, profile);
      return setToolsetEnabled(key, enabled, profile);
    },
  );

  // Skills
  ipcMain.handle("list-installed-skills", async (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshListInstalledSkills(conn.ssh, profile);
    // Гибрид remote: список активных скиллов рантайма через REST дашборда
    // ({remoteUrl}/api/skills, шим проксирует на :9119). Read-only — установка/
    // удаление в remote управляется централизованно (governance), не из клиента.
    if (conn.mode === "remote" && conn.remoteUrl) {
      try {
        const base = conn.remoteUrl.replace(/\/+$/, "");
        const resp = await fetch(base + "/api/skills", {
          headers: conn.apiKey
            ? { Authorization: "Bearer " + conn.apiKey }
            : {},
        });
        if (resp.ok) {
          const arr = (await resp.json()) as Array<{
            name: string;
            description?: string;
            category?: string;
          }>;
          return arr.map((s) => ({
            name: s.name,
            category: s.category || "",
            description: s.description || "",
            path: "",
          }));
        }
      } catch {
        // fall through to empty
      }
      return [];
    }
    return listInstalledSkills(profile);
  });
  ipcMain.handle("list-bundled-skills", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshListBundledSkills(conn.ssh);
    return listBundledSkills();
  });
  ipcMain.handle("get-skill-content", (_event, skillPath: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetSkillContent(conn.ssh, skillPath);
    return getSkillContent(skillPath);
  });
  ipcMain.handle(
    "install-skill",
    (_event, identifier: string, _profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshInstallSkill(conn.ssh, identifier);
      return installSkill(identifier, _profile);
    },
  );
  ipcMain.handle(
    "uninstall-skill",
    (_event, name: string, _profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshUninstallSkill(conn.ssh, name);
      return uninstallSkill(name, _profile);
    },
  );

  // Session cache (fast local cache with generated titles)
  ipcMain.handle(
    "list-cached-sessions",
    (
      _event,
      limit?: number,
      offset?: number,
      _connectionId?: string,
      profile?: string,
    ) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote")
        return remoteListCachedSessions(
          scopedRemoteSessionConfig(conn, scopedProfile),
          limit,
          offset,
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteListCachedSessions(config, limit, offset),
          () => sshListCachedSessions(conn.ssh!, limit, offset, scopedProfile),
          scopedProfile,
        );
      return listCachedSessions(limit, offset, scopedProfile);
    },
  );
  ipcMain.handle(
    "sync-session-cache",
    (_event, _connectionId?: string, profile?: string) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote")
        return remoteListCachedSessions(
          scopedRemoteSessionConfig(conn, scopedProfile),
          50,
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteListCachedSessions(config, 50),
          () => sshListCachedSessions(conn.ssh!, 50, 0, scopedProfile),
          scopedProfile,
        );
      try {
        return syncSessionCache(scopedProfile);
      } catch (error) {
        console.error("sync-session-cache failed; using local cache", error);
        return listCachedSessions(50, 0, scopedProfile);
      }
    },
  );
  ipcMain.handle(
    "update-session-title",
    (
      _event,
      sessionId: string,
      title: string,
      _connectionId?: string,
      profile?: string,
      auto?: boolean,
    ) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      // Автозаголовок даётся диалогу один раз за всю его жизнь. Признак лежит
      // в десктопной базе, а не в памяти: раньше он обнулялся при перезапуске,
      // и приложение переписывало первым сообщением имя, заданное вручную.
      if (auto) {
        if (wasAutoTitled(sessionId)) return;
        markAutoTitled(sessionId);
      }
      const source = auto ? "auto" : "user";
      if (conn.mode === "remote")
        return remoteUpdateSessionTitle(
          scopedRemoteSessionConfig(conn, scopedProfile),
          sessionId,
          title,
          source,
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) =>
            remoteUpdateSessionTitle(config, sessionId, title, source),
          undefined,
          scopedProfile,
        );
      return updateSessionTitle(sessionId, title, scopedProfile, auto);
    },
  );

  // Session search
  ipcMain.handle(
    "search-sessions",
    (
      _event,
      query: string,
      limit?: number,
      _connectionId?: string,
      profile?: string,
    ) => {
      const conn = getConnectionConfig();
      const scopedProfile = activeSessionProfile(profile);
      if (conn.mode === "remote")
        return remoteSearchSessions(
          scopedRemoteSessionConfig(conn, scopedProfile),
          query,
          limit,
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteSearchSessions(config, query, limit),
          () => sshSearchSessions(conn.ssh!, query, limit, scopedProfile),
          scopedProfile,
        );
      return searchSessions(query, limit, scopedProfile);
    },
  );

  // Credential Pool — profile-aware. When `profile` is omitted, the
  // credential pool helpers default to the currently active profile's
  // auth.json (see config.ts:authFilePath), so the renderer can pass an
  // explicit profile or rely on the active-profile fallback.
  ipcMain.handle("get-credential-pool", (_event, profile?: string) =>
    getCredentialPool(profile),
  );
  ipcMain.handle(
    "set-credential-pool",
    (
      _event,
      provider: string,
      entries: Array<Record<string, unknown>>,
      profile?: string,
    ) => {
      setCredentialPool(provider, entries, profile);
      return true;
    },
  );

  // Append a user-typed key as a properly-shaped credential pool
  // entry. Constructs the full upstream schema (id, label, auth_type,
  // priority, source, access_token, base_url, request_count) so the
  // engine's resolver can read it — issue #367 Bug 3.
  ipcMain.handle(
    "add-credential-pool-entry",
    (
      _event,
      provider: string,
      apiKey: string,
      label: string,
      profile?: string,
    ) => {
      return addCredentialPoolEntry(provider, apiKey, label, profile);
    },
  );

  // Models
  ipcMain.handle("list-models", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") {
      if (conn.remoteChatTransport === "legacy") {
        throw new Error(
          "Remote model library reads require dashboard transport.",
        );
      }
      return remoteListModels(conn);
    }
    if (conn.mode === "ssh" && conn.ssh) {
      if (conn.sshChatTransport === "legacy") {
        return sshListModels(conn.ssh);
      }
      return withSshDashboardModelLibrary(
        conn,
        (config) => remoteListModels(config),
        () => sshListModels(conn.ssh!),
      );
    }
    return listModels();
  });
  ipcMain.handle(
    "add-model",
    async (
      _event,
      name: string,
      provider: string,
      model: string,
      baseUrl: string,
      contextLength?: number,
    ) => {
      const conn = getConnectionConfig();
      let addedModel: Awaited<ReturnType<typeof addModel>>;
      if (conn.mode === "remote") {
        if (conn.remoteChatTransport === "legacy") {
          throw new Error(
            "Remote model library writes require dashboard transport.",
          );
        }
        // Remote/SSH library writes don't carry the context-length override
        // yet (local-mode feature for now); the local branch persists it.
        addedModel = await remoteAddModel(conn, name, provider, model, baseUrl);
      } else if (conn.mode === "ssh" && conn.ssh) {
        addedModel = await withSshDashboardModelLibrary(
          conn,
          (config) => remoteAddModel(config, name, provider, model, baseUrl),
          () => sshAddModel(conn.ssh!, name, provider, model, baseUrl),
        );
      } else {
        addedModel = addModel(name, provider, model, baseUrl, contextLength);
      }
      notifyModelLibraryChanged();
      return addedModel;
    },
  );
  ipcMain.handle("remove-model", async (_event, id: string) => {
    const conn = getConnectionConfig();
    let removed: boolean;
    if (conn.mode === "remote") {
      if (conn.remoteChatTransport === "legacy") {
        throw new Error(
          "Remote model library writes require dashboard transport.",
        );
      }
      removed = await remoteRemoveModel(conn, id);
    } else if (conn.mode === "ssh" && conn.ssh) {
      removed = await withSshDashboardModelLibrary(
        conn,
        (config) => remoteRemoveModel(config, id),
        () => sshRemoveModel(conn.ssh!, id),
      );
    } else {
      removed = removeModel(id);
    }
    if (removed) notifyModelLibraryChanged();
    return removed;
  });
  ipcMain.handle(
    "update-model",
    async (
      _event,
      id: string,
      fields: Record<string, string>,
      // Context-length override travels as a separate arg (it's numeric, so it
      // can't ride inside the string-only `fields`). Local-mode only for now.
      contextLength?: number | null,
    ) => {
      const conn = getConnectionConfig();
      let updated: boolean;
      if (conn.mode === "remote") {
        if (conn.remoteChatTransport === "legacy") {
          throw new Error(
            "Remote model library writes require dashboard transport.",
          );
        }
        updated = await remoteUpdateModel(conn, id, fields);
      } else if (conn.mode === "ssh" && conn.ssh) {
        updated = await withSshDashboardModelLibrary(
          conn,
          (config) => remoteUpdateModel(config, id, fields),
          () => sshUpdateModel(conn.ssh!, id, fields),
        );
      } else {
        updated = updateModel(
          id,
          contextLength === undefined ? fields : { ...fields, contextLength },
        );
      }
      if (updated) notifyModelLibraryChanged();
      return updated;
    },
  );

  // Claw3D
  ipcMain.handle("claw3d-status", () => getClaw3dStatus());

  ipcMain.handle("claw3d-setup", async (event) => {
    try {
      await setupClaw3d((progress: Claw3dSetupProgress) => {
        event.sender.send("claw3d-setup-progress", progress);
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle("claw3d-get-port", () => getClaw3dPort());
  ipcMain.handle("claw3d-set-port", (_event, port: number) => {
    setClaw3dPort(port);
    return true;
  });
  ipcMain.handle("claw3d-get-ws-url", () => getClaw3dWsUrl());
  ipcMain.handle("claw3d-set-ws-url", (_event, url: string) => {
    setClaw3dWsUrl(url);
    return true;
  });

  ipcMain.handle("claw3d-start-all", (_event, profile?: string) =>
    startOfficeStack(profile, {
      getConnectionConfig,
      isGatewayRunning,
      startGateway,
      sshGatewayStatus,
      sshStartGateway,
      startSshTunnel,
      stopSshTunnel,
      sshReadRemoteApiKey,
      setSshRemoteApiKey,
      startClaw3dAll,
      stopClaw3dAll: stopClaw3d,
      waitForClaw3dReady,
    }),
  );
  ipcMain.handle("claw3d-stop-all", () => {
    stopClaw3d();
    return true;
  });
  ipcMain.handle("claw3d-get-logs", () => getClaw3dLogs());

  ipcMain.handle("claw3d-start-dev", () => startDevServer());
  ipcMain.handle("claw3d-stop-dev", () => {
    stopDevServer();
    return true;
  });
  ipcMain.handle("claw3d-start-adapter", () => startAdapter());
  ipcMain.handle("claw3d-stop-adapter", () => {
    stopAdapter();
    return true;
  });

  // Cron Jobs
  ipcMain.handle(
    "list-cron-jobs",
    (_event, includeDisabled?: boolean, profile?: string) =>
      listCronJobs(includeDisabled, profile),
  );
  ipcMain.handle(
    "create-cron-job",
    (
      _event,
      schedule: string,
      prompt?: string,
      name?: string,
      deliver?: string,
      profile?: string,
    ) => createCronJob(schedule, prompt, name, deliver, profile),
  );
  ipcMain.handle("remove-cron-job", (_event, jobId: string, profile?: string) =>
    removeCronJob(jobId, profile),
  );
  ipcMain.handle("pause-cron-job", (_event, jobId: string, profile?: string) =>
    pauseCronJob(jobId, profile),
  );
  ipcMain.handle("resume-cron-job", (_event, jobId: string, profile?: string) =>
    resumeCronJob(jobId, profile),
  );
  ipcMain.handle(
    "trigger-cron-job",
    (_event, jobId: string, profile?: string) => triggerCronJob(jobId, profile),
  );

  // Kanban
  ipcMain.handle(
    "kanban-list-boards",
    (_event, includeArchived?: boolean, profile?: string) =>
      kanbanListBoards(includeArchived, profile),
  );
  ipcMain.handle("kanban-current-board", (_event, profile?: string) =>
    kanbanCurrentBoard(profile),
  );
  ipcMain.handle(
    "kanban-switch-board",
    (_event, slug: string, profile?: string) =>
      kanbanSwitchBoard(slug, profile),
  );
  ipcMain.handle(
    "kanban-create-board",
    (
      _event,
      slug: string,
      name?: string,
      switchAfter?: boolean,
      profile?: string,
    ) => kanbanCreateBoard(slug, name, switchAfter, profile),
  );
  ipcMain.handle(
    "kanban-remove-board",
    (_event, slug: string, hardDelete?: boolean, profile?: string) =>
      kanbanRemoveBoard(slug, hardDelete, profile),
  );
  ipcMain.handle(
    "kanban-list-tasks",
    (
      _event,
      filters?: {
        status?: string;
        assignee?: string;
        tenant?: string;
        includeArchived?: boolean;
        profile?: string;
      },
    ) => kanbanListTasks(filters || {}),
  );
  ipcMain.handle(
    "kanban-get-task",
    (_event, taskId: string, profile?: string) =>
      kanbanGetTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-create-task",
    (_event, input: CreateTaskInput, profile?: string) =>
      kanbanCreateTask(input, profile),
  );
  // Корни, внутри которых агент вообще способен увидеть файлы: tool-connector
  // запускается ровно с этими тремя и других не знает. Держим их здесь, а не
  // в рендерере, чтобы список брался из тех же системных путей, что и у
  // companion, и не разъезжался с ним при локализованных именах папок
  // («Документы», «Рабочий стол»).
  // Личный банк памяти — только чтение. Запись и удаление запрещены на
  // сервере (флагом и маршрутом соответственно), см. memory-bank.ts.
  ipcMain.handle(
    "memory-bank-list",
    (_event, limit?: number, offset?: number) =>
      listMemoryFacts(
        typeof limit === "number" ? limit : undefined,
        typeof offset === "number" ? offset : undefined,
      ),
  );
  // Заметки. Лежат файлом в userData, а не в базе: в гибриде базы нет
  // вовсе, см. notes-store.ts.
  // Автозапуск вместе с системой, сразу в трей. Состояние читаем у системы,
  // а не из своих настроек: человек мог выключить его в диспетчере задач.
  ipcMain.handle("autostart-get", () => ({
    enabled: isAutostartEnabled(),
    supported: isAutostartSupported(),
  }));
  ipcMain.handle("autostart-set", (_event, enabled: boolean) =>
    setAutostart(Boolean(enabled)),
  );
  // Корпоративное расширение «РАЗУМ ИИ-помощник» в Chrome/Яндекс.Браузере:
  // проверка по файлам профиля и открытие страницы в магазине (установить
  // приложение само не может — только пользователь кликом).
  const extPrefsFile = (): string =>
    join(app.getPath("userData"), "browser-extension.json");
  ipcMain.handle("browser-extension-status", () => {
    const prefs = readReminderPrefs(extPrefsFile());
    const browsers = detectBrowserExtension();
    return {
      remind: prefs.remind,
      browsers,
      toRemind: browsersToRemind(browsers, prefs, Date.now()),
    };
  });
  ipcMain.handle(
    "browser-extension-open-store",
    async (_event, browser: BrowserId) => {
      if (browser === "chrome" || browser === "yandex") {
        if (openExtensionStore(browser)) return true;
      }
      // Браузер не нашли — откроем в браузере по умолчанию.
      await shell.openExternal(EXTENSION_STORE_URL);
      return false;
    },
  );
  ipcMain.handle("browser-extension-snooze", () => {
    const file = extPrefsFile();
    writeReminderPrefs(file, snoozedPrefs(readReminderPrefs(file), Date.now()));
  });
  ipcMain.handle("browser-extension-set-remind", (_event, remind: boolean) => {
    const file = extPrefsFile();
    writeReminderPrefs(file, {
      remind: Boolean(remind),
      snoozeUntil: 0,
    });
    return Boolean(remind);
  });
  ipcMain.handle("notes-list", () => listNotes());
  ipcMain.handle("notes-save", (_event, input: NoteInput) => saveNote(input));
  ipcMain.handle("notes-delete", (_event, id: string) => deleteNote(id));
  ipcMain.handle("notes-attach", async (event, noteId: string) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      // Несколько файлов за раз: человек, прикладывающий снимки к заметке,
      // почти никогда не прикладывает ровно один.
      properties: ["openFile", "multiSelections"],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    return attachFiles(noteId, result.filePaths);
  });
  ipcMain.handle(
    "notes-attach-data",
    (_event, noteId: string, name: string, bytes: Uint8Array) =>
      attachBytes(noteId, name, bytes),
  );
  ipcMain.handle(
    "notes-attachment-remove",
    (_event, noteId: string, attachmentId: string) =>
      removeAttachment(noteId, attachmentId),
  );
  ipcMain.handle(
    "notes-attachment-bytes",
    (_event, noteId: string, attachmentId: string) =>
      attachmentBytes(noteId, attachmentId),
  );
  ipcMain.handle(
    "notes-attachment-data",
    (_event, noteId: string, attachmentId: string) =>
      attachmentDataUrl(noteId, attachmentId),
  );
  // Открываем вложение тем, чем его открыла бы система. Своего просмотрщика
  // здесь нет намеренно: писать его ради pdf и docx означало бы сделать хуже
  // того, что у человека уже установлено.
  ipcMain.handle(
    "notes-attachment-open",
    async (_event, noteId: string, attachmentId: string) => {
      const path = attachmentPath(noteId, attachmentId);
      if (!path) return false;
      const problem = await shell.openPath(path);
      return problem === "";
    },
  );

  ipcMain.handle("local-tool-roots", (): string[] => {
    const roots: string[] = [];
    for (const name of ["documents", "downloads", "desktop"] as const) {
      try {
        const p = app.getPath(name);
        if (p) roots.push(p);
      } catch {
        /* на некоторых системах часть путей не определена — не беда */
      }
    }
    return roots;
  });

  ipcMain.handle("select-folder", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ["openDirectory"] })
      : await dialog.showOpenDialog({ properties: ["openDirectory"] });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // Read directory contents for worktree panel
  ipcMain.handle(
    "read-directory",
    async (
      _event,
      dirPath: string,
    ): Promise<{ name: string; isDirectory: boolean }[] | null> => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        return sshReadDirectory(conn.ssh, dirPath);
      }
      if (conn.mode === "remote") {
        return null;
      }
      try {
        const entries = await readdir(dirPath, { withFileTypes: true });
        return entries
          .map((entry) => ({
            name: entry.name,
            isDirectory: entry.isDirectory(),
          }))
          .sort(
            (a, b) =>
              Number(b.isDirectory) - Number(a.isDirectory) ||
              a.name.localeCompare(b.name),
          );
      } catch {
        return null;
      }
    },
  );

  // Read file contents for file viewer
  ipcMain.handle(
    "read-file",
    async (
      _event,
      filePath: string,
      maxBytes?: number,
    ): Promise<{ content: string; truncated: boolean } | null> => {
      try {
        const limit = maxBytes ?? 102400; // Default 100KB
        const buffer = await readFile(filePath);
        const truncated = buffer.byteLength > limit;
        const content = truncated
          ? buffer.subarray(0, limit).toString("utf-8")
          : buffer.toString("utf-8");
        return { content, truncated };
      } catch {
        return null;
      }
    },
  );

  // Open file in default application
  ipcMain.handle("open-file-in-editor", async (_event, filePath: string) => {
    try {
      await shell.openPath(filePath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle("open-terminal", async (_event, dirPath: string) => {
    if (isRemoteOnlyMode()) return false;
    if (typeof dirPath !== "string" || dirPath.trim().length === 0)
      return false;
    try {
      const info = await stat(dirPath);
      if (!info.isDirectory()) return false;
      return await openTerminalInDirectory(dirPath);
    } catch {
      return false;
    }
  });

  // Read image file as data URL for preview
  ipcMain.handle(
    "read-image-file",
    async (_event, filePath: string): Promise<string | null> => {
      try {
        const buffer = await readFile(filePath);
        const ext = extname(filePath).toLowerCase().slice(1);
        const mimeType =
          ext === "png"
            ? "image/png"
            : ext === "jpg" || ext === "jpeg"
              ? "image/jpeg"
              : ext === "gif"
                ? "image/gif"
                : ext === "webp"
                  ? "image/webp"
                  : ext === "svg"
                    ? "image/svg+xml"
                    : ext === "bmp"
                      ? "image/bmp"
                      : ext === "ico"
                        ? "image/x-icon"
                        : "application/octet-stream";
        const base64 = buffer.toString("base64");
        return `data:${mimeType};base64,${base64}`;
      } catch {
        return null;
      }
    },
  );
  ipcMain.handle(
    "kanban-assign-task",
    (_event, taskId: string, assignee: string | null, profile?: string) =>
      kanbanAssignTask(taskId, assignee, profile),
  );
  ipcMain.handle(
    "kanban-complete-task",
    (_event, taskId: string, result?: string, profile?: string) =>
      kanbanCompleteTask(taskId, result, profile),
  );
  ipcMain.handle(
    "kanban-block-task",
    (_event, taskId: string, reason?: string, profile?: string) =>
      kanbanBlockTask(taskId, reason, profile),
  );
  ipcMain.handle(
    "kanban-unblock-task",
    (_event, taskId: string, profile?: string) =>
      kanbanUnblockTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-archive-task",
    (_event, taskId: string, profile?: string) =>
      kanbanArchiveTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-promote-task",
    (_event, taskId: string, profile?: string) =>
      kanbanPromoteTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-schedule-task",
    (_event, taskId: string, reason?: string, profile?: string) =>
      kanbanScheduleTask(taskId, reason, profile),
  );
  ipcMain.handle(
    "kanban-specify-task",
    (_event, taskId: string, profile?: string) =>
      kanbanSpecifyTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-reclaim-task",
    (_event, taskId: string, reason?: string, profile?: string) =>
      kanbanReclaimTask(taskId, reason, profile),
  );
  ipcMain.handle(
    "kanban-comment-task",
    (_event, taskId: string, body: string, profile?: string) =>
      kanbanCommentTask(taskId, body, profile),
  );
  ipcMain.handle("list-staff-agents", () => listStaffAgents());
  ipcMain.handle(
    "agent-kanban-request",
    (_event, runtimeId: string, method: string, path: string, body?: unknown) =>
      agentKanbanRequest(
        runtimeId,
        method as "GET" | "POST" | "PATCH" | "DELETE",
        path,
        body,
      ),
  );
  ipcMain.handle(
    "agent-montage-artifact",
    (_event, projectId: string, which: string) =>
      agentMontageArtifact(projectId, which),
  );
  ipcMain.handle(
    "kanban-dispatch-once",
    (_event, dryRun?: boolean, profile?: string) =>
      kanbanDispatchOnce(dryRun, profile),
  );
  ipcMain.handle("kanban-list-claw3d-hq-tasks", () =>
    kanbanListClaw3dHqTasks(),
  );

  // Shell
  ipcMain.handle("open-external", (_event, url: string) => {
    openExternalUrl(url);
  });

  // Backup / Import
  ipcMain.handle("run-hermes-backup", (_event, profile?: string) =>
    runHermesBackup(profile),
  );
  ipcMain.handle(
    "run-hermes-import",
    (_event, archivePath: string, profile?: string) =>
      runHermesImport(archivePath, profile),
  );

  // Debug dump
  ipcMain.handle("run-hermes-dump", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshRunDump(conn.ssh);
    return runHermesDump();
  });

  // MCP servers
  ipcMain.handle("list-mcp-servers", (_event, profile?: string) =>
    listMcpServers(profile),
  );
  ipcMain.handle(
    "add-mcp-server",
    (_event, input: McpServerInput, profile?: string) =>
      addMcpServer(input, profile),
  );
  ipcMain.handle(
    "remove-mcp-server",
    (_event, name: string, profile?: string) => removeMcpServer(name, profile),
  );
  ipcMain.handle(
    "set-mcp-server-enabled",
    (_event, name: string, enabled: boolean, profile?: string) =>
      setMcpServerEnabled(name, enabled, profile),
  );
  ipcMain.handle("test-mcp-server", (_event, name: string, profile?: string) =>
    testMcpServer(name, profile),
  );
  ipcMain.handle("list-mcp-catalog", (_event, profile?: string) =>
    listMcpCatalog(profile),
  );
  ipcMain.handle(
    "install-mcp-catalog-entry",
    (_event, name: string, env?: Record<string, string>, profile?: string) =>
      installMcpCatalogEntry(name, env, profile),
  );

  // Discover marketplace (community registry)
  ipcMain.handle("registry-fetch", (_event, force?: boolean) =>
    fetchRegistry(!!force),
  );
  ipcMain.handle("registry-fetch-models", (_event, force?: boolean) =>
    fetchModelRegistry(!!force),
  );
  ipcMain.handle("registry-list-installed", (_event, profile?: string) =>
    listInstalledRegistry(profile),
  );
  ipcMain.handle(
    "registry-detail",
    (_event, kind: RegistryKind, item: RegistryItem) =>
      fetchRegistryDetail(kind, item),
  );
  ipcMain.handle(
    "registry-install",
    (_event, kind: RegistryKind, item: RegistryItem, profile?: string) =>
      installRegistryItem(kind, item, profile),
  );

  // Memory providers
  ipcMain.handle("discover-memory-providers", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshDiscoverMemoryProviders(conn.ssh, profile);
    return discoverMemoryProviders(profile);
  });

  // Log viewer
  ipcMain.handle("read-logs", (_event, logFile?: string, lines?: number) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshReadLogs(conn.ssh, logFile, lines);
    return readLogs(logFile, lines);
  });
}
