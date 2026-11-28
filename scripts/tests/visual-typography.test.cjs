#!/usr/bin/env node
/**
 * 视觉规范守卫（docs/design/visual-spec.md）
 *
 * 目标：阻止各页面再次出现「标题字号/字体/对齐方式各不相同」的情况。
 * 规则：
 *  1. TSX 中 <h1>/<h2> 不允许使用 text-3xl 及以上字号；
 *  2. TSX 中标题不允许使用 font-serif；
 *  3. TSX 中 <h1> 不允许居中（text-center / justify-center）；
 *  4. CSS 中 h1/h2 选择器不允许指定衬线字族或 clamp 大字号（>1.6rem）。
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

if (failures.length) {
  console.error("视觉规范检查未通过：\n" + failures.map((item) => `- ${item}`).join("\n"));
  process.exit(1);
}
console.log("视觉规范检查通过：标题字号/字体/对齐均符合 docs/design/visual-spec.md");
