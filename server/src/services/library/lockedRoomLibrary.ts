import fs from "node:fs";
import path from "node:path";

import { isLibraryEnabled, resolveLibraryLocation } from "./libraryRegistry";

/**
 * 密室诡计样本库 · 只读加载器
 *
 * 数据来源三级（见 libraryRegistry）：
 * 1. 用户目录 `libraries/locked-room/current/index.json`（在线更新写入）
 * 2. 安装包内置 `resources/assets/libraries/locked-room/current/index.json`
 * 3. 开发态 `desktop/builder/assets/libraries/locked-room`
 *
 * 只读，不写盘、不联网；读取失败一律降级为「无知识库」，
 * 绝不让创作链路因为样本库缺失而失败。
 */

const LIBRARY_ID = "locked-room";

export interface LockedRoomTechnique {
  id: string;
  family?: string;
  name?: string;
  coreAction?: string;
  props?: unknown;
  requirements?: unknown;
  detectionClues?: unknown;
  fairness?: string;
  difficulty?: string;
  caution?: string;
}

export interface LockedRoomIndex {
  library: string;
  version: string;
  generatedAt?: string;
  modules: {
    definition?: any;
    taxonomy?: any;
    techniques?: { techniques?: LockedRoomTechnique[]; combinationRules?: unknown; doNotUse?: unknown };
    cases?: any;
    motives?: any;
    craft?: any;
  };
  hash?: string;
}

export interface LockedRoomSnapshot {
  source: "user" | "resources" | "development" | "missing";
  root: string | null;
  version: string | null;
  index: LockedRoomIndex | null;
  enabled: boolean;
}

export function resolveLockedRoomRoot(): { root: string; source: LockedRoomSnapshot["source"] } | null {
  const located = resolveLibraryLocation(LIBRARY_ID);
  if (!located) return null;
  return { root: located.root, source: located.origin };
}

let cache: LockedRoomSnapshot | null = null;
let cacheStamp = "";

/** 内容库在客户端下载/启停后会换目录或改 mtime，据此让缓存自然失效。 */
function currentStamp(): string {
  const located = resolveLockedRoomRoot();
  if (!located) return "missing";
  const parts: string[] = [located.root, String(isLibraryEnabled(LIBRARY_ID))];
  for (const dir of ["current", ".bak"]) {
    try {
      const stat = fs.statSync(path.join(located.root, dir, "index.json"));
      parts.push(`${dir}:${stat.mtimeMs}:${stat.size}`);
    } catch {
      parts.push(`${dir}:-`);
    }
  }
  return parts.join("|");
}

/** current 被写坏、或热更新只完成一半时，退到 .bak，保证创作链路不白屏。 */
function readIndexFrom(root: string): { index: LockedRoomIndex; dir: "current" | ".bak" } | null {
  for (const dir of ["current", ".bak"] as const) {
    const file = path.join(root, dir, "index.json");
    try {
      const raw = fs.readFileSync(file, "utf8");
      const index = JSON.parse(raw) as LockedRoomIndex;
      if (!index || typeof index.version !== "string") continue;
      return { index, dir };
    } catch {
      continue;
    }
  }
  return null;
}

export function loadLockedRoomLibrary(options: { force?: boolean } = {}): LockedRoomSnapshot {
  const stamp = options.force ? "" : currentStamp();
  if (cache && !options.force && stamp === cacheStamp) return cache;
  const located = resolveLockedRoomRoot();
  if (!located) {
    cache = { source: "missing", root: null, version: null, index: null, enabled: true };
    cacheStamp = currentStamp();
    return cache;
  }
  const loaded = readIndexFrom(located.root);
  if (!loaded) {
    console.warn("[locked-room] 样本库读取失败（current 与 .bak 均不可用），按缺失处理");
    cache = { source: "missing", root: null, version: null, index: null, enabled: true };
    cacheStamp = currentStamp();
    return cache;
  }
  cache = {
    source: located.source,
    root: located.root,
    version: loaded.index.version ?? null,
    index: loaded.index,
    enabled: isLibraryEnabled(LIBRARY_ID),
  };
  cacheStamp = currentStamp();
  if (loaded.dir !== "current") {
    console.warn("[locked-room] current 不可用，已回落到 .bak");
  }
  return cache;
}

