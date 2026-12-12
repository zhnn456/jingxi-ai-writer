import fs from "node:fs";
import path from "node:path";

import { isLibraryEnabled, libraryCandidates, hasLibraryPayload } from "./libraryRegistry";
import { isLockedRoomGenre } from "./lockedRoomLibrary";

/**
 * 内容包（内容库）· 通用提示词注入
 *
 * 与 lockedRoomLibrary 的区别：那边是密室诡计库的专用读取器（按定义/手法/案例的固定结构解析），
 * 这边是 pack-lib 打包器的通用格式——manifest + index.json，modules 下每个模块一个数组。
 *
 * 目的：让「痕迹检验」这类新模块（含 examine 检验方法字段）真正进入写作链路，
 * 而不是只在内容库页面里躺着。
 *
 * 只读、不联网；读不到就当没装，绝不让创作链路报错。
 */

interface PackIndex {
  library?: string;
  version?: string;
  hash?: string;
  modules?: Record<string, Record<string, unknown>>;
}

interface LoadedPack {
  id: string;
  root: string;
  index: PackIndex;
  enabled: boolean;
}

interface SectionSpec {
  module: string;
  title: string;
  limit: number;
  /** 第一个字段作为条目标题，其余按顺序拼成「标签：值」 */
  fields: string[];
  /** even：按顺序均匀抽样，保证覆盖不同子类；不填则从头部取 */
  sampling?: "even";
}

interface PackSpec {
  id: string;
  label: string;
  /** 拼进提示词的总字数上限，超过就截断，避免稀释其它指令 */
  budget: number;
  intro: string;
  sections: SectionSpec[];
  rules: string[];
}

const FIELD_LABELS: Record<string, string> = {
  name: "名",
  table: "量表",
  note: "注意",
  source: "来源",
  examine: "检验",
  reading: "能推出",
  limit: "不成立",
  craftUse: "写作用法",
  misreadRisk: "别写错",
  scene: "场景",
  formation: "形成",
  condition: "成立条件",
  failMode: "失败点",
  rule: "规则",
  detail: "说明",
  structure: "结构",
  borrowPoint: "可借点",
  risk: "风险",
  traits: "特征",
  years: "年代",
};

/**
 * 哪些包注入、按什么顺序注入、每个包给多少预算。
 * 新增包只要在这里加一条，不需要改调用方。
 */
const PACK_SPECS: PackSpec[] = [
  {
    id: "traces",
    label: "痕迹检验库",
    budget: 1800,
    intro: "写现场痕迹前先查这张表：每条痕迹都要能被具体检验方法支撑，推算必须给误差范围。",
    sections: [
      { module: "metrics", title: "检验量表（直接套用，注明误差）", limit: 7, fields: ["name", "table", "note"] },
      { module: "footprints", title: "足迹与地面（含检验方法）", limit: 9, fields: ["name", "examine", "reading", "limit"], sampling: "even" },
    ],
    rules: [
      "写到足迹必须先声明类型（赤足长/赤足足迹长/行走足迹长/穿鞋足迹长），四类系数不同，张冠李戴会差 3–8 厘米。",
      "任何推算都要写成区间并带“±”，禁止写“精确身高一米七二”这种绝对数字。",
      "单项痕迹不得直接定人；至少身高、步长、步宽、步角、磨损五项互相印证才能说“倾向同一人”。",
      "不要写出物理上不可能的现场：干净硬地没有压痕、雪地足迹必被融扩、地毯不留赤足印。",
    ],
  },
  {
    id: "classic-detective",
    label: "古典推理案例库",
    budget: 1200,
    intro: "借结构，不借解答。以下母题与避坑规则用于选型与自查。",
    sections: [
      { module: "motifs", title: "可复用母题", limit: 6, fields: ["name", "condition", "failMode"] },
      { module: "pitfalls", title: "避坑规则", limit: 5, fields: ["rule"] },
    ],
    rules: [
      "不得把某部作品的解答直接搬进正文；同一手法换介质可以，换名字、照抄机关组合不可以。",
      "年代技术要过关：1980 年前没有 DNA 快速比对与手机定位。",
      "现代题材必须先解决监控与手机，否则读者第一句就是“调监控”。",
    ],
  },
];

const cache = new Map<string, { stamp: string; pack: LoadedPack | null }>();

