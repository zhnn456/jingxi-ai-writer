import { AppError } from "../../middleware/errorHandler";
import { getLicenseStatus, type LicenseStatus } from "./licenseService";
import { pullBookUsage, reportBookUsage } from "./bookUsageSync";
import { fetchBookTicket, invalidateBookTicket } from "./bookTicket";
import { isClientIntact } from "./integrity";
import { reportClientEvent } from "./clientEvent";
import {
  readBookUsage,
  readUsage,
  readUsedChapters as readUsedChaptersFromLedger,
  totalUsedChapters,
  writeUsage,
  type UsageState,
} from "./usageLedger";

/**
 * 授权权限（Entitlement）——决定「能写多少」，而不是「能不能用」。
 *
 * 设计口径（2026-12 起）：
 *  - 正式授权有效（activated 且未到期）：full，章节生成不限。
 *  - 注册邮箱起 7 天试用：由 授权服务 的 trialing 令牌判定，同样是 full。
 *  - 未激活 / 试用到期 / 已被服务端吊销：limited，基础功能全部保留
 *    （看稿、改稿、导出、素材库），但整个账号只允许 1 部作品、累计再生成 3 章。
 *  - 不因断网降级：令牌有效就按 full 处理，不做「离线判盗版」。
 *
 * 额度记账只记「受限模式下新生成的章节」，因此老用户到期时历史稿件不受影响。
 * 账本落在数据目录，重装后由服务端心跳对账（P2）纠正。
 */

export const LIMITED_CHAPTER_LIMIT = 3;
/** 受限用户最多保有的作品数；已达上限时不允许再新建（阅读、编辑、导出不受限）。 */
export const LIMITED_NOVEL_LIMIT = 1;

/** 当前是否全功能可用（公测免费期或有效授权/试用）。 */
export function isFullAccess(status: LicenseStatus): boolean {
  return Boolean(status.campaign?.active || isFullLicense(status));
}

/**
 * 仅用于自动化测试的授权旁路。
 *
 * 生效条件（必须同时满足，缺一即按正常授权判定）：
 *  1) 不在桌面成品内 —— 桌面 main.ts 会设置 AI_NOVEL_DESKTOP_RUNTIME，成品里该变量必然存在；
 *  2) 进程由 node --test 拉起 —— node 测试运行器会注入 NODE_TEST_CONTEXT。
 *
 * 因此用户在正常安装的桌面版里设置任何环境变量都无法命中此旁路；
 * 上游同步时新增的路由测试（无授权上下文）也才能跑通。
 */
export function isLicenseTestBypassEnabled(): boolean {
  if (process.env.AI_NOVEL_DESKTOP_RUNTIME?.trim()) return false;
  return Boolean(process.env.NODE_TEST_CONTEXT);
}

export type EntitlementMode = "full" | "limited";
export type EntitlementReason = "active" | "campaign" | "expired" | "inactive";

export interface LicenseEntitlement {
  mode: EntitlementMode;
  reason: EntitlementReason;
  /** 受限模式下（全账号累计）可生成章节上限；正式授权或公测免费期为 null（不限）。字段名为兼容旧接口保留。 */
  chapterLimitPerBook: number | null;
  /** 查询时指定的书；未指定则为 null。 */
  novelId: string | null;
  usedChapters: number | null;
  remainingChapters: number | null;
  planName: string | null;
  expiresAt: string | null;
  /** 是否有有效授权（活动期免费不代表已激活）。 */
  activated: boolean;
  /** 公测免费期状态，界面据此展示剩余天数。 */
  campaign: LicenseStatus["campaign"];
  /** 程序文件完整性校验失败（被改过）：界面据此提示，功能降级但不锁死。 */
  tampered: boolean;
}

/**
 * 受限模式下的额度拦截错误。带 code，前端据此展示「去激活」而不是普通报错。
 */
export class LicenseLimitError extends AppError {
  readonly code = "LICENSE_CHAPTER_LIMIT";

  constructor(message: string, details?: unknown) {
    super(message, 403, details);
  }
}

/** 受限用户新建作品超限（免费版只保留 1 部作品）。 */
export class LicenseNovelLimitError extends AppError {
  readonly code = "LICENSE_NOVEL_LIMIT";

  constructor(message: string) {
    super(message, 403);
  }
}

/** 受限模式下是否还能新建作品：已有作品数必须小于免费版上限。 */
export function canCreateNovel(mode: "full" | "limited", existingCount: number): boolean {
  return mode === "full" || existingCount < LIMITED_NOVEL_LIMIT;
}

