// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ExplosiveCoderflome and contributors
// Modified version by 鲸喜AI写作. Additional terms under AGPL-3.0 section 7 apply. See NOTICE.
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, Tray, Menu } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDatabaseImportRelaunchArgs,
  createSanitizedRelaunchArgs,
  extractPendingDatabaseImportPath,
  getDesktopDataImportSnapshot,
  importLegacyDatabaseFromPath,
  resolveSuggestedLegacyDatabasePath,
} from "./runtime/dataImport";
import { appendDesktopLog, cleanupDesktopLogs, logDesktopError } from "./runtime/logging";
import { resolveDesktopServerPort, startDesktopServer } from "./runtime/server";
import { configureDesktopAccessToken } from "./runtime/access";
import {
  isPortableDesktopRuntime,
  resolveDesktopAppDataDir,
  resolveDesktopLogsDir,
  resolveDesktopRuntimeConfig,
  resolveDesktopUpdateChannel,
  resolveDesktopWindowIcon,
  resolveRendererDevUrl,
  resolveRendererIndexHtml,
} from "./runtime/paths";
import {
  createBootstrapSnapshot,
  desktopBootstrapStore,
  desktopUpdaterStore,
} from "./runtime/state";
import { initializeDesktopUpdater, type DesktopUpdaterController } from "./runtime/updater";
import {
  getLibrarySnapshot,
  installLibraryWithState,
  refreshLibraries,
  setLibraryEnabled,
  uninstallLibrary,
} from "./runtime/libraryManager";
import { fetchReleaseNotesForVersion } from "./runtime/updateFeed";
import { initializeDesktopNotice, type DesktopNoticeController } from "./runtime/notice";
import { createDesktopLogBundle } from "./runtime/logBundle";
import { createOnboardingTipStore } from "./runtime/preferences/onboardingTips";
import { createDesktopLocalePreference } from "./runtime/locale";

const desktopLocale = createDesktopLocalePreference(resolveDesktopAppDataDir());
const nativeText = desktopLocale.text;

const APP_USER_MODEL_ID = "com.ai-novel.desktop";
const MAIN_WINDOW_BACKGROUND = "#08101f";
const BOOTSTRAP_CHANNEL = "desktop:bootstrap-state-changed";
const UPDATER_CHANNEL = "desktop:updater-state-changed";
const NOTICE_CHANNEL = "desktop:notice-state-changed";

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let stopServer: (() => Promise<void>) | null = null;
let updaterController: DesktopUpdaterController | null = null;
let noticeController: DesktopNoticeController | null = null;
let initialNoticeFetchScheduled = false;
let rendererReady = false;
let appShellReady = false;
let serverHealthy = false;
let mainWindowShown = false;
let bootstrapFailed = false;
let initialUpdateCheckScheduled = false;
let isQuitting = false;

function relaunchApp(extraArgs?: string[]): void {
  app.relaunch({ args: extraArgs ?? createSanitizedRelaunchArgs() });
  app.exit(0);
}

function appendBootstrapStage(stage: string, detail: string): void {
  appendDesktopLog("desktop.bootstrap.stage", `${stage}: ${detail}`);
}

function broadcastToMainWindow(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(channel, payload);
}

function publishBootstrapSnapshot(): void {
  broadcastToMainWindow(BOOTSTRAP_CHANNEL, desktopBootstrapStore.getSnapshot());
}

function publishUpdaterSnapshot(): void {
  broadcastToMainWindow(UPDATER_CHANNEL, desktopUpdaterStore.getSnapshot());
}

function publishNoticeSnapshot(): void {
  broadcastToMainWindow(NOTICE_CHANNEL, noticeController?.getSnapshot() ?? null);
}

function setBootstrapSnapshot(snapshot: ReturnType<typeof createBootstrapSnapshot>): void {
  desktopBootstrapStore.setSnapshot(snapshot);
}

function closeSplashWindow(): void {
  if (!splashWindow || splashWindow.isDestroyed()) {
    splashWindow = null;
    return;
  }

  splashWindow.close();
  splashWindow = null;
}