function readIndexFrom(root: string): PackIndex | null {
  for (const dir of ["current", ".bak"] as const) {
    try {
      const raw = fs.readFileSync(path.join(root, dir, "index.json"), "utf8");
      const parsed = JSON.parse(raw) as PackIndex;
      if (parsed && typeof parsed.version === "string" && parsed.modules) return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

function stampOf(root: string): string {
  const parts: string[] = [root];
  for (const dir of ["current", ".bak"]) {
    try {
      const stat = fs.statSync(path.join(root, dir, "index.json"));
      parts.push(`${dir}:${stat.mtimeMs}:${stat.size}`);
    } catch {
      parts.push(`${dir}:-`);
    }
  }
  return parts.join("|");
}

function loadPack(id: string): LoadedPack | null {
  const located = libraryCandidates(id).find((candidate) => hasLibraryPayload(candidate.root));
  if (!located) return null;
  const stamp = `${stampOf(located.root)}|${isLibraryEnabled(id)}`;
  const hit = cache.get(id);
  if (hit && hit.stamp === stamp) return hit.pack;
  const index = readIndexFrom(located.root);
  const pack: LoadedPack | null = index
    ? { id, root: located.root, index, enabled: isLibraryEnabled(id) }
    : null;
  cache.set(id, { stamp, pack });
  return pack;
}

/** 模块数组：modules.<module> 里第一个数组字段就是条目列表（pack-lib 的约定）。 */
function moduleItems(module: Record<string, unknown> | undefined): Array<Record<string, unknown>> {
  if (!module) return [];
  for (const value of Object.values(module)) {
    if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  }
  return [];
}

function clip(value: unknown, max = 90): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : Array.isArray(value) ? value.join("、") : String(value);
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function formatItem(item: Record<string, unknown>, fields: string[]): string {
  const [titleKey, ...rest] = fields;
  const id = item.id ? `${String(item.id)} ` : "";
  const title = clip(item[titleKey], 40);
  const body = rest
    .map((key) => {
      const value = clip(item[key]);
      if (!value) return "";
      return `${FIELD_LABELS[key] ?? key}：${value}`;
    })
    .filter(Boolean)
    .join("｜");
  return `- ${id}${title}${body ? `｜${body}` : ""}`;
}

/** 均匀抽样：头部优先会永远只注入前几条，覆盖不到后加的专业条目。 */
function sampleEvenly<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  const step = items.length / limit;
  return Array.from({ length: limit }, (_, i) => items[Math.floor(i * step)]).filter(Boolean);
}

function buildPackBlock(spec: PackSpec): string {
  const pack = loadPack(spec.id);
  if (!pack || !pack.enabled) return "";

  const counts: string[] = [];
  const sections: string[] = [];
  let used = 0;

  for (const section of spec.sections) {
    const items = moduleItems(pack.index.modules?.[section.module]);
    if (!items.length) continue;
    counts.push(`${section.module} ${items.length}`);
    const picked = section.sampling === "even" ? sampleEvenly(items, section.limit) : items.slice(0, section.limit);
    const lines: string[] = [];
    for (const item of picked) {
      const line = formatItem(item, section.fields);
      if (used + line.length > spec.budget) break;
      used += line.length;
      lines.push(line);
    }
    if (lines.length) sections.push(`· ${section.title}\n${lines.join("\n")}`);
  }

  if (!sections.length) return "";

  return [
    `【${spec.label} v${pack.index.version ?? "unknown"}】`,
    spec.intro,
    sections.join("\n"),
    `约束：\n${spec.rules.map((rule) => `- ${rule}`).join("\n")}`,
    `（${
      counts.length ? `已加载 ${counts.join(" / ")}；` : ""
    }以上条目为硬约束，不得凭空发明与包内不一致的方法。）`,
  ].join("\n");
}

/**
 * 题材命中推理/悬疑时，把已安装且启用的内容包拼成提示词块；否则返回空串。
 * 与密室诡计库各自独立：任一包未安装都不影响其它包。
 */
export function buildContentPackProductionBlocks(
  genre?: { name?: string | null; description?: string | null; template?: string | null } | null,
): string {
  if (!isLockedRoomGenre(genre)) return "";
  return PACK_SPECS.map((spec) => buildPackBlock(spec))
    .filter(Boolean)
    .join("\n\n");
}

/** 供内容库页面/调试接口使用：已安装内容包的注入概况。 */
export function describeContentPacks(): Array<{ id: string; label: string; version: string | null; enabled: boolean }> {
  return PACK_SPECS.map((spec) => {
    const pack = loadPack(spec.id);
    return {
      id: spec.id,
      label: spec.label,
      version: pack?.index.version ?? null,
      enabled: Boolean(pack?.enabled),
    };
  });
}