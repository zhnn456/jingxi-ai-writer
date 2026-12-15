import { contextBridge, ipcRenderer } from "electron";

const BOOTSTRAP_CHANNEL = "desktop:bootstrap-state-changed";
const UPDATER_CHANNEL = "desktop:updater-state-changed";
const NOTICE_CHANNEL = "desktop:notice-state-changed";
const LIBRARY_CHANNEL = "desktop:library-state-changed";

function readRuntimeConfig(): unknown {
  const rawConfig = process.env.AI_NOVEL_DESKTOP_RUNTIME?.trim();
  if (!rawConfig) {
    return {};
  }

  try {
    const config: unknown = JSON.parse(rawConfig);
    if (config && typeof config === "object" && "mode" in config && config.mode === "desktop") {
      try {
        // The handler reads one in-memory value; no disk or service work blocks preload.
        const uiLocale: unknown = ipcRenderer.sendSync("desktop:get-ui-locale");
        if (uiLocale === "en" || uiLocale === "zh-CN") return { ...config, uiLocale };
      } catch { /* Keep the initial runtime preference if native IPC is unavailable. */ }
    }
    return config;
  } catch {
    return {};
  }
}

contextBridge.exposeInMainWorld("__AI_NOVEL_RUNTIME__", readRuntimeConfig());
contextBridge.exposeInMainWorld("__AI_NOVEL_DESKTOP__", {
  getDismissedOnboardingTips: (): Promise<string[]> => ipcRenderer.invoke("desktop:get-dismissed-onboarding-tips"),
  dismissOnboardingTip: (storageKey: string): Promise<string[]> => ipcRenderer.invoke("desktop:dismiss-onboarding-tip", storageKey),
  setUiLocale: (locale: "zh-CN" | "en") => ipcRenderer.invoke("desktop:set-ui-locale", locale),
  getBootstrapSnapshot: () => ipcRenderer.invoke("desktop:get-bootstrap-snapshot"),
  getDataImportSnapshot: () => ipcRenderer.invoke("desktop:get-data-import-snapshot"),
  subscribeBootstrapState: (listener: (snapshot: unknown) => void) => {
    const wrappedListener = (_event: unknown, snapshot: unknown) => {
      listener(snapshot);
    };
    ipcRenderer.on(BOOTSTRAP_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(BOOTSTRAP_CHANNEL, wrappedListener);
    };
  },
  notifyRendererReady: () => {
    ipcRenderer.send("desktop:renderer-ready");
  },
  notifyAppShellReady: () => {
    ipcRenderer.send("desktop:app-shell-ready");
  },
  getUpdaterSnapshot: () => ipcRenderer.invoke("desktop:get-updater-snapshot"),
  getReleaseNotes: () => ipcRenderer.invoke("desktop:get-release-notes"),
  subscribeUpdaterStatus: (listener: (snapshot: unknown) => void) => {
    const wrappedListener = (_event: unknown, snapshot: unknown) => {
      listener(snapshot);
    };
    ipcRenderer.on(UPDATER_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(UPDATER_CHANNEL, wrappedListener);
    };
  },
  getNoticeSnapshot: () => ipcRenderer.invoke("desktop:get-notice-snapshot"),
  refreshNotice: () => ipcRenderer.invoke("desktop:refresh-notice"),
  subscribeNoticeState: (listener: (snapshot: unknown) => void) => {
    const wrappedListener = (_event: unknown, snapshot: unknown) => {
      listener(snapshot);
    };
    ipcRenderer.on(NOTICE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(NOTICE_CHANNEL, wrappedListener);
    };
  },
  interactWithNotice: (payload: { id: string; action: string }) =>
    ipcRenderer.invoke("desktop:notice-interact", payload),
  checkForUpdates: () => ipcRenderer.invoke("desktop:check-for-updates"),
  downloadUpdate: () => ipcRenderer.invoke("desktop:download-update"),
  quitAndInstall: () => ipcRenderer.invoke("desktop:quit-and-install"),
  openLogsDirectory: () => ipcRenderer.invoke("desktop:open-logs-directory"),
  openExternal: (url: string) => ipcRenderer.invoke("desktop:open-external", url),
  copyLogPath: () => ipcRenderer.invoke("desktop:copy-log-path"),
  bundleLogs: () => ipcRenderer.invoke("desktop:bundle-logs"),
  restartApp: () => ipcRenderer.invoke("desktop:restart-app"),
  importLegacyDatabase: (options?: { preferSuggested?: boolean }) =>
    ipcRenderer.invoke("desktop:import-legacy-database", options),
  getLibrarySnapshot: () => ipcRenderer.invoke("desktop:get-library-snapshot"),
  checkLibraries: () => ipcRenderer.invoke("desktop:check-libraries"),
  installLibrary: (libraryId: string) => ipcRenderer.invoke("desktop:install-library", libraryId),
  uninstallLibrary: (libraryId: string) => ipcRenderer.invoke("desktop:uninstall-library", libraryId),
  setLibraryEnabled: (payload: { id: string; enabled: boolean }) =>
    ipcRenderer.invoke("desktop:set-library-enabled", payload),
  subscribeLibraryState: (listener: (snapshot: unknown) => void) => {
    const wrappedListener = (_event: unknown, snapshot: unknown) => {
      listener(snapshot);
    };
    ipcRenderer.on(LIBRARY_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(LIBRARY_CHANNEL, wrappedListener);
    };
  },
});