function initializeDesktopUpdaterController(): void {
  if (updaterController) {
    return;
  }

  updaterController = initializeDesktopUpdater({
    currentVersion: app.getVersion(),
    updateChannel: resolveDesktopUpdateChannel(),
    isPackaged: app.isPackaged,
    isPortable: isPortableDesktopRuntime(),
  });
}

function maybeScheduleUpdateCheck(delayMs?: number): void {
  if (initialUpdateCheckScheduled || !updaterController) {
    return;
  }

  updaterController.scheduleInitialCheck(delayMs);
  initialUpdateCheckScheduled = true;
}

/** 内容库热更新：后台静默跑，失败只写日志，不影响启动。 */
let lockedRoomLibraryUpdateScheduled = false;

function scheduleLockedRoomLibraryUpdate(delayMs = 8_000): void {
  if (lockedRoomLibraryUpdateScheduled) {
    return;
  }
  lockedRoomLibraryUpdateScheduled = true;
  const timer = setTimeout(() => {
    void refreshLibraries({ appVersion: app.getVersion(), autoUpdate: true })
      .then((next) => {
        broadcastLibraryState(next);
        const failed = next.libraries.filter((row) => row.status === "error");
        if (failed.length > 0) {
          appendDesktopLog(
            "desktop.library",
            `内容库自动更新失败：${failed.map((row) => `${row.id}:${row.message}`).join("；")}`,
            "warn",
          );
        }
      })
      .catch((error: unknown) => {
        appendDesktopLog(
          "desktop.library",
          `内容库更新异常：${error instanceof Error ? error.message : String(error)}`,
          "warn",
        );
      });
  }, delayMs);
  timer.unref?.();
}

function broadcastLibraryState(next: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send("desktop:library-state-changed", next);
    }
  }
}

function openExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      appendDesktopLog("desktop.notice.open-url", `Refused non-http url: ${rawUrl}`, "warn");
      return false;
    }
    void shell.openExternal(parsed.toString());
    return true;
  } catch (error) {
    logDesktopError("desktop.notice.open-url", error);
    return false;
  }
}

function initializeDesktopNoticeController(): void {
  if (noticeController) {
    return;
  }

  noticeController = initializeDesktopNotice({
    currentVersion: app.getVersion(),
    updateChannel: resolveDesktopUpdateChannel(),
    isPackaged: app.isPackaged,
    onAction(action, button) {
      if (action === "check-update") {
        void updaterController?.checkForUpdates();
        return;
      }
      if (action === "open-url" && button?.url) {
        openExternalUrl(button.url);
      }
      // open-feedback 的页面跳转由渲染层完成，主进程不重复处理。
    },
  });

  noticeController.subscribe(() => {
    publishNoticeSnapshot();
  });
}

function maybeScheduleNoticeFetch(delayMs?: number): void {
  if (initialNoticeFetchScheduled || !noticeController) {
    return;
  }

  noticeController.scheduleInitialFetch(delayMs);
  initialNoticeFetchScheduled = true;
}

function updateBootstrapProgress(): void {
  if (bootstrapFailed) {
    return;
  }

  if (!serverHealthy) {
    setBootstrapSnapshot(createBootstrapSnapshot({
      state: "starting-server",
      stage: "server-starting",
      title: "正在启动本地写作引擎",
      detail: rendererReady
        ? "桌面启动壳已经显示，正在等待打包后的本地服务进入可用状态。"
        : "正在拉起桌面本地服务，并准备用户数据目录。",
    }));
    return;
  }

  if (!appShellReady) {
    setBootstrapSnapshot(createBootstrapSnapshot({
      state: "loading-ui",
      stage: "server-healthy",
      title: "正在加载桌面工作区",
      detail: "本地服务已经可用，正在渲染桌面端首屏工作区。",
    }));
    return;
  }

  setBootstrapSnapshot(createBootstrapSnapshot({
    state: "ready",
    stage: "main-window-shown",
    title: "桌面工作区已就绪",
    detail: "启动壳、本地服务和工作区界面都已准备完成。",
    canRetry: false,
  }));
  maybeScheduleUpdateCheck();
}

