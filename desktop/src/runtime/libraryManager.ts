import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { appendDesktopLog } from "./logging";
import {
  LIBRARY_PUBLIC_KEYS,
  installBucket,
  shouldApplyManifest,
  verifyLibraryManifest,
  type LibraryManifest,
} from "./libraryManifest";
import { resolveDesktopAppDataDir, resolveDesktopResourcesDir } from "./paths";
import { UPDATE_FEED_SOURCES, compareVersions, type UpdateFeedSource } from "./updateFeed";

/**
 * 内容库管理器（多库）
 *
 * - 注册表 `hot/index.json` 决定有哪些库；读不到时回退到内置的 locked-room 单库；
 * - 下载落到用户目录 `libraries/<id>`：安装包内置只读，热更新不再覆盖出厂内容；
 * - 安装 / 卸载 / 启停 / 检查更新全部走 IPC，界面能看到状态；
 * - manifest 必须 Ed25519 验签，逐文件 sha256 + aggregate 复核后才原子切换。
 */

export interface LibraryCatalogEntry {
  id: string;
  name: string;
  version: string;
  bytes?: number;
  summary?: string;
  minAppVersion?: string;
  rollout?: number;
}

export interface LibraryViewState {
  id: string;
  name: string;
  description: string;
  installedVersion: string | null;
  availableVersion: string | null;
  origin: "user" | "bundled" | "none";
  enabled: boolean;
  updateAvailable: boolean;
  bytes: number | null;
  status: "idle" | "checking" | "downloading" | "error";
  message: string;
  summary: string;
}

export interface LibrarySnapshot {
  libraries: LibraryViewState[];
  lastCheckedAt: string | null;
  sourceLabel: string;
  isDesktop: boolean;
}

interface KnownLibrary {
  id: string;
  name: string;
  description: string;
}

/** 内置描述：注册表还没上线时，界面也要能显示人话。 */
const KNOWN_LIBRARIES: KnownLibrary[] = [
  {
    id: "locked-room",
    name: "密室诡计库",
    description: "66 条密室手法、28 个经典案例、8 条公平性铁律。悬疑推理题材写作时自动引用。",
  },
];

function knownLibrary(id: string): KnownLibrary {
  return KNOWN_LIBRARIES.find((item) => item.id === id) ?? { id, name: id, description: "" };
}

/** 内容库热更根：把更新源的 `files/` 换成 `hot/`。 */
export function libraryFeedRoots(sources: UpdateFeedSource[] = UPDATE_FEED_SOURCES): UpdateFeedSource[] {
  const override = process.env.AI_NOVEL_LIBRARY_FEED?.trim();
  if (override) {
    return [{ id: "hk", label: "自定内容库源", url: override.replace(/\/?$/, "/") }];
  }
  return sources.map((source) => ({
    ...source,
    url: source.url.replace(/files\/$/, "hot/"),
  }));
}

function userLibrariesDir(): string {
  const explicit = process.env.AI_NOVEL_LIBRARIES_DIR?.trim();
  return explicit ? path.resolve(explicit) : path.join(resolveDesktopAppDataDir(), "libraries");
}

function userLibraryDir(id: string): string {
  return path.join(userLibrariesDir(), id);
}

function bundledLibraryDirs(id: string): string[] {
  const resourcesDir = resolveDesktopResourcesDir();
  return [
    path.join(resourcesDir, "assets", "libraries", id),
    path.join(resourcesDir, "assets", id),
    path.resolve(__dirname, "../../../builder/assets/libraries", id),
    path.resolve(__dirname, "../../../builder/assets", id),
  ];
}

function readVersionFile(root: string): string | null {
  try {
    const value = fs.readFileSync(path.join(root, "version.txt"), "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

function readUserConfig(id: string): { enabled?: boolean } {
  try {
    return JSON.parse(fs.readFileSync(path.join(userLibraryDir(id), "config.json"), "utf8")) as { enabled?: boolean };
  } catch {
    return {};
  }
}

function writeUserConfig(id: string, patch: { enabled?: boolean }): void {
  const dir = userLibraryDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const next = { ...readUserConfig(id), ...patch };
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(next, null, 2), "utf8");
}

function localState(id: string): { version: string | null; origin: LibraryViewState["origin"] } {
  const userVersion = readVersionFile(userLibraryDir(id));
  if (userVersion && fs.existsSync(path.join(userLibraryDir(id), "current", "index.json"))) {
    return { version: userVersion, origin: "user" };
  }
  for (const dir of bundledLibraryDirs(id)) {
    const bundled = readVersionFile(dir);
    if (bundled) return { version: bundled, origin: "bundled" };
  }
  return { version: null, origin: "none" };
}

async function fetchJson<T>(url: string, timeoutMs: number, label: string): Promise<T> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "cache-control": "no-cache", pragma: "no-cache" },
  });
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
  return (await response.json()) as T;
}

