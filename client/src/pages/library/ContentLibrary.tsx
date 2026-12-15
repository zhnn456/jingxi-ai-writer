import { useMemo, useState } from "react";
import {
  CheckCircle2,
  CloudDownload,
  Database,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  checkContentLibraries,
  installContentLibrary,
  isContentLibraryAvailable,
  setContentLibraryEnabled,
  uninstallContentLibrary,
  useDesktopLibraries,
  type DesktopLibraryItem,
  type DesktopLibrarySnapshot,
} from "@/lib/desktop";

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function originLabel(row: DesktopLibraryItem): string {
  if (row.origin === "user") return "在线更新版";
  if (row.origin === "bundled") return "安装包内置";
  return "未安装";
}

export default function ContentLibrary() {
  const snapshot = useDesktopLibraries();
  const [pending, setPending] = useState<string | null>(null);
  const [hint, setHint] = useState<string>("");

  const available = isContentLibraryAvailable();
  const libraries = useMemo(() => snapshot.libraries, [snapshot.libraries]);

  const apply = (next: DesktopLibrarySnapshot | null) => {
    if (next && next.libraries.length >= 0) {
      // 状态由订阅推送，这里只负责给出结果提示
      return next;
    }
    return null;
  };

  const handleCheck = async () => {
    setPending("check");
    setHint("");
    try {
      const next = await checkContentLibraries();
      apply(next);
      setHint(next ? "已检查最新版本" : "当前环境不支持在线检查");
    } catch (error) {
      setHint(`检查失败：${(error as Error).message}`);
    } finally {
      setPending(null);
    }
  };

  const handleInstall = async (row: DesktopLibraryItem) => {
    setPending(row.id);
    setHint("");
    try {
      const next = await installContentLibrary(row.id);
      apply(next);
      const latest = next?.libraries.find((item) => item.id === row.id);
      setHint(latest?.status === "error" ? latest.message : `${row.name} 已就绪`);
    } catch (error) {
      setHint(`下载失败：${(error as Error).message}`);
    } finally {
      setPending(null);
    }
  };

  const handleUninstall = async (row: DesktopLibraryItem) => {
    setPending(row.id);
    setHint("");
    try {
      const next = await uninstallContentLibrary(row.id);
      apply(next);
      setHint(`${row.name} 已恢复到安装包内置版本`);
    } catch (error) {
      setHint(`操作失败：${(error as Error).message}`);
    } finally {
      setPending(null);
    }
  };

  const handleToggle = async (row: DesktopLibraryItem, enabled: boolean) => {
    setPending(row.id);
    try {
      await setContentLibraryEnabled(row.id, enabled);
      setHint(enabled ? `${row.name} 已启用，悬疑推理题材会引用` : `${row.name} 已停用，创作时不再引用`);
    } catch (error) {
      setHint(`操作失败：${(error as Error).message}`);
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-1 py-2">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Database className="h-5 w-5 text-primary" aria-hidden="true" />
            <h1 className="text-xl font-semibold tracking-tight">内容库</h1>
            <Badge variant="secondary" className="border-0 bg-primary/[0.08] font-normal text-primary">
              会员知识包
            </Badge>
          </div>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            下载后立刻生效，无需重装客户端。每次启动会自动检查更新，创作时按题材自动引用已启用的库。
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={handleCheck}
          disabled={!available || pending === "check"}
        >
          {pending === "check" ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          )}
          检查更新
        </Button>
      </header>

      {!available ? (
        <div className="rounded-3xl border border-border/40 bg-muted/20 px-5 py-6 text-sm text-muted-foreground">
          内容库的下载与更新需要桌面客户端。网页版可正常使用已随版本发布的内置知识库。
        </div>
      ) : null}

      {hint ? (
        <div className="rounded-2xl border border-border/40 bg-card/70 px-4 py-3 text-sm text-muted-foreground">
          {hint}
        </div>
      ) : null}

      {available && libraries.length === 0 ? (
        <div className="grid gap-4">
          {[0, 1].map((item) => (
            <div key={item} className="h-40 animate-pulse rounded-3xl bg-muted/25" />
          ))}
        </div>
      ) : null}

      <div className="grid gap-4">
        {libraries.map((row) => {
          const busy = pending === row.id;
          const size = formatBytes(row.bytes);
          const canToggle = row.origin !== "none";
          return (
            <article
              key={row.id}
              className="rounded-3xl border border-border/35 bg-card/70 p-5 transition-colors hover:border-border/60"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="text-base font-semibold tracking-tight">{row.name}</h2>
                    <Badge variant="secondary" className="border-0 bg-muted/60 font-normal">
                      {originLabel(row)}
                    </Badge>
                    {row.installedVersion ? (
                      <Badge variant="secondary" className="border-0 bg-muted/40 font-mono text-[11px]">
                        v{row.installedVersion}
                      </Badge>
                    ) : null}
                    {row.updateAvailable && row.availableVersion ? (
                      <Badge variant="secondary" className="border-0 bg-amber-500/10 font-normal text-amber-700">
                        可升级到 v{row.availableVersion}
                      </Badge>
                    ) : null}
                    {canToggle && row.enabled ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        创作中启用
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{row.description}</p>
                  {row.summary ? (
                    <p className="mt-1 text-xs text-muted-foreground/80">{row.summary}</p>
                  ) : null}
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      清单已验签
                    </span>
                    {size ? <span>约 {size}</span> : null}
                    {row.message ? <span>{row.message}</span> : null}
                  </div>
                </div>

                <div className="flex flex-none flex-col items-stretch gap-2 sm:items-end">
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground">启用</span>
                    <Switch
                      checked={row.enabled}
                      disabled={!canToggle || busy}
                      onCheckedChange={(next) => void handleToggle(row, next)}
                      aria-label={`${row.name} 启用开关`}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      className="gap-2"
                      onClick={() => void handleInstall(row)}
                      disabled={busy}
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <CloudDownload className="h-4 w-4" aria-hidden="true" />
                      )}
                      {row.origin === "none" ? "下载" : row.updateAvailable ? "更新" : "重新下载"}
                    </Button>
                    {row.origin === "user" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="gap-1.5 text-muted-foreground"
                        onClick={() => void handleUninstall(row)}
                        disabled={busy}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        移除
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {available && snapshot.lastCheckedAt ? (
        <p className="text-[11px] text-muted-foreground">
          上次检查：{new Date(snapshot.lastCheckedAt).toLocaleString()}
          {snapshot.sourceLabel ? ` · 来源 ${snapshot.sourceLabel}` : ""}
        </p>
      ) : null}
    </div>
  );
}