function showMainWindowIfReady(): void {
  if (!mainWindow || mainWindowShown || !rendererReady || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.show();
  mainWindow.focus();
  mainWindowShown = true;
  createTray();
  appendBootstrapStage(
    "main-window-shown",
    serverHealthy
      ? "主窗口已经显示。"
      : "主窗口已经显示，本地服务仍在继续启动中。",
  );
  closeSplashWindow();
  updateBootstrapProgress();
}

function createTray(): void {
  if (tray) return;
  const iconPath = resolveDesktopWindowIcon();
  if (!iconPath) return;
  tray = new Tray(iconPath);
  const contextMenu = Menu.buildFromTemplate([
    { label: "显示主窗口", click: () => focusExistingWindow() },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setToolTip("鲸喜AI写作");
  tray.setContextMenu(contextMenu);
  tray.on("double-click", () => focusExistingWindow());
}

function createMainWindow(port: number): BrowserWindow {
  const runtimeConfig = resolveDesktopRuntimeConfig({
    port,
    isPackaged: app.isPackaged,
    appVersion: app.getVersion(),
    updateChannel: resolveDesktopUpdateChannel(),
  });
  runtimeConfig.accessToken = configureDesktopAccessToken(app.isPackaged);
  runtimeConfig.uiLocale = desktopLocale.get();
  process.env.AI_NOVEL_DESKTOP_RUNTIME = JSON.stringify(runtimeConfig);
  const windowIcon = resolveDesktopWindowIcon();

  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: MAIN_WINDOW_BACKGROUND,
    icon: windowIcon,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (runtimeConfig.accessToken) {
    window.webContents.session.webRequest.onBeforeSendHeaders({ urls: [`${runtimeConfig.apiBaseUrl}/*`] }, (details, callback) => {
      callback({ requestHeaders: { ...details.requestHeaders, Authorization: `Bearer ${runtimeConfig.accessToken}` } });
    });
  }

  window.webContents.on("did-finish-load", () => {
    publishBootstrapSnapshot();
    publishUpdaterSnapshot();
  });

  // 关闭按钮：弹确认，默认最小化到托盘而不是直接退出
  window.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    dialog.showMessageBox(window, {
      type: "question",
      title: "关闭鲸喜AI写作",
      message: "要最小化到托盘继续运行，还是直接退出？",
      buttons: ["最小化到托盘", "直接退出", "取消"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    }).then((result) => {
      if (result.response === 0) {
        window.hide();
      } else if (result.response === 1) {
        isQuitting = true;
        window.destroy();
      }
    });
  });

  // 兜底：任何 target="_blank" / window.open 的外部链接一律交给系统默认浏览器，
  // 不在软件内开新窗口——否则用户会被困在软件里的“半截页面”中（没有地址栏、登录态也带不过去）。
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (openExternalUrl(url)) return { action: "deny" };
    return { action: "deny" };
  });

  // 同一窗口内的外部跳转（<a href> 不带 target）也交给系统浏览器，避免主窗口被导航走。
  window.webContents.on("will-navigate", (event, url) => {
    const appUrl = window.webContents.getURL();
    try {
      if (new URL(url).origin === new URL(appUrl).origin) return;
    } catch {
      return;
    }
    event.preventDefault();
    openExternalUrl(url);
  });

  if (process.env.AI_NOVEL_DESKTOP_RENDERER_URL?.trim()) {
    void window.loadURL(resolveRendererDevUrl());
  } else if (!app.isPackaged) {
    void window.loadURL(resolveRendererDevUrl());
  } else {
    void window.loadFile(resolveRendererIndexHtml());
  }

  return window;
}