interface RegistryPayload {
  schemaVersion?: number;
  libraries?: Array<{
    id?: string;
    name?: string;
    version?: string;
    bytes?: number;
    summary?: string;
    minAppVersion?: string;
    rollout?: number;
  }>;
}

/** 拉注册表；失败则退化为「只认 locked-room 单库」的旧协议。 */
async function fetchCatalog(): Promise<{ entries: LibraryCatalogEntry[]; sourceLabel: string }> {
  const failures: string[] = [];
  for (const root of libraryFeedRoots()) {
    try {
      const registry = await fetchJson<RegistryPayload>(`${root.url}index.json`, root.id === "hk" ? 6_000 : 4_000, "内容库注册表");
      const entries = (registry.libraries ?? [])
        .filter((item): item is LibraryCatalogEntry => Boolean(item?.id && item?.version))
        .map((item) => ({
          id: String(item.id),
          name: item.name ?? knownLibrary(String(item.id)).name,
          version: String(item.version),
          bytes: item.bytes,
          summary: item.summary,
          minAppVersion: item.minAppVersion,
          rollout: item.rollout,
        }));
      if (entries.length > 0) {
        return { entries, sourceLabel: root.label };
      }
      failures.push(`${root.label}: 注册表为空`);
    } catch (error) {
      failures.push(`${root.label}: ${(error as Error).message}`);
    }
  }

  // 旧协议兜底：直接读单库 manifest
  for (const root of libraryFeedRoots()) {
    try {
      const manifest = await fetchJson<LibraryManifest>(`${root.url}locked-room/manifest.json`, 5_000, "密室诡计库清单");
      return {
        entries: [
          {
            id: "locked-room",
            name: knownLibrary("locked-room").name,
            version: manifest.version,
            bytes: manifest.bytes,
            minAppVersion: manifest.minAppVersion,
          },
        ],
        sourceLabel: root.label,
      };
    } catch (error) {
      failures.push(`${root.label}: ${(error as Error).message}`);
    }
  }
  throw new Error(failures.join("；") || "内容库清单不可用");
}

async function fetchManifest(id: string): Promise<{ manifest: LibraryManifest; source: UpdateFeedSource }> {
  const failures: string[] = [];
  for (const root of libraryFeedRoots()) {
    try {
      const manifest = await fetchJson<LibraryManifest>(`${root.url}${id}/manifest.json`, 8_000, `${id} 清单`);
      if (!manifest || typeof manifest.version !== "string") throw new Error("清单格式无法解析");
      return { manifest, source: { ...root, url: `${root.url}${id}/` } };
    } catch (error) {
      failures.push(`${root.label}: ${(error as Error).message}`);
    }
  }
  throw new Error(`清单获取失败：${failures.join("；")}`);
}

