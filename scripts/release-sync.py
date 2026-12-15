#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
鲸喜AI写作 · 发布同步规则执行器
================================
每次打包出包后，必须跑一次本脚本，保证「三台服务器 + 官网 + 更新源」全部对齐。
用法：
    python scripts/release-sync.py              # 检查 + 自动补齐（推荐）
    python scripts/release-sync.py --check-only # 只检查，不改任何东西

检查项（缺一不可）：
  1. 本地 desktop/package.json 版本 == latest.yml 版本
  2. 四份站点页面 index.html / releases.html / roadmap.html / notice.json 版本一致
     （roadmap.html 曾长期漏检，导致线上挂着 0.6.3，务必别再从清单里漏掉）
  3. 三台服务器安装包存在且大小 == latest.yml 里的 size
  4. 公网入口 HTTP 抓回来的版本号 == 当前版本
  5. 站点源文件（_patch/site）不得残留旧日期（12 月 15 日）
"""
import os, sys, json, subprocess, time

try:
    import paramiko
except ImportError:
    print("[FATAL] 缺少 paramiko: pip install paramiko")
    sys.exit(2)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CAND_SITE_DIRS = [
    r"D:\AI小说-爆改\_patch\site",
    os.path.join(ROOT, "docs", "site"),
]
DIST_DIR = os.path.join(ROOT, "desktop", "build", "dist")
PASSWORD = "Aa20261019"
RELAY_IP = "8.160.174.123"   # 国内镜像，SSH 最稳，被限流时当跳板用

# 三台服务器：每台的「站点目录」和「安装包目录」各不相同，这是历史坑
HOSTS = {
    "官网 debiaoai.com": {
        "ip": "47.82.118.138",
        "site_dir": "/var/www/homeshow/whale",
        "dl_dir": "/var/www/downloads/whale",
        "public": ["https://debiaoai.com/whale/", "https://debiaoai.com/whale/releases.html",
                   "https://debiaoai.com/whale/roadmap.html"],
    },
    "国内镜像 8.160": {
        "ip": "8.160.174.123",
        "site_dir": "/var/www/homeshow/whale",
        "dl_dir": "/var/www/downloads/whale",
        "public": ["http://8.160.174.123/whale/"],
    },
    "香港 keygate": {
        "ip": "47.82.116.220",
        "site_dir": "/var/www/downloads/whale",   # 香港站页面和包同目录
        "dl_dir": "/var/www/downloads/whale",
        "public": ["https://keygate.de5.net/whale/releases.html"],
    },
}

STALE_MARKERS = ["12 月 15 日", "12月15日", "2026-12-15", "2026 年 12 月 15"]


def connect(ip):
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect(ip, username="root", password=PASSWORD, timeout=25,
              banner_timeout=40, auth_timeout=40)
    return c


def run(c, cmd, timeout=90):
    if isinstance(c, RelayConn):
        return relay_exec(c.ip, cmd, timeout)
    _, o, e = c.exec_command(cmd, timeout=timeout)
    return o.read().decode("utf-8", "ignore"), e.read().decode("utf-8", "ignore")


class RelayConn:
    """本机直连被限流时的替身：所有命令经国内镜像 ssh 到目标机执行。"""
    def __init__(self, ip):
        self.ip = ip

    def close(self):
        pass


def relay_exec(ip, cmd, timeout=120):
    c = connect(RELAY_IP)
    try:
        quoted = "'" + cmd.replace("'", "'\"'\"'") + "'"
        shell = ("sshpass -p '%s' ssh -o StrictHostKeyChecking=no -o ConnectTimeout=25 "
                 "root@%s %s" % (PASSWORD, ip, quoted))
        out, err = run(c, shell, timeout=timeout)
        return out, err
    finally:
        c.close()


def safe_connect(ip):
    """先直连；失败且不是中转机本身，就返回 RelayConn，让后续命令自动走中转。"""
    try:
        return connect(ip)
    except Exception:
        if ip == RELAY_IP:
            raise
        print(f"    [WARN] 直连 {ip} 失败，改经 {RELAY_IP} 中转")
        return RelayConn(ip)


def local_version():
    pkg = json.load(open(os.path.join(ROOT, "desktop", "package.json"), encoding="utf-8"))
    ver = pkg["version"]
    lym = os.path.join(DIST_DIR, "latest.yml")
    if not os.path.exists(lym):
        return ver, None, "latest.yml 不存在"
    txt = open(lym, encoding="utf-8").read()
    lver = None
    size = None
    for line in txt.splitlines():
        if line.startswith("version:"):
            lver = line.split(":", 1)[1].strip()
        if line.strip().startswith("size:"):
            size = int(line.split(":", 1)[1].strip())
            break
    return ver, {"version": lver, "size": size}, None


def site_dir():
    for d in CAND_SITE_DIRS:
        if os.path.exists(os.path.join(d, "index.html")):
            return d
    return None


def check_result(ok, label, detail=""):
    print(("  [OK]   " if ok else "  [FAIL] ") + label + (("  · " + detail) if detail else ""))
    return ok


def relay_push(ip, local_path, remote_path):
    """直连 SSH 被限流时，借国内镜像做跳板推送。返回 True/False。"""
    c = connect(RELAY_IP)
    try:
        sftp = c.open_sftp()
        tmp = "/tmp/relay-" + os.path.basename(local_path)
        sftp.put(local_path, tmp)
        sftp.close()
        cmd = (
            "sshpass -p '%s' ssh -o StrictHostKeyChecking=no -o ConnectTimeout=25 root@%s "
            "\"mkdir -p $(dirname %s)\" && "
            "sshpass -p '%s' scp -o StrictHostKeyChecking=no -o ConnectTimeout=25 %s root@%s:%s "
            "&& echo PUSH_OK"
            % (PASSWORD, ip, remote_path, PASSWORD, tmp, ip, remote_path)
        )
        out, _ = run(c, cmd, timeout=240)
        return "PUSH_OK" in out
    finally:
        c.close()


def ensure_host(name, cfg, ver, site_src, dist_dir):
    """把站点三文件 + latest.yml 推到一台机器，缺包就让它从国内镜像拉。幂等。"""
    print(f"\n  ── 补齐 {name} ({cfg['ip']})")
    ok = True
    stamp = time.strftime("%Y%m%d-%H%M%S")
    site_files = ("index.html", "releases.html", "roadmap.html", "notice.json")

    try:
        c = safe_connect(cfg["ip"])
    except Exception as e:
        print(f"    [ERR] 无法连接: {str(e)[:50]}")
        return False
    if isinstance(c, RelayConn):
        for f in site_files:
            src = os.path.join(site_src, f)
            if os.path.exists(src):
                print(("    [relay] " + f) if relay_push(cfg["ip"], src, f"{cfg['site_dir']}/{f}")
                      else ("    [ERR] " + f))
        lym0 = os.path.join(dist_dir, "latest.yml")
        if os.path.exists(lym0):
            print("    [relay] latest.yml" if relay_push(cfg["ip"], lym0, f"{cfg['dl_dir']}/latest.yml")
                  else "    [ERR] latest.yml")
        print("    [注] 中转模式不处理安装包，稍后重跑检查确认")
        return True

    try:
        sftp = c.open_sftp()
        run(c, f"cd {cfg['site_dir']} && mkdir -p .bak; for f in {' '.join(site_files)}; do cp -a $f .bak/$f-{stamp} 2>/dev/null; done; true")
        for f in site_files:
            src = os.path.join(site_src, f)
            dst = f"{cfg['site_dir']}/{f}"
            if not os.path.exists(src):
                print(f"    [skip] {f} 源文件不存在")
                continue
            try:
                sftp.put(src, dst)
                print(f"    [put] {f}")
            except Exception as e:
                print(f"    [ERR] {f}: {e}")
                ok = False
        lym = os.path.join(dist_dir, "latest.yml")
        if os.path.exists(lym):
            sftp.put(lym, f"{cfg['dl_dir']}/latest.yml")
            print("    [put] latest.yml")
        sftp.close()

        setup = f"Jingxi-AI-Writer-{ver}-setup-x64.exe"
        bmap = setup + ".blockmap"
        port = f"Jingxi-AI-Writer-{ver}-portable-x64.exe"
        out, _ = run(c, f"stat -c %s {cfg['dl_dir']}/{setup} 2>/dev/null || echo 0")
        have = int(out.strip() or 0)
        if have > 0:
            print(f"    [skip] 安装包已存在 {have:,} B")
        else:
            script = (
                f"cd {cfg['dl_dir']} && for f in {setup} {bmap} {port}; do "
                f"curl -f -sS -o \"$f.part\" \"http://8.160.174.123/whale/files/$f\" "
                f"&& mv \"$f.part\" \"$f\" && echo done $f; done"
            )
            cmd = f"nohup setsid sh -c '{script}' < /dev/null > /tmp/release-sync-dl.log 2>&1 & echo started"
            c.exec_command(cmd)
            print("    [pull] 已在服务器后台从国内镜像拉包（约 10~20 分钟，稍后重跑检查确认）")
    finally:
        c.close()
    return ok


def main():
    check_only = "--check-only" in sys.argv
    ver, meta, err = local_version()
    print("=" * 66)
    print("鲸喜AI写作 发布同步检查   目标版本:", ver, "  模式:", "只检查" if check_only else "检查+补齐")
    print("=" * 66)

    all_ok = True

    # 1 本地
    print("\n[1] 本地产物")
    all_ok &= check_result(meta is not None, "latest.yml 存在")
    if meta:
        all_ok &= check_result(meta["version"] == ver, "latest.yml 版本与 package.json 一致",
                               f'{meta["version"]} vs {ver}')
    need = [f"Jingxi-AI-Writer-{ver}-setup-x64.exe",
            f"Jingxi-AI-Writer-{ver}-portable-x64.exe",
            f"Jingxi-AI-Writer-{ver}-setup-x64.exe.blockmap"]
    for f in need:
        p = os.path.join(DIST_DIR, f)
        all_ok &= check_result(os.path.exists(p), "产物存在: " + f,
                               f"{os.path.getsize(p):,} B" if os.path.exists(p) else "缺失")

    sd = site_dir()
    print("\n[2] 站点源文件", sd or "(未找到)")
    if sd:
        idx = open(os.path.join(sd, "index.html"), encoding="utf-8").read()
        rel = open(os.path.join(sd, "releases.html"), encoding="utf-8").read()
        noti = open(os.path.join(sd, "notice.json"), encoding="utf-8").read()
        rmap_p = os.path.join(sd, "roadmap.html")
        rmap = open(rmap_p, encoding="utf-8").read() if os.path.exists(rmap_p) else ""
        all_ok &= check_result(f"v{ver}" in idx, "index.html 含 v" + ver)
        all_ok &= check_result(ver in rel, "releases.html 含 " + ver)
        all_ok &= check_result(ver in rmap, "roadmap.html 含 " + ver,
                               "" if ver in rmap else "路线图版本落后")
        all_ok &= check_result(ver in noti, "notice.json 含 " + ver)
        stale = [m for m in STALE_MARKERS if m in idx or m in rel or m in rmap]
        all_ok &= check_result(not stale, "无旧日期残留", ",".join(stale))
    else:
        all_ok = False

    # 3 远端
    print("\n[3] 三台服务器")
    for name, cfg in HOSTS.items():
        print(f"\n  ── {name} ({cfg['ip']})")
        try:
            c = safe_connect(cfg["ip"])
        except Exception as e:
            all_ok &= check_result(False, "SSH 连接", str(e)[:60])
            continue
        try:
            # 站点文件
            out, _ = run(c, f"head -c 80000 {cfg['site_dir']}/index.html 2>/dev/null | grep -o 'v{ver}' | head -1")
            all_ok &= check_result(f"v{ver}" in out, "index.html 是 " + ver)
            out, _ = run(c, f"grep -c '{ver}' {cfg['site_dir']}/releases.html 2>/dev/null || echo 0")
            all_ok &= check_result(out.strip() not in ("", "0"), "releases.html 含 " + ver)
            out, _ = run(c, f"grep -c '{ver}' {cfg['site_dir']}/roadmap.html 2>/dev/null || echo 0")
            all_ok &= check_result(out.strip() not in ("", "0"), "roadmap.html 含 " + ver)
            out, _ = run(c, f"grep -o '\"[0-9.]*\"' {cfg['site_dir']}/notice.json 2>/dev/null | head -3")
            all_ok &= check_result(ver in out, "notice.json 版本")
            # 安装包
            setup = f"Jingxi-AI-Writer-{ver}-setup-x64.exe"
            out, _ = run(c, f"stat -c %s {cfg['dl_dir']}/{setup} 2>/dev/null || echo 0")
            size = int(out.strip() or 0)
            exp = meta["size"] if meta and meta.get("size") else 0
            all_ok &= check_result(size > 0 and (exp == 0 or size == exp),
                                   "安装包 " + setup,
                                   f"{size:,} B" + (f" (应为 {exp:,})" if exp and size != exp else ""))
        finally:
            c.close()

    # 4 公网
    print("\n[4] 公网入口")
    for name, cfg in HOSTS.items():
        for url in cfg["public"]:
            try:
                r = subprocess.run(["curl", "-sL", "--max-time", "20", "-A", "Mozilla/5.0", url],
                                   capture_output=True, text=True, encoding="utf-8", errors="ignore")
                body = r.stdout or ""
                ok = (f"v{ver}" in body) or (ver in body)
                all_ok &= check_result(ok, url, "" if ok else f"len={len(body)}")
            except Exception as e:
                all_ok &= check_result(False, url, str(e)[:50])

    print("\n" + "=" * 66)
    if all_ok:
        print("结论：全部对齐，可以对外发布公告。")
        return 0

    if check_only:
        print("结论：存在未对齐项（上方 FAIL）。")
        print("下一步：跑 `pnpm run release:sync` 自动补齐，或双击「发布同步检查.bat」查看。")
        print("=" * 66)
        return 1

    print("结论：存在未对齐项，开始自动补齐…")
    print("=" * 66)
    if not sd:
        print("缺少站点源文件，无法补齐。")
        return 1
    for name, cfg in HOSTS.items():
        try:
            ensure_host(name, cfg, ver, sd, DIST_DIR)
        except Exception as e:
            print(f"  [ERR] {name}: {e}")

    print("\n补齐动作已下发。安装包下载在服务器后台进行，完成后重跑 `pnpm run release:check` 确认。")
    print("=" * 66)
    return 1


if __name__ == "__main__":
    sys.exit(main())