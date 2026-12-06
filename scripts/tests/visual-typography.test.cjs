#!/usr/bin/env node
/**
 * 视觉规范守卫（docs/design/visual-spec.md）
 *
 * 目标：阻止各页面再次出现「标题字号/字体/对齐方式各不相同」的情况。
 * 规则：
 *  1. TSX 中 <h1>/<h2> 不允许使用 text-3xl 及以上字号；
 *  2. TSX 中标题不允许使用 font-serif；
 *  3. TSX 中 <h1> 不允许居中（text-center / justify-center）；
 *  4. CSS 中 h1/h2 选择器不允许指定衬线字族或 clamp 大字号（>1.6rem）；
 *  5. PageHeader 必须保留「图标必填 + 主标一行 + 副标一行」的死区域实现；
 *  6. 页面文件里不允许再手写页面级 <h1 className=...>（必须走 PageHeader）。
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");
const clientSrc = path.join(root, "client", "src");

const failures = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(tsx|css)$/.test(entry.name)) check(full);
  }
}

function rel(file) {
  return path.relative(root, file).replace(/\\/g, "/");
}

function check(file) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const isCss = file.endsWith(".css");

  lines.forEach((line, index) => {
    const at = `${rel(file)}:${index + 1}`;
    if (!isCss) {
      const heading = line.match(/<h([12])\b[^>]*className="([^"]*)"/);
      if (heading) {
        const cls = heading[2];
        if (/\btext-(3xl|4xl|5xl|6xl)\b/.test(cls)) {
          failures.push(`${at} 标题字号超过 2xl：${line.trim()}`);
        }
        if (/\bfont-serif\b/.test(cls)) {
          failures.push(`${at} 标题使用了衬线字体：${line.trim()}`);
        }
        if (heading[1] === "1" && /\b(text-center|justify-center)\b/.test(cls)) {
          failures.push(`${at} 页面标题被居中：${line.trim()}`);
        }
      }
      if (/font-serif/.test(line)) {
        failures.push(`${at} 使用了 font-serif（标题与正文统一无衬线）：${line.trim()}`);
      }
      return;
    }

    if (/^\s*[^{]*\bh[12]\b[^{]*\{/.test(line)) {
      if (/(?<!sans-)\bserif\b|Songti|SimSun|Georgia/i.test(line)) {
        failures.push(`${at} CSS 标题选择器指定了衬线字体：${line.trim()}`);
      }
      const clampMatch = line.match(/font:\s*[^;]*?\b(\d+(?:\.\d+)?)rem/);
      const sizeMatch = line.match(/font-size:\s*(\d+(?:\.\d+)?)rem/);
      const rem = Number(clampMatch?.[1] ?? sizeMatch?.[1] ?? 0);
      if (rem > 1.6) {
        failures.push(`${at} CSS 标题字号超过 1.5rem（24px）：${line.trim()}`);
      }
    }
  });
}

walk(clientSrc);

// 规则 5：PageHeader 两行死区域 + 图标必填
const pageHeaderFile = path.join(clientSrc, "components", "layout", "PageHeader.tsx");
if (!fs.existsSync(pageHeaderFile)) {
  failures.push("缺少统一页面头组件：client/src/components/layout/PageHeader.tsx");
} else {
  const header = fs.readFileSync(pageHeaderFile, "utf8");
  const required = [
    [/icon:\s*LucideIcon;/, "PageHeader 的 icon 必须是必填参数（icon: LucideIcon）"],
    [/<h1[^>]*\bh-8\b[^>]*\bleading-8\b/, "主标必须是固定单行高度（h-8 leading-8）"],
    [/<p[^>]*\bh-5\b[^>]*\bleading-5\b/, "副标必须是固定单行高度（h-5 leading-5）"],
    [/\\u00A0/, "副标缺省时必须用不换行空格占位，保证高度一致"],
  ];
  for (const [pattern, message] of required) {
    if (!pattern.test(header)) failures.push(`client/src/components/layout/PageHeader.tsx ${message}`);
  }
  if (/\bh-4\b[^>]*text-xs/.test(header)) {
    failures.push("client/src/components/layout/PageHeader.tsx 标题区不得再渲染面包屑第三行");
  }
}

// 规则 6：业务页面禁止手写页面级大标题（必须走 PageHeader）
// 例外：详情页/沉浸式引导页/错误页——标题是实体名或单句引导，随各自壳层布局，不套页面头。
const allowedH1File = "client/src/components/layout/PageHeader.tsx";
const h1Allowlist = new Set([
  "client/src/pages/comic/ComicProjectPage.tsx",
  "client/src/pages/creationStudio/CreationStudioPage.tsx",
  "client/src/pages/drama/DramaProjectPage.tsx",
  "client/src/pages/help/HelpPage.tsx",
  "client/src/pages/home/components/HomeNextActionPanel.tsx",
  "client/src/pages/novels/autoDirector/AutoDirectorCreatePage.tsx",
  "client/src/pages/novels/autoDirector/StageIdea.tsx",
  "client/src/pages/novels/components/list/NovelListHeader.tsx",
  "client/src/pages/novels/components/directorWorkspace/handoff/NovelProductionExperienceHandoff.tsx",
  "client/src/pages/novels/NovelCreate.tsx",
  "client/src/pages/novels/NovelPreview.tsx",
  "client/src/pages/novels/simpleCreation/SimpleNovelShelfPage.tsx",
  "client/src/pages/outlines/openBook/OutlineOpenBookPage.tsx",
  "client/src/pages/outlines/OutlineWorkspacePage.tsx",
  "client/src/pages/shortStory/ShortStoryStudioPage.tsx",
  "client/src/pages/worlds/WorldWorkspace.tsx",
]);
const pageDirs = ["pages"];
for (const dirName of pageDirs) {
  const dir = path.join(clientSrc, dirName);
  if (!fs.existsSync(dir)) continue;
  (function scan(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) scan(full);
      else if (entry.name.endsWith(".tsx")) {
        const text = fs.readFileSync(full, "utf8");
        // 只约束「页面标题级」的大标题（text-2xl 及以上）；移动端/侧栏内的小号 h1 不在本规则范围
        const pageTitleH1 = /<h1\b[^>]*className="[^"]*\btext-(2xl|3xl|4xl)\b/;
        if (pageTitleH1.test(text) && rel(full) !== allowedH1File && !h1Allowlist.has(rel(full))) {
          failures.push(`${rel(full)} 手写了页面级大标题 <h1>，必须改用 PageHeader 组件`);
        }
      }
    }
  })(dir);
}

if (failures.length) {
  console.error("视觉规范检查未通过：\n" + failures.map((item) => `- ${item}`).join("\n"));
  process.exit(1);
}
console.log("视觉规范检查通过：标题字号/字体/对齐均符合 docs/design/visual-spec.md");