function createSplashHtml(): string {
  const SPLASH_LOGO_DATA_URI = "data:image/png;base64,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";
  const brandMark = `
    <div style="width:96px;height:96px;margin:0 auto;border-radius:26px;background:#F7F3EA;display:grid;place-items:center;box-shadow:0 12px 32px rgba(2,6,23,0.45);">
      <img src="${SPLASH_LOGO_DATA_URI}" alt="" style="width:72px;height:72px;object-fit:contain;" />
    </div>
  `;

  return `<!DOCTYPE html>
  <html lang="${desktopLocale.get()}">
    <head>
      <meta charset="UTF-8" />
      <meta
        http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"
      />
      <title>${nativeText("appTitle")}</title>
      <style>
        :root {
          color-scheme: dark;
          font-family: "Segoe UI", "Microsoft YaHei UI", sans-serif;
        }

        body {
          margin: 0;
          min-height: 100vh;
          display: grid;
          place-items: center;
          background:
            radial-gradient(circle at top left, rgba(59, 130, 246, 0.18), transparent 42%),
            radial-gradient(circle at bottom right, rgba(245, 158, 11, 0.15), transparent 38%),
            linear-gradient(145deg, #08101f 0%, #122033 55%, #101d2e 100%);
          color: #f8fafc;
        }

        .panel {
          width: 100%;
          max-width: 420px;
          padding: 28px 32px;
          border-radius: 28px;
          background: rgba(7, 12, 24, 0.72);
          border: 1px solid rgba(148, 163, 184, 0.16);
          box-shadow: 0 20px 80px rgba(2, 6, 23, 0.45);
          text-align: center;
        }

        .title {
          margin: 18px 0 8px;
          font-size: 24px;
          font-weight: 700;
          letter-spacing: 0.01em;
        }

        .subtitle {
          margin: 0;
          color: rgba(226, 232, 240, 0.82);
          font-size: 14px;
          line-height: 1.6;
        }

        .meter {
          margin-top: 24px;
          height: 8px;
          width: 100%;
          border-radius: 999px;
          background: rgba(148, 163, 184, 0.18);
          overflow: hidden;
        }

        .meter > span {
          display: block;
          width: 44%;
          height: 100%;
          border-radius: inherit;
          background: linear-gradient(90deg, #76e5ff 0%, #f6b24c 100%);
          animation: travel 1.4s ease-in-out infinite;
          transform-origin: left center;
        }

        @keyframes travel {
          0% { transform: translateX(-85%); }
          50% { transform: translateX(120%); }
          100% { transform: translateX(230%); }
        }
      </style>
    </head>
    <body>
      <main class="panel">
        ${brandMark}
        <div class="title">${nativeText("appTitle")}</div>
        <p class="subtitle">${nativeText("splashDescription")}</p>
        <div class="meter"><span></span></div>
      </main>
    </body>
  </html>`;
}

function createSplashWindow(): BrowserWindow {
  const windowIcon = resolveDesktopWindowIcon();
  const window = new BrowserWindow({
    width: 500,
    height: 360,
    show: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    alwaysOnTop: true,
    title: "鲸喜AI写作",
    backgroundColor: MAIN_WINDOW_BACKGROUND,
    icon: windowIcon,
  });

  const splashUrl = `data:text/html;charset=UTF-8,${encodeURIComponent(createSplashHtml())}`;
  void window.loadURL(splashUrl);
  return window;
}

async function bootstrapDesktopApp(): Promise<void> {
  appendBootstrapStage("app-ready", "Electron app reported ready.");
  cleanupDesktopLogs();
  setBootstrapSnapshot(createBootstrapSnapshot({
    state: "launching",
    stage: "app-ready",
    title: "正在启动桌面工作区",
    detail: "Electron 已就绪，正在打开桌面启动壳。",
    canRetry: false,
  }));

  splashWindow = createSplashWindow();
  appendBootstrapStage("splash-shown", "Startup splash is visible.");
  setBootstrapSnapshot(createBootstrapSnapshot({
    state: "launching",
    stage: "splash-shown",
    title: "桌面启动壳已显示",
    detail: "正在准备桌面运行时环境和随包资源。",
    canRetry: false,
  }));
  initializeDesktopUpdaterController();
  maybeScheduleUpdateCheck(1_000);
  scheduleLockedRoomLibraryUpdate();
  initializeDesktopNoticeController();
  maybeScheduleNoticeFetch(3_000);

  const pendingImportPath = extractPendingDatabaseImportPath(process.argv);
  if (pendingImportPath) {
    appendDesktopLog("desktop.data-import", `Applying pending legacy database import from ${pendingImportPath}.`);
    setBootstrapSnapshot(createBootstrapSnapshot({
      state: "launching",
      stage: "splash-shown",
      title: "正在导入旧版本地数据",
      detail: "正在把你选择的旧 web 本地数据库接管到桌面版数据目录。",
      canRetry: false,
    }));
    importLegacyDatabaseFromPath(pendingImportPath);
  }

  const port = await resolveDesktopServerPort({ isPackaged: app.isPackaged });
  mainWindow = createMainWindow(port);
  mainWindow.on("closed", () => {
    mainWindow = null;
    mainWindowShown = false;
  });

  appendBootstrapStage("server-starting", `Starting desktop server on 127.0.0.1:${port}.`);
  updateBootstrapProgress();

  const server = await startDesktopServer({ isPackaged: app.isPackaged, port });
  stopServer = server.stop;
  serverHealthy = true;
  appendBootstrapStage("server-healthy", `Desktop server is healthy on 127.0.0.1:${server.port}.`);
  updateBootstrapProgress();
}

