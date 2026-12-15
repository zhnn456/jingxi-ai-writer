import { commitLocalProgress, noteServerTime, readRuntimeState } from "./stateStore";

/**
 * 公测免费期（活动窗口）。
 *
 * 口径：活动期内所有用户全功能、不限章节、无需激活；活动结束后未激活用户
 * 自动回落到「全账号累计 3 章」的限免模式，已写内容不受影响。
 *
 * 时间必须可信，否则用户把系统时间调回活动期内就能白嫖：
 *  - 优先使用 Keygate 返回的 HTTP Date（noteServerTime 会把它记进运行状态）；
 *  - 取不到网络时用本机时间与历史最大时间 seen 的较大值，seen 只增不减；
 *  - 因此「把时钟拨回去」只会得到 seen，也就是活动已经结束的真实结论。
 */

export const CAMPAIGN_ID = "public-beta-2026-12";

/** 默认活动窗口：2026-11-15 00:00 ~ 2026-12-20 23:59:59（北京时间）。 */
const DEFAULT_START = "2026-11-15T00:00:00+08:00";
const DEFAULT_END = "2026-12-20T23:59:59+08:00";

const DAY_MS = 86_400_000;
/** 每 30 分钟最多对一次表，避免每次打开界面都打授权服务器。 */
const SYNC_INTERVAL_MS = 30 * 60 * 1000;
const SYNC_TIMEOUT_MS = 2_500;

function parseTime(value: string | undefined, fallback: string): number {
  const raw = (value ?? "").trim() || fallback;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : Date.parse(fallback);
}

/** 活动窗口；支持环境变量覆盖，延长/缩短活动不需要重新发版。 */
export function campaignWindow(): { startsAt: number; endsAt: number } {
  return {
    startsAt: parseTime(process.env.FREE_CAMPAIGN_START, DEFAULT_START),
    endsAt: parseTime(process.env.FREE_CAMPAIGN_END, DEFAULT_END),
  };
}

export interface CampaignState {
  id: string;
  /** 当前是否处于活动窗口内。 */
  active: boolean;
  startsAt: string;
  endsAt: string;
  /** 活动剩余天数（向上取整）；未开始或已结束为 0。 */
  daysLeft: number;
  /** 界面直接可用的短文案。 */
  label: string;
  /** 本次判定采用的可信时间（ISO），仅用于排查。 */
  now: string;
}

/**
 * 可信当前时间：本机时间与「历史见过的最大时间」取较大值。
 * 系统时间被往回拨时不会倒退，活动窗口因此不会被延长。
 */
export function trustedNowMs(nowMs: number = Date.now()): number {
  const seen = readRuntimeState()?.seen ?? 0;
  return seen > nowMs ? seen : nowMs;
}

export function evaluateCampaign(nowMs: number = trustedNowMs()): CampaignState {
  const { startsAt, endsAt } = campaignWindow();
  const active = nowMs >= startsAt && nowMs <= endsAt;
  // 按「整天」展示：12/06 看到的是剩 9 天，最后一天显示剩 1 天，不会出现剩 0 天。
  const daysLeft = active ? Math.max(1, Math.floor((endsAt - nowMs) / DAY_MS)) : 0;
  const label = active
    ? `公测免费期 · 剩 ${daysLeft} 天`
    : nowMs < startsAt
      ? "公测免费期未开始"
      : "公测免费期已结束";
  return {
    id: CAMPAIGN_ID,
    active,
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
    daysLeft,
    label,
    now: new Date(nowMs).toISOString(),
  };
}

/** 把本机时间推进到运行状态里（每台机器每天最多前进 24 小时，见 stateStore）。 */
export function noteLocalProgress(): void {
  commitLocalProgress(readRuntimeState());
}

let lastAttemptAt = 0;
let inflight: Promise<void> | null = null;

/**
 * 与授权服务器对一次时，校准活动窗口的判定基准。
 * 失败（断网/超时）不抛错：继续用本机单调时间，活动期照常生效。
 */
export async function syncTrustedClock(healthUrl: string, force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastAttemptAt < SYNC_INTERVAL_MS) return;
  if (inflight) return inflight;
  lastAttemptAt = now;
  inflight = (async () => {
    try {
      const res = await fetch(healthUrl, {
        method: "GET",
        headers: { "cache-control": "no-cache" },
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      const dateMs = Date.parse(res.headers.get("date") ?? "");
      if (Number.isFinite(dateMs)) {
        noteServerTime(dateMs, readRuntimeState());
      }
    } catch {
      // 离线：保持本机时间 + 历史最大值，不阻断任何功能。
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}