export function listLockedRoomTechniques(): LockedRoomTechnique[] {
  return loadLockedRoomLibrary().index?.modules.techniques?.techniques ?? [];
}

export function findLockedRoomTechnique(id: string): LockedRoomTechnique | null {
  return listLockedRoomTechniques().find((item) => item.id === id) ?? null;
}

/** 仅保留铁律级约束，其他的当作可选建议，避免提示词过长稀释指令。 */
function collectIronRules(definition: any): string[] {
  const rules = Array.isArray(definition?.fairnessRules) ? definition.fairnessRules : [];
  return rules
    .filter((rule: any) => rule?.level === "铁律")
    .map((rule: any) => `${rule.id} ${rule.rule}`)
    .slice(0, 6);
}

/**
 * 生成可拼进系统提示词的 2–3KB 文本块。
 * 样本库缺失时返回空串，调用方无需分支判断。
 */
export function buildLockedRoomPromptBlock(): string {
  const snapshot = loadLockedRoomLibrary();
  const modules = snapshot.index?.modules;
  if (!modules) return "";

  const def = modules.definition ?? {};
  const oneLine = def?.definition?.oneLine ?? "";
  const coreQuestion = def?.definition?.coreQuestion ?? "";
  const questions = Array.isArray(def?.fiveDiagnosticQuestions)
    ? def.fiveDiagnosticQuestions.map((item: any, i: number) => `${i + 1}. ${typeof item === "string" ? item : item?.question ?? ""}`)
    : [];
  const ironRules = collectIronRules(def);

  const selector = Array.isArray(modules.taxonomy?.quickSelector)
    ? modules.taxonomy.quickSelector
        .slice(0, 4)
        .map((row: any) => `- ${row.want} → ${Array.isArray(row.pick) ? row.pick.join("、") : row.pick}`)
    : [];

  const injection = Array.isArray(modules.craft?.promptInjection?.blocks)
    ? modules.craft.promptInjection.blocks.map((block: any) => `${block.id} ${block.name}：${block.text}`)
    : [];

  const techniques = listLockedRoomTechniques();
  const techniqueNames = techniques
    .slice(0, 18)
    .map((item) => `${item.id} ${item.name ?? ""}`)
    .join("；");

  const lines: string[] = [
    "【密室诡计样本库】",
    oneLine ? `定义：${oneLine}` : "",
    coreQuestion ? `核心追问：${coreQuestion}` : "",
  ];
  if (ironRules.length) lines.push(`铁律：\n${ironRules.map((rule) => `- ${rule}`).join("\n")}`);
  if (questions.length) lines.push(`五项诊断：\n${questions.join("\n")}`);
  if (selector.length) lines.push(`按需求选型：\n${selector.join("\n")}`);
  if (techniqueNames) lines.push(`可用手法编号（引用时写编号）：${techniqueNames}`);
  if (injection.length) lines.push(`产出要求：\n${injection.join("\n")}`);
  lines.push(`（样本库版本 ${snapshot.version ?? "unknown"}，来源 ${snapshot.source}；以上为约束，不得凭空发明手法。）`);

  return lines.filter(Boolean).join("\n");
}

const MYSTERY_GENRE_KEYWORDS = [
  "悬疑",
  "推理",
  "侦探",
  "探案",
  "密室",
  "犯罪",
  "惊悚",
  "诡计",
  "mystery",
  "detective",
  "crime",
  "thriller",
];

/** 只有推理/悬疑类题材才注入，避免给言情、玄幻平白增加 2–3KB 约束。 */
export function isLockedRoomGenre(
  genre?: { name?: string | null; description?: string | null; template?: string | null } | null,
): boolean {
  if (!genre) return false;
  const text = [genre.name, genre.description, genre.template]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLowerCase();
  if (!text) return false;
  return MYSTERY_GENRE_KEYWORDS.some((keyword) => text.includes(keyword.toLowerCase()));
}

/** 题材命中时返回注入块，否则返回空串；调用方直接拼进创作底座即可。 */
export function buildLockedRoomProductionBlock(
  genre?: { name?: string | null; description?: string | null; template?: string | null } | null,
): string {
  if (!isLockedRoomGenre(genre)) return "";
  // 用户在内容库里停用后，不再往提示词里塞这套约束
  const snapshot = loadLockedRoomLibrary();
  if (!snapshot.enabled) return "";
  return buildLockedRoomPromptBlock();
}