function focusExistingWindow(): void {
  const targetWindow = mainWindow ?? splashWindow;
  if (!targetWindow || targetWindow.isDestroyed()) {
    return;
  }

  if (targetWindow.isMinimized()) {
    targetWindow.restore();
  }
  targetWindow.show();
  targetWindow.focus();
}

async function showBootstrapFailureDialog(error: unknown): Promise<void> {
  const logFilePath = logDesktopError("desktop.main.bootstrap", error);
  const logDir = resolveDesktopLogsDir();
  const errorMessage = error instanceof Error ? error.message : String(error);
  const result = await dialog.showMessageBox({
    type: "error",
    title: nativeText("failureTitle"),
    message: nativeText("failureMessage"),
    detail: nativeText("failureDetail", { error: errorMessage, logDir, logFile: logFilePath }),
    buttons: [nativeText("openLogs"), nativeText("copyLogPath"), nativeText("exit")],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });

  if (result.response === 0) {
    await shell.openPath(logDir);
    return;
  }

  if (result.response === 1) {
    clipboard.writeText(logFilePath);
  }
}

function registerDesktopIpcHandlers(): void {
  const onboardingTips = createOnboardingTipStore(
    path.join(resolveDesktopAppDataDir(), "preferences", "onboarding-tips.json"),
  );
  ipcMain.handle("desktop:get-dismissed-onboarding-tips", () => onboardingTips.read());
  ipcMain.handle("desktop:dismiss-onboarding-tip", (_event, storageKey: unknown) => onboardingTips.dismiss(storageKey));
  ipcMain.handle("desktop:get-bootstrap-snapshot", () => desktopBootstrapStore.getSnapshot());
  ipcMain.on("desktop:get-ui-locale", (event: unknown) => {
    (event as { returnValue: unknown }).returnValue = desktopLocale.get();
  });
  ipcMain.handle("desktop:set-ui-locale", (_event, locale: unknown) => desktopLocale.set(locale));
  ipcMain.handle("desktop:get-updater-snapshot", () => desktopUpdaterStore.getSnapshot());
  ipcMain.handle("desktop:get-release-notes", () => fetchReleaseNotesForVersion(app.getVersion()));
  ipcMain.handle("desktop:get-data-import-snapshot", () => getDesktopDataImportSnapshot());
  ipcMain.handle("desktop:get-notice-snapshot", () => noticeController?.getSnapshot() ?? null);
  ipcMain.handle("desktop:refresh-notice", async () => {
    if (!noticeController) {
      return null;
    }
    return noticeController.refresh();
  });
  ipcMain.handle("desktop:notice-interact", (_event, payload?: { id?: unknown; action?: unknown }) => {
    const noticeId = typeof payload?.id === "string" ? payload.id.trim() : "";
    const action = typeof payload?.action === "string" ? payload.action.trim() : "";
    if (!noticeId || !action) {
      return noticeController?.getSnapshot() ?? null;
    }
    const allowed = ["close", "check-update", "open-url", "open-feedback"];
    if (!allowed.includes(action)) {
      return noticeController?.getSnapshot() ?? null;
    }
    return noticeController?.interact(noticeId, action as never) ?? null;
  });
  ipcMain.handle("desktop:check-for-updates", async () => {
    await updaterController?.checkForUpdates();
    return desktopUpdaterStore.getSnapshot();
  });
  ipcMain.handle("desktop:download-update", async () => {
    await updaterController?.downloadUpdate();
    return desktopUpdaterStore.getSnapshot();
  });
  ipcMain.handle("desktop:quit-and-install", () => {
    updaterController?.quitAndInstall();
    return true;
  });
  ipcMain.handle("desktop:open-logs-directory", () => shell.openPath(resolveDesktopLogsDir()));
  // ---- 内容库 ----
  ipcMain.handle("desktop:get-library-snapshot", () => getLibrarySnapshot());
  ipcMain.handle("desktop:check-libraries", async () => {
    const next = await refreshLibraries({ appVersion: app.getVersion(), autoUpdate: false });
    broadcastLibraryState(next);
    return next;
  });
  ipcMain.handle("desktop:install-library", async (_event, libraryId: unknown) => {
    if (typeof libraryId !== "string" || !libraryId.trim()) {
      throw new Error("缺少内容库 ID");
    }
    const next = await installLibraryWithState(libraryId.trim(), app.getVersion());
    broadcastLibraryState(next);
    return next;
  });
  ipcMain.handle("desktop:uninstall-library", async (_event, libraryId: unknown) => {
    if (typeof libraryId !== "string" || !libraryId.trim()) {
      throw new Error("缺少内容库 ID");
    }
    await uninstallLibrary(libraryId.trim());
    const next = await refreshLibraries({ appVersion: app.getVersion(), autoUpdate: false });
    broadcastLibraryState(next);
    return next;
  });
  ipcMain.handle("desktop:set-library-enabled", async (_event, payload?: { id?: unknown; enabled?: unknown }) => {
    const id = typeof payload?.id === "string" ? payload.id.trim() : "";
    if (!id) throw new Error("缺少内容库 ID");
    setLibraryEnabled(id, Boolean(payload?.enabled));
    return getLibrarySnapshot();
  });
  ipcMain.handle("desktop:open-external", (_event, url: unknown) =>
    typeof url === "string" ? openExternalUrl(url) : false,
  );
  ipcMain.handle("desktop:copy-log-path", () => {
    const logPath = desktopBootstrapStore.getSnapshot().logFile;
    clipboard.writeText(logPath);
    return logPath;
  });
  ipcMain.handle("desktop:bundle-logs", async () => {
    const suggestedName = `Jingxi-AI-Writer-logs-${new Date().toISOString().replace(/[:.]/g, "-")}.zip`;
    const result = await dialog.showSaveDialog({
      title: nativeText("saveLogBundle"),
      defaultPath: path.join(app.getPath("downloads"), suggestedName),
      filters: [{ name: nativeText("logArchive"), extensions: ["zip"] }],
    });
    if (result.canceled || !result.filePath) return null;
    const bootstrap = desktopBootstrapStore.getSnapshot();
    const updater = desktopUpdaterStore.getSnapshot();
    const summary = [
      "AI 小说创作工作台近期日志包摘要",
      `生成时间: ${new Date().toISOString()}`,
      `应用版本: ${app.getVersion()}`,
      `平台: ${process.platform} ${process.arch}`,
      `系统: ${os.release()}`,
      `更新通道: ${updater.channel}`,
      `更新状态: ${updater.status}`,
      `启动状态: ${bootstrap.state}`,
      `启动阶段: ${bootstrap.stage}`,
      `启动说明: ${bootstrap.detail}`,
    ].join("\n");
    const tempPath = createDesktopLogBundle(summary);
    try {
      await fs.promises.copyFile(tempPath, result.filePath);
      appendDesktopLog("desktop.logs.bundle", `Saved log bundle to ${result.filePath}.`);
      return result.filePath;
    } finally {
      await fs.promises.rm(tempPath, { force: true });
    }
  });
  ipcMain.handle("desktop:restart-app", () => {
    relaunchApp();
    return true;
  });
  ipcMain.handle("desktop:import-legacy-database", async (_event, options?: { preferSuggested?: boolean }) => {
    const suggestedSourcePath = resolveSuggestedLegacyDatabasePath();
    let sourcePath = options?.preferSuggested && suggestedSourcePath
      ? suggestedSourcePath
      : null;

    if (!sourcePath) {
      const importSnapshot = getDesktopDataImportSnapshot();
      const dialogResult = await dialog.showOpenDialog({
        title: nativeText("selectDatabase"),
        buttonLabel: nativeText("importDatabase"),
        defaultPath: suggestedSourcePath ?? path.dirname(importSnapshot.currentDatabasePath),
        filters: [
          { name: nativeText("sqliteDatabases"), extensions: ["db", "sqlite", "sqlite3"] },
          { name: nativeText("allFiles"), extensions: ["*"] },
        ],
        properties: ["openFile"],
      });

      if (dialogResult.canceled || dialogResult.filePaths.length === 0) {
        return {
          scheduled: false,
          cancelled: true,
        };
      }

      [sourcePath] = dialogResult.filePaths;
    }

    const importSnapshot = getDesktopDataImportSnapshot();
    const confirmation = await dialog.showMessageBox({
      type: "warning",
      title: nativeText("importTitle"),
      message: nativeText("importMessage"),
      detail: nativeText("importDetail", {
        sourcePath,
        databasePath: importSnapshot.currentDatabasePath,
        backupDirectory: importSnapshot.backupDirectory,
      }),
      buttons: [nativeText("importAndRestart"), nativeText("cancel")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });

    if (confirmation.response !== 0) {
      return {
        scheduled: false,
        cancelled: true,
      };
    }

    const relaunchArgs = createDatabaseImportRelaunchArgs(sourcePath, process.argv);
    setTimeout(() => {
      relaunchApp(relaunchArgs);
    }, 150);

    return {
      scheduled: true,
      cancelled: false,
      sourcePath,
    };
  });

  ipcMain.on("desktop:renderer-ready", () => {
    if (rendererReady) {
      return;
    }
    rendererReady = true;
    appendBootstrapStage("renderer-ready", "Renderer bootstrap shell is ready.");
    showMainWindowIfReady();
    updateBootstrapProgress();
  });

  ipcMain.on("desktop:app-shell-ready", () => {
    if (appShellReady) {
      return;
    }
    appShellReady = true;
    updateBootstrapProgress();
  });
}

function registerStoreBroadcasts(): void {
  desktopBootstrapStore.subscribe(() => {
    publishBootstrapSnapshot();
  });
  desktopUpdaterStore.subscribe(() => {
    publishUpdaterSnapshot();
  });
}

async function handleBootstrapFailure(error: unknown): Promise<void> {
  bootstrapFailed = true;
  initializeDesktopUpdaterController();
  maybeScheduleUpdateCheck(0);
  initializeDesktopNoticeController();
  maybeScheduleNoticeFetch(0);
  const errorMessage = error instanceof Error ? error.message : String(error);
  setBootstrapSnapshot(createBootstrapSnapshot({
    state: "error",
    stage: "error",
    title: "桌面启动失败",
    detail: errorMessage,
  }));

  if (rendererReady && mainWindow && !mainWindow.isDestroyed()) {
    showMainWindowIfReady();
    closeSplashWindow();
    return;
  }

  closeSplashWindow();
  await showBootstrapFailureDialog(error);
  app.exit(1);
}

app.setPath("userData", resolveDesktopAppDataDir());
app.setAppUserModelId(APP_USER_MODEL_ID);
registerDesktopIpcHandlers();
registerStoreBroadcasts();

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on("second-instance", () => {
  focusExistingWindow();
});

app.on("window-all-closed", () => {
  // 有托盘时不退出，留在系统托盘里
  if (process.platform !== "darwin" && !tray) {
    app.quit();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  if (stopServer) {
    void stopServer();
  }
});

app.whenReady()
  .then(() => bootstrapDesktopApp())
  .catch(async (error) => {
    console.error("[desktop] bootstrap failed.", error);
    await handleBootstrapFailure(error);
  });
