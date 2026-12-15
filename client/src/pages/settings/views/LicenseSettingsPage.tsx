import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, KeyRound, Lock, Sparkles, ShieldCheck } from "lucide-react";
import {
  activateLicense,
  upgradeLicense,
  getLicenseStatus,
  trialSendOtp,
  trialVerifyOtp,
  type LicenseStatus,
} from "@/api/license";
import { queryKeys } from "@/api/queryKeys";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { SettingsShell } from "../components/SettingsShell";

const EDITION_LABEL: Record<LicenseStatus["edition"], string> = {
  none: "未授权",
  trial: "试用版",
  standard: "标准版",
  premium: "专业版",
};

const PLAN_LABEL: Record<LicenseStatus["plan"], string> = {
  trial: "试用",
  standard: "标准版",
  premium: "专业版",
};

/** 与 授权服务 后台 /admin/plans 一致的 4 档定价（价格固化到后台，此处仅展示用）。 */
const PLANS = [
  { name: "试用版", price: "¥0", unit: "注册起 7 天", badge: "", desc: "邮箱注册即开始计时 · 7 天全功能，不限章节、不限生成次数", highlight: false },
  { name: "标准版 · 半年引流", price: "¥99", unit: "半年", badge: "", desc: "不限章节 + 修复/摘要/任务单/场景卡/写作公式", highlight: false },
  { name: "标准版 · 年付", price: "¥199", unit: "1 年", badge: "最受欢迎", desc: "不限章节 + 修复/摘要/任务单/场景卡/写作公式/高级反AI味", highlight: true },
  { name: "专业版 · 买断", price: "¥399", unit: "永久", badge: "", desc: "在标准版之上再加导演模式/作品分析/短剧漫画/市场雷达/创意中心", highlight: false },
];