function isFullLicense(status: LicenseStatus): boolean {
  // 令牌绑定本机、状态为 active/trialing、且未到期，才算正式授权。
  return status.activated && status.bound && !status.expired;
}

/** 供测试与其它模块复用的判定：令牌有效 = 不限章节。 */
export function isFullLicenseStatus(status: LicenseStatus): boolean {
  return isFullLicense(status);
}

/** 读取某本书在受限模式下已用掉的章数（没有记录返回 0）。 */
export function readUsedChapters(novelId: string): number {
  return readUsedChaptersFromLedger(novelId);
}

function resolveMode(status: LicenseStatus): {
  mode: EntitlementMode;
  reason: EntitlementReason;
  tampered: boolean;
} {
  // 程序文件被改过：一律按体验态走，不管本地授权看起来多"有效"。
  // 不退出、不锁死，只是把"不限章节"收回到全账号累计 3 章。
  if (!isClientIntact()) {
    return {
      mode: "limited",
      reason: status.expiresAt && status.expired ? "expired" : "inactive",
      tampered: true,
    };
  }
  // 公测免费期优先于授权：活动期内不要求激活，所有人都按 full 处理。
  // 完整性校验失败的情况已在上方拦掉，活动期不会变成破解版的免费通行证。
  if (status.campaign?.active) {
    return { mode: "full", reason: "campaign", tampered: false };
  }
  if (isFullLicense(status)) {
    return { mode: "full", reason: "active", tampered: false };
  }
  if (status.expiresAt && status.expired) {
    return { mode: "limited", reason: "expired", tampered: false };
  }
  return { mode: "limited", reason: "inactive", tampered: false };
}

/** 读取当前授权权限；传 novelId 时同时返回这本书的已用/剩余章数。 */
export async function getEntitlement(novelId?: string | null): Promise<LicenseEntitlement> {
  const status = await getLicenseStatus();
  // 自动化测试（node --test）没有授权上下文，按 full 放行，避免几千个上游用例被拦。
  const resolved = isLicenseTestBypassEnabled()
    ? { mode: "full" as const, reason: "active" as const, tampered: false }
    : resolveMode(status);
  const { mode, reason, tampered } = resolved;
  if (mode === "full") {
    return {
      mode,
      reason,
      chapterLimitPerBook: null,
      novelId: novelId ?? null,
      usedChapters: null,
      remainingChapters: null,
      planName: status.planName,
      expiresAt: status.expiresAt,
      activated: status.activated,
      campaign: status.campaign,
      tampered,
    };
  }
  if (!novelId) {
    return {
      mode,
      reason,
      chapterLimitPerBook: LIMITED_CHAPTER_LIMIT,
      novelId: null,
      usedChapters: null,
      remainingChapters: null,
      planName: status.planName,
      expiresAt: status.expiresAt,
      activated: status.activated,
      campaign: status.campaign,
      tampered,
    };
  }
  // 受限模式下先跟服务端对一次账，展示的是真实剩余章数（拉不到就用本地值）。
  if (novelId) {
    await pullBookUsage();
  }
  const total = totalUsedChapters(readUsage());
  return {
    mode,
    reason,
    chapterLimitPerBook: LIMITED_CHAPTER_LIMIT,
    novelId,
    usedChapters: total,
    remainingChapters: Math.max(0, LIMITED_CHAPTER_LIMIT - total),
    planName: status.planName,
    expiresAt: status.expiresAt,
    activated: status.activated,
    campaign: status.campaign,
    tampered,
  };
}

function messageForReason(reason: EntitlementReason): string {
  if (reason === "expired") {
    return `免费体验的 ${LIMITED_CHAPTER_LIMIT} 章已经用完，授权也已到期。购买后可继续生成，已写的章节仍可正常修改和导出。`;
  }
  return `免费体验的 ${LIMITED_CHAPTER_LIMIT} 章已经用完。购买后可继续生成，已写的章节仍可正常修改和导出。`;
}

/**
 * 开始一次章节生成：校验额度。
 *
 * 只有真正产出章节后才记 1 章（调用 commit），所以失败、取消、超时都不会白扣。
 * 校验前会先向服务端拉一次真实账本（最多等 3 秒，失败按本地值走），
 * 因此删数据目录重装、或手改本地账本，都拿不回新的 3 章。
 *
 * 返回的 refund 保留给兼容旧调用点：commit 之前调用它等于放弃本次占用（幂等）。
 */
