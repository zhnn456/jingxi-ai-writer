import fs from "node:fs";
import path from "node:path";

/**
 * 内容库（可热更新知识包）· 目录解析
 *
 * 数据分三级，优先级从高到低：
 * 1. 用户目录 `%LOCALAPPDATA%/AI-Novel-Writing-Assistant-v2/libraries/<id>`（在线更新写入这里）
 * 2. 安装包内置 `resources/assets/libraries/<id>`（只读，出厂兜底；兼容旧的 `assets/<id>`）
 * 3. 开发态 `desktop/builder/assets/libraries/<id>`
 *
 * 这样热更新不会覆盖安装包文件：升级客户端时出厂内容被覆盖也不影响已下载版本，
 * 想「回滚到内置版」只要删掉用户目录里那一份即可。
 */

export type LibraryOrigin = "user" | "resources" | "development";

export interface LibraryLocation {
  root: string;
  origin: LibraryOrigin;
}

export interface LibraryUserConfig {
  enabled?: boolean;
}

/** 用户可写目录；纯服务端模式（无桌面壳）返回 null。 */
export function resolveUserLibrariesDir(): string | null {
  const explicit = process.env.AI_NOVEL_LIBRARIES_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const appData = process.env.AI_NOVEL_APP_DATA_DIR?.trim();
  if (appData) return path.join(path.resolve(appData), "libraries");
  return null;
}

function resourceBases(): string[] {
  const bases: string[] = [];
  const configured = process.env.AI_NOVEL_DESKTOP_RESOURCES_DIR?.trim();
  if (configured) bases.push(path.resolve(configured));
  if (process.cwd()) bases.push(process.cwd());
  return [...new Set(bases)];
}

export function libraryCandidates(libraryId: string): LibraryLocation[] {
  const list: LibraryLocation[] = [];
  const userDir = resolveUserLibrariesDir();
  if (userDir) {
    list.push({ root: path.join(userDir, libraryId), origin: "user" });
  }
  for (const base of resourceBases()) {
    list.push({ root: path.join(base, "assets", "libraries", libraryId), origin: "resources" });
    // 兼容 0.8.x 之前的布局：直接放在 assets/<id>
    list.push({ root: path.join(base, "assets", libraryId), origin: "resources" });
  }
  list.push({
    root: path.resolve(__dirname, "../../../../desktop/builder/assets/libraries", libraryId),
    origin: "development",
  });
  list.push({
    root: path.resolve(__dirname, "../../../../desktop/builder/assets", libraryId),
    origin: "development",
  });
  return list;
}

export function hasLibraryPayload(root: string): boolean {
  return (
    fs.existsSync(path.join(root, "current", "index.json")) ||
    fs.existsSync(path.join(root, ".bak", "index.json"))
  );
}

/** 找到第一个可用的库目录；全都没有返回 null。 */
export function resolveLibraryLocation(libraryId: string): LibraryLocation | null {
  for (const candidate of libraryCandidates(libraryId)) {
    if (hasLibraryPayload(candidate.root)) return candidate;
  }
  return null;
}

export function readLibraryVersion(root: string): string | null {
  try {
    const value = fs.readFileSync(path.join(root, "version.txt"), "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

/** 用户目录里的开关；未安装或没写过配置时视为启用。 */
export function isLibraryEnabled(libraryId: string): boolean {
  const userDir = resolveUserLibrariesDir();
  if (!userDir) return true;
  try {
    const raw = fs.readFileSync(path.join(userDir, libraryId, "config.json"), "utf8");
    const config = JSON.parse(raw) as LibraryUserConfig;
    return config?.enabled !== false;
  } catch {
    return true;
  }
}

export function readLibraryUserConfig(libraryId: string): LibraryUserConfig {
  const userDir = resolveUserLibrariesDir();
  if (!userDir) return {};
  try {
    const raw = fs.readFileSync(path.join(userDir, libraryId, "config.json"), "utf8");
    return (JSON.parse(raw) as LibraryUserConfig) ?? {};
  } catch {
    return {};
  }
}