// ---------------------------------------------------------------------------
// 应用内试用弹窗：输邮箱 → 收验证码 → 验证后自动激活，不跳浏览器
// ---------------------------------------------------------------------------
function TrialSignupDialog({
  open,
  onOpenChange,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [error, setError] = useState("");

  const sendMutation = useMutation({
    mutationFn: trialSendOtp,
    onSuccess: () => {
      setError("");
      setStep("code");
    },
    onError: (e) => setError(e instanceof Error ? e.message : "发送失败，请重试。"),
  });

  const verifyMutation = useMutation({
    mutationFn: () => trialVerifyOtp(email, code),
    onSuccess: () => {
      setError("");
      onOpenChange(false);
      setStep("email");
      setCode("");
      onSuccess();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "验证失败，请重试。"),
  });

  const handleClose = (v: boolean) => {
    if (!v) {
      setStep("email");
      setCode("");
      setError("");
    }
    onOpenChange(v);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>注册邮箱，领 7 天全功能</DialogTitle>
          <DialogDescription>
            {step === "email"
              ? "输入你的邮箱，我们会发送一个验证码。"
              : `验证码已发送到 ${email}，请查收并输入。`}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 py-2">
          {step === "email" ? (
            <>
              <Input
                type="email"
                placeholder="你的邮箱地址"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoFocus
              />
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button
                onClick={() => sendMutation.mutate(email)}
                disabled={!email.trim() || sendMutation.isPending}
              >
                {sendMutation.isPending ? "发送中..." : "发送验证码"}
              </Button>
            </>
          ) : (
            <>
              <Input
                placeholder="输入 6 位验证码"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoFocus
                maxLength={6}
              />
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setStep("email")} disabled={verifyMutation.isPending}>
                  返回
                </Button>
                <Button
                  className="flex-1"
                  onClick={() => verifyMutation.mutate()}
                  disabled={!code.trim() || verifyMutation.isPending}
                >
                  {verifyMutation.isPending ? "激活中..." : "验证并激活"}
                </Button>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StatusBlock({
  status,
  trialDialogOpen,
  onOpenTrialDialog,
}: {
  status: LicenseStatus;
  trialDialogOpen: boolean;
  onOpenTrialDialog: () => void;
}) {
  if (!status.activated) {
    // 公测免费期：不催激活，先把「现在全免费、什么时候结束」讲清楚。
    if (status.campaign?.active) {
      const endsAt = new Date(status.campaign.endsAt);
      return (
        <Card className="min-w-0 border-emerald-200 bg-emerald-50/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4" />公测免费期
            </CardTitle>
            <CardDescription>
              现在起到 {endsAt.toLocaleDateString()}，全部功能免费开放：不限章节、不限生成次数，也无需激活。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-3">
              <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800">
                {status.campaign.label}
              </span>
              <span className="text-sm text-muted-foreground">
                结束时间：{endsAt.toLocaleString()}
              </span>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              免费期结束后，未购买用户自动转为免费版：保留 1 部作品、累计可生成 3 章，已写内容随时修改、随时导出；也可以注册邮箱领 7 天全功能试用，或购买激活码长期使用。
            </p>
          </CardContent>
        </Card>
      );
    }

    return (
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><KeyRound className="h-4 w-4" />授权状态</CardTitle>
          <CardDescription>当前为免费版：1 部作品、累计 3 章。注册邮箱起 7 天全功能开放；到期未购买会自动转回免费版，已写内容不受影响。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={onOpenTrialDialog}>
              注册领取 7 天试用
            </Button>
            <span className="text-sm text-muted-foreground">
              输入邮箱 → 收验证码 → 自动激活，7 天从验证通过时开始计时
            </span>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            购买后把激活码（形如 KG-XXXX-XXXX-…）粘贴到下方并激活，即绑定当前这台电脑。
          </p>
        </CardContent>
      </Card>
    );
  }

  if (!status.bound) {
    return (
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><Lock className="h-4 w-4" />授权状态</CardTitle>
          <CardDescription>授权已绑定到其他设备。</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            当前这台电脑还未获得授权。请在这台电脑上输入你的激活码重新激活（一台电脑需一次激活）。
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><BadgeCheck className="h-4 w-4" />授权状态</CardTitle>
        <CardDescription>本机已激活，功能持续可用。</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{status.planName ?? EDITION_LABEL[status.edition]}</span>
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">{PLAN_LABEL[status.plan]}</span>
          <span className="text-muted-foreground">
            激活时间：{status.activatedAt ? new Date(status.activatedAt).toLocaleString() : "—"}
          </span>
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-3 border-b border-border/60 py-1.5">
            <dt className="text-muted-foreground">有效期</dt>
            <dd>
              {status.expiresAt
                ? (status.expired
                  ? <span className="text-destructive">已于 {new Date(status.expiresAt).toLocaleDateString()} 到期</span>
                  : `至 ${new Date(status.expiresAt).toLocaleDateString()}（剩 ${status.remainingDays} 天）`)
                : "永久（买断）"}
            </dd>
          </div>
          <div className="flex justify-between gap-3 border-b border-border/60 py-1.5">
            <dt className="text-muted-foreground">售价</dt>
            <dd>{status.price != null ? `¥ ${status.price}` : "—"}</dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

export default function LicenseSettingsPage() {
  const queryClient = useQueryClient();
  const [activateCode, setActivateCode] = useState("");
  const [result, setResult] = useState("");
  const [trialOpen, setTrialOpen] = useState(false);

  const statusQuery = useQuery({
    queryKey: queryKeys.settings.license,
    queryFn: getLicenseStatus,
  });
  const status = statusQuery.data?.data;

  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.settings.license });

  const activateMutation = useMutation({
    mutationFn: activateLicense,
    onSuccess: async (response) => {
      setResult(response.message ?? "激活成功。");
      setActivateCode("");
      await invalidate();
    },
    onError: (error) => {
      setResult(error instanceof Error ? error.message : "激活失败。");
    },
  });

  const upgradeMutation = useMutation({
    mutationFn: upgradeLicense,
    onSuccess: async (response) => {
      setResult(response.message ?? "已切换到新版授权。");
      setActivateCode("");
      await invalidate();
    },
    onError: (error) => {
      setResult(error instanceof Error ? error.message : "切换失败。");
    },
  });

  return (
    <SettingsShell title="授权与激活" description="查看授权状态，填入激活码完成激活；升级版本时用新激活码重新激活即可，无需重装。">
      {status ? <StatusBlock status={status} trialDialogOpen={trialOpen} onOpenTrialDialog={() => setTrialOpen(true)} /> : null}

      <TrialSignupDialog
        open={trialOpen}
        onOpenChange={setTrialOpen}
        onSuccess={() => { void invalidate(); }}
      />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><KeyRound className="h-4 w-4" />激活 / 更换激活码</CardTitle>
          <CardDescription>填入购买后收到的激活码（形如 KG-XXXX-XXXX-XXXX-XXXX），在线校验并绑定当前这台电脑。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Input
              value={activateCode}
              onChange={(event) => setActivateCode(event.target.value)}
              placeholder="粘贴激活码（KG-…）"
              className="sm:max-w-md"
            />
            <div className="flex shrink-0 gap-2">
              <Button
                onClick={() => activateMutation.mutate(activateCode.trim())}
                disabled={!activateCode.trim() || activateMutation.isPending}
              >
                {activateMutation.isPending ? "激活中..." : "激活"}
              </Button>
              <Button
                variant="outline"
                onClick={() => upgradeMutation.mutate(activateCode.trim())}
                disabled={!activateCode.trim() || upgradeMutation.isPending}
              >
                {upgradeMutation.isPending ? "切换中..." : "升级/换码"}
              </Button>
            </div>
          </div>
          {result ? <p className="mt-3 text-sm text-muted-foreground">{result}</p> : null}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><Sparkles className="h-4 w-4" />套餐与定价</CardTitle>
          <CardDescription>价格已固化在授权后台，此处仅供购买前了解档位与功能边界。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {PLANS.map((plan) => (
              <div
                key={plan.name}
                className={cn(
                  "relative rounded-xl border p-4",
                  plan.highlight ? "border-primary/60 bg-primary/5" : "border-border",
                )}
              >
                {plan.badge ? (
                  <span className="absolute -top-2 right-3 rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground">
                    {plan.badge}
                  </span>
                ) : null}
                <p className="text-sm font-medium">{plan.name}</p>
                <p className="mt-1 text-2xl font-semibold">{plan.price}<span className="ml-1 text-xs font-normal text-muted-foreground">{plan.unit}</span></p>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{plan.desc}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4" />说明</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>公测免费期至 12 月 20 日：期间全功能开放、不限章节，无需注册；结束后转为「注册送 7 天 + 免费版」模式。</li>
            <li>免费版：保留 1 部作品、累计可生成 3 章；阅读、修改、导出不受限，已有作品不会被删除。</li>
            <li>授权采用在线校验（授权服务 授权服务）：可随时吊销泄露的码、支持订阅到期、限制一台设备绑定数量。</li>
            <li>激活码与设备绑定；换设备后需在新设备上重新激活。</li>
            <li>试用版（注册起 7 天）全功能开放、不限章节不限次数；到期未购买会自动转为免费版。</li>
            <li>领取试用：在弹窗里填邮箱收验证码即可，一个邮箱只发一次，自动绑定本机。</li>
            <li>购买与获取激活码请通过官方下载页 / 客服联系卖家。</li>
          </ul>
        </CardContent>
      </Card>
    </SettingsShell>
  );
}
