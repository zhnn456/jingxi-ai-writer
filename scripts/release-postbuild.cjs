/**
 * 打包后置检查：确保「网页信息」不会落后于安装包。
 *
 * 规则：任何一次 dist:desktop 出包之后，必须让三台服务器的站点与安装包
 * 都对齐到当前版本，否则对外公告就是错的（历史事故：官网还挂着 0.8.3）。
 *
 * 本脚本只做「体检 + 提示」，永远不阻断打包（打包成功不等于发布完成）。
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "desktop", "package.json"), "utf8"));
const ver = pkg.version;

const line = "=".repeat(68);
console.log("\n" + line);
console.log(`打包完成：v${ver}`);
console.log("下一步必须做（否则官网会继续挂着旧版本）：");
console.log(`  1. 更新站点文案：D:\\AI小说-爆改\\_patch\\site 下的 index.html / releases.html / notice.json`);
console.log(`  2. 跑同步体检：pnpm run release:check   （或双击项目根目录的「发布同步检查.bat」）`);
console.log(`  3. 体检全绿之后，才发公告 / 通知用户更新`);
console.log(line + "\n");

const hasPython = spawnSync("python", ["--version"], { encoding: "utf8" }).status === 0;
if (!hasPython) {
  console.log("[提示] 未检测到 python，跳过自动体检。请手动双击「发布同步检查.bat」或联系助手处理。\n");
  process.exit(0);
}

const r = spawnSync("python", [path.join(root, "scripts", "release-sync.py"), "--check-only"], {
  encoding: "utf8",
  cwd: root,
});
process.stdout.write(r.stdout || "");
if (r.stderr) process.stderr.write(r.stderr);

console.log("\n[规则] 上面出现任何 [FAIL]，说明网页/安装包还没对齐，不要对外发布。\n");
process.exit(0);