export async function beginChapterGeneration(novelId: string): Promise<{
  commit: () => void;
  refund: () => void;
}> {
  if (isLicenseTestBypassEnabled()) {
    return { commit: () => undefined, refund: () => undefined };
  }
  const status = await getLicenseStatus();
  const intact = isClientIntact();
  // 活动期内不取章节票据：未激活用户的票据只会是 limited，不能让它把免费期拦掉。
  if (intact && (status.campaign?.active || isFullLicense(status))) {
    return { commit: () => undefined, refund: () => undefined };
  }
  if (!intact) {
    reportClientEvent("tamper", "程序文件哈希与发布清单不一致，已降级为体验模式");
  }
  await pullBookUsage();
  // 服务端票据：剩余章数只能由 授权服务 签出来。取不到票（断网/服务端故障）
  // 不拦人，按本地账本走 3 章兜底——「到期不锁死」的口径优先。
  const ticket = await fetchBookTicket(novelId);
  if (!ticket) {
    reportClientEvent("ticket", "获取章节票据失败，按本地账本兜底");
  }
  const ticketUsed = ticket && ticket.mode === "limited" ? ticket.used : undefined;
  // 票据说 full（试用中、已购买、公测期）：以服务端签出的结果为准放行，
  // 不再依赖本地缓存的授权状态，避免本地状态滞后把付费用户拦在 3 章上。
  if (ticket && (ticket.mode === "full" || ticket.remaining < 0)) {
    return { commit: () => undefined, refund: () => undefined };
  }
  if (ticket && ticket.mode === "limited" && ticket.remaining <= 0) {
    throw new LicenseLimitError(messageForReason(status.expiresAt && status.expired ? "expired" : "inactive"), {
      kind: "novelId",
      novelId,
    });
  }
  return beginChapterGenerationWithStatus(status, novelId, ticketUsed, intact);
}

/** 与 beginChapterGeneration 同逻辑，但由调用方提供授权状态（供测试与批处理复用）。 */
export function beginChapterGenerationWithStatus(
  status: LicenseStatus,
  novelId: string,
  serverUsed?: number,
  intact: boolean = true,
): { commit: () => void; refund: () => void } {
  if (intact && (status.campaign?.active || isFullLicense(status))) {
    return { commit: () => undefined, refund: () => undefined };
  }
  const reason: EntitlementReason = status.expiresAt && status.expired ? "expired" : "inactive";
  const state = readUsage();
  const usage = readBookUsage(state, novelId);
  const localTotal = totalUsedChapters(state);
  // 3 章是「全账号累计」：新书也算在同一个额度里，不能靠多开一本书续命。
  // 服务端票据（旧版按书返回 used）与本地总量取较大值，接上新版后两者口径一致。
  const used = typeof serverUsed === "number"
    ? Math.max(localTotal, usage.used, serverUsed)
    : localTotal;
  if (used >= LIMITED_CHAPTER_LIMIT) {
    throw new LicenseLimitError(messageForReason(reason), {
      kind: "novelId",
      novelId,
    });
  }
  let settled = false;
  return {
    commit: () => {
      if (settled) return;
      settled = true;
      const latest = readUsage();
      const entry = readBookUsage(latest, novelId);
      latest.books[novelId] = {
        used: entry.used + 1,
        updatedAt: new Date().toISOString(),
      };
      writeUsage(latest);
      // 下一章要重新取票，剩余章数已经变了。
      invalidateBookTicket();
      void reportBookUsage();
    },
    refund: () => {
      // 改了「成功后才记账」，失败路径本来就没扣，这里只需标记本次占用结束。
      settled = true;
    },
  };
}

/** 整本自动生成（导演 / 流水线）只在正式授权下开放。 */
export async function assertFullEntitlement(): Promise<void> {
  if (isLicenseTestBypassEnabled()) return;
  const status = await getLicenseStatus();
  if (isClientIntact() && (status.campaign?.active || isFullLicense(status))) {
    return;
  }
  if (!isClientIntact()) {
    reportClientEvent("tamper", "整本自动生成请求来自完整性校验失败的客户端");
  }
  const reason: EntitlementReason = status.expiresAt && status.expired ? "expired" : "inactive";
  throw new LicenseLimitError(
    reason === "expired"
      ? "授权已到期，整本自动生成已暂停。你仍可以单章生成（免费版累计 3 章，保留 1 部作品），购买后即可开启自动导演。"
      : "整本自动生成需要正式授权。你可以单章生成（免费版累计 3 章，保留 1 部作品），购买后即可开启自动导演。",
    { kind: "autoDirector" },
  );
}