async function downloadFile(source: UpdateFeedSource, file: { path: string; sha256: string; size: number }, target: string): Promise<void> {
  const url = `${source.url}${encodeURIComponent(file.path).replace(/%2F/g, "/")}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${file.path} HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length !== file.size) throw new Error(`${file.path} 大小不符：${buffer.length} != ${file.size}`);
  const digest = crypto.createHash("sha256").update(buffer).digest("hex");
  if (digest !== file.sha256) throw new Error(`${file.path} sha256 不符`);
  await fsp.writeFile(target, buffer);
}

async function stageManifest(source: UpdateFeedSource, manifest: LibraryManifest, nextDir: string): Promise<void> {
  await fsp.rm(nextDir, { recursive: true, force: true });
  await fsp.mkdir(nextDir, { recursive: true });
  for (const file of manifest.files) {
    const safeName = file.path.replace(/^[\\/]+/, "");
    if (safeName.includes("..")) throw new Error(`非法路径 ${file.path}`);
    await downloadFile(source, file, path.join(nextDir, safeName));
  }
  const expected = manifest.files
    .map((file) => `${file.path}:${file.sha256}`)
    .sort()
    .join("\n");
  const aggregate = crypto.createHash("sha256").update(Buffer.from(expected, "utf8")).digest("hex");
  if (aggregate !== manifest.aggregate) throw new Error("aggregate 不一致（清单被改动）");

  // 发布包的 index.json 由客户端按模块拼装：发布端无法把 index.json 自身的哈希写进清单，
  // 所以清单里只列模块文件，合并索引在本地生成（版本号取清单版本）。
  const indexPath = path.join(nextDir, "index.json");
  if (!fs.existsSync(indexPath)) {
    const modules: Record<string, unknown> = {};
    const listed =
      (manifest as unknown as { modules?: Array<{ module: string; path: string }> }).modules ?? [];
    for (const item of listed) {
      if (!item?.module || !item?.path) continue;
      const target = path.join(nextDir, item.path);
      if (!fs.existsSync(target)) continue;
      modules[item.module] = JSON.parse(fs.readFileSync(target, "utf8"));
    }
    if (Object.keys(modules).length > 0) {
      await fsp.writeFile(
        indexPath,
        JSON.stringify(
          {
            library: manifest.library,
            version: manifest.version,
            generatedAt: new Date().toISOString(),
            hash: manifest.aggregate,
            modules,
          },
          null,
          2,
        ),
        "utf8",
      );
    }
  }
}

async function swapDirectories(root: string): Promise<void> {
  const current = path.join(root, "current");
  const next = path.join(root, ".next");
  const bak = path.join(root, ".bak");
  await fsp.rm(bak, { recursive: true, force: true });
  if (fs.existsSync(current)) await fsp.rename(current, bak);
  try {
    await fsp.rename(next, current);
  } catch (error) {
    if (fs.existsSync(bak)) await fsp.rename(bak, current).catch(() => undefined);
    throw error;
  }
}

/**
 * 下载并安装（或升级）一个库。
 * 调用方负责把状态写进 snapshot；这里只抛错。
 */
export async function installLibrary(id: string, appVersion: string): Promise<{ version: string; sourceLabel: string }> {
  const { manifest, source } = await fetchManifest(id);
  if (!verifyLibraryManifest(manifest)) {
    throw new Error(`清单验签失败（v${manifest.version}），已拒绝写入`);
  }
  const { version: localVersion } = localState(id);
  const decision = shouldApplyManifest(manifest, {
    localVersion,
    appVersion,
    bucket: installBucket(),
  });
  // 手动安装时放宽灰度：用户主动点了就给他；只保留兼容性与熔断检查
  const manualOk =
    manifest.library === id &&
    !manifest.killSwitch &&
    (!manifest.minAppVersion || compareVersions(appVersion, manifest.minAppVersion) >= 0);
  if (!decision.ok && !manualOk) {
    throw new Error(decision.reason);
  }

  const root = userLibraryDir(id);
  await fsp.mkdir(root, { recursive: true });
  const nextDir = path.join(root, ".next");
  await stageManifest(source, manifest, nextDir);
  await swapDirectories(root);
  await fsp.writeFile(path.join(root, "version.txt"), `${manifest.version}\n`, "utf8");
  const config = readUserConfig(id);
  writeUserConfig(id, { enabled: config.enabled !== false });
  appendDesktopLog("desktop.library", `内容库 ${id} 已安装 ${manifest.version}（来源 ${source.label}）`);
  return { version: manifest.version, sourceLabel: source.label };
}

/** 卸载 = 删掉用户目录那一份，自动回落到安装包内置版本。 */
export async function uninstallLibrary(id: string): Promise<void> {
  await fsp.rm(userLibraryDir(id), { recursive: true, force: true });
  appendDesktopLog("desktop.library", `内容库 ${id} 已卸载（回落到内置版）`);
}

export function setLibraryEnabled(id: string, enabled: boolean): void {
  writeUserConfig(id, { enabled });
  appendDesktopLog("desktop.library", `内容库 ${id} ${enabled ? "已启用" : "已停用"}`);
}

let snapshot: LibrarySnapshot = {
  libraries: [],
  lastCheckedAt: null,
  sourceLabel: "",
  isDesktop: true,
};
const listeners = new Set<(next: LibrarySnapshot) => void>();

export function getLibrarySnapshot(): LibrarySnapshot {
  return snapshot;
}

function publish(next: LibrarySnapshot): void {
  snapshot = next;
  for (const listener of listeners) {
    try {
      listener(next);
    } catch {
      // 监听器自己炸了不影响主流程
    }
  }
}

export function subscribeLibrarySnapshot(listener: (next: LibrarySnapshot) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function buildRow(entry: LibraryCatalogEntry | null, id: string): LibraryViewState {
  const meta = knownLibrary(id);
  const { version, origin } = localState(id);
  const userConfig = readUserConfig(id);
  const enabled = origin === "none" ? true : userConfig.enabled !== false;
  const available = entry?.version ?? null;
  const updateAvailable =
    Boolean(available && version) && compareVersions(String(available), String(version)) > 0;
  const name = entry?.name ?? meta.name;
  return {
    id,
    name,
    description: meta.description,
    installedVersion: version,
    availableVersion: available,
    origin,
    enabled,
    updateAvailable,
    bytes: entry?.bytes ?? null,
    status: "idle",
    message: origin === "none" ? "未安装" : origin === "user" ? "在线更新" : "安装包内置",
    summary: entry?.summary ?? "",
  };
}

function patchRow(id: string, patch: Partial<LibraryViewState>): void {
  publish({
    ...snapshot,
    libraries: snapshot.libraries.map((row) => (row.id === id ? { ...row, ...patch } : row)),
  });
}

/** 检查一次：刷新目录 + 本地版本，不自动下载。 */
export async function refreshLibraries(options: { appVersion: string; autoUpdate?: boolean; sourceLabel?: string }): Promise<LibrarySnapshot> {
  let entries: LibraryCatalogEntry[] = [];
  let sourceLabel = options.sourceLabel ?? "";
  try {
    const catalog = await fetchCatalog();
    entries = catalog.entries;
    sourceLabel = catalog.sourceLabel;
  } catch (error) {
    appendDesktopLog("desktop.library", `内容库目录不可用：${(error as Error).message}`, "warn");
  }

  const ids = new Set<string>([...KNOWN_LIBRARIES.map((item) => item.id), ...entries.map((item) => item.id)]);
  const rows = [...ids].map((id) => buildRow(entries.find((entry) => entry.id === id) ?? null, id));
  publish({ ...snapshot, libraries: rows, lastCheckedAt: new Date().toISOString(), sourceLabel });

  if (options.autoUpdate) {
    for (const row of rows) {
      // 用户目录里有版本号却没有可用索引 = 早期坏包，顺手修好
      const brokenUserCopy =
        fs.existsSync(path.join(userLibraryDir(row.id), "version.txt")) &&
        !fs.existsSync(path.join(userLibraryDir(row.id), "current", "index.json"));
      if (row.origin === "none" && !brokenUserCopy) continue;
      if (!row.updateAvailable && !brokenUserCopy) continue;
      try {
        await installLibrary(row.id, options.appVersion);
        const { version, origin } = localState(row.id);
        patchRow(row.id, { installedVersion: version, origin, updateAvailable: false, message: `已更新到 ${version}` });
      } catch (error) {
        patchRow(row.id, { status: "error", message: (error as Error).message.slice(0, 120) });
      }
    }
    publish({ ...getLibrarySnapshot(), lastCheckedAt: new Date().toISOString() });
  }

  return getLibrarySnapshot();
}

/** 手动安装；返回最新快照由调用方广播。 */
export async function installLibraryWithState(id: string, appVersion: string): Promise<LibrarySnapshot> {
  patchRow(id, { status: "downloading", message: "正在下载…" });
  try {
    const result = await installLibrary(id, appVersion);
    const { version, origin } = localState(id);
    patchRow(id, {
      status: "idle",
      installedVersion: version,
      origin,
      updateAvailable: false,
      enabled: true,
      message: `已安装 v${result.version}`,
    });
  } catch (error) {
    patchRow(id, { status: "error", message: (error as Error).message.slice(0, 160) });
  }
  return getLibrarySnapshot();
}