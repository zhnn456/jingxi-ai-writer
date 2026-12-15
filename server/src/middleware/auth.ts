import type { NextFunction, Request, Response } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { getEntitlement, isLicenseTestBypassEnabled } from "../modules/license/entitlement";

/**
 * 全局鉴权中间件（在路由挂载前使用），串行执行两道闸门：
 *
 * 第一道：远程访问令牌（上游 v0.7.5+）
 *  - 仅当配置了 AI_NOVEL_ACCESS_TOKEN 时启用；未配置则保持原有的开放行为（本机桌面模式）。
 *  - 命中后校验 Authorization: Bearer 或 ai_novel_access Cookie，失败 → 401。
 *
 * 第二道：授权门禁（我方商业化改造）
 *  - 浏览类请求（GET/HEAD/OPTIONS）一律放行 —— 未激活用户也能正常浏览界面；
 *  - 写操作（POST/PUT/PATCH/DELETE，即真正的生成/执行动作）必须已激活授权；
 *  - 未激活 → 403 LICENSE_REQUIRED，前端据此弹出激活/付费引导；
 *  - 自动化测试进程（node --test、非桌面成品）走旁路，见 isLicenseTestBypassEnabled。
 *
 * 授权裁决最终由 授权服务 服务端强制（激活码唯一性 / 设备数 / 吊销 / 到期）。
 */
const COOKIE_NAME = "ai_novel_access";
const publicRequests = new Set([
  "GET /api/health", "GET /api/health/",
  "POST /api/auto-director/channel-callbacks/dingtalk",
  "POST /api/auto-director/channel-callbacks/wecom",
  "GET /api/auto-director/channel-callbacks/dingtalk/execute",
  "GET /api/auto-director/channel-callbacks/wecom/execute",
]);

const PUBLIC_PREFIXES = [
  "/api/health",
  "/api/license",
  "/api/account",
  "/api/feedback",
  "/api/llm", // 模型配置 / 连通性测试（配置 API 阶段，无需授权，避免设置页被误拦）
  "/api/settings", // 设置保存（配置 API / 偏好），配置阶段放行
  "/api/auto-director/channel-callbacks", // 外部渠道回调，无授权上下文
  "/api/novel-workflows/bootstrap", // 开书初始化，读取状态，不产生内容
  "/api/novel-workflows/sync-stage", // 章节阶段状态同步，读取/写入本地状态
];

/**
 * 免费版（limited）仍然允许的写操作。
 *
 * 「到期不锁死」是产品口径：未购买用户要能保留 1 部作品、累计 3 章。
 * 若在这里一律按 LICENSE_REQUIRED 拦掉，额度逻辑（assertNovelQuota /
 * beginChapterGeneration）根本没有机会执行，免费版就成了「什么都干不了」。
 *
 * 白名单严格限定为「新建作品 + 章节本身的新增/保存/删除 + 单章生成 + 本地导出」，
 * 且都命中业务层自己的记账点。章节下的 AI 能力（续写/改写/摘要/审校修复/
 * 章节规划/资源提取）属于付费能力，这里不放行；不要用 /chapters/** 这样的
 * 宽泛通配，否则这些接口会绕过授权。
 */
const CHAPTER_ROOT = /^\/api\/novels\/[^/]+\/chapters\/?$/;
const CHAPTER_ITEM = /^\/api\/novels\/[^/]+\/chapters\/[^/]+\/?$/;
const CHAPTER_GENERATE = /^\/api\/novels\/[^/]+\/chapters\/[^/]+\/(generate|runtime\/run)\/?$/;
/**
 * 导出为知识库文档：把已有正文落成本地知识文档（novelExport.service.exportAsKnowledgeDocument），
 * 纯本地拼接、不调用模型，属于「导出不受限」，因此精确放行这一条。
 */
const NOVEL_EXPORT_DOCUMENT = /^\/api\/novels\/[^/]+\/export-as-document\/?$/;

const LIMITED_WRITE_ALLOW: Array<{ method: string; pattern: RegExp }> = [
  // 新建作品：业务层 assertNovelQuota 限制免费版 1 部。
  { method: "POST", pattern: /^\/api\/novels\/?$/ },
  // 新建章节。
  { method: "POST", pattern: CHAPTER_ROOT },
  // 章节本体：保存、改名、删除。
  { method: "PUT", pattern: CHAPTER_ITEM },
  { method: "PATCH", pattern: CHAPTER_ITEM },
  { method: "DELETE", pattern: CHAPTER_ITEM },
  // 单章生成：业务层 beginChapterGeneration 限制「全账号累计 3 章」。
  { method: "POST", pattern: CHAPTER_GENERATE },
  // 导出为知识库文档（本地导出，不调模型）。
  { method: "POST", pattern: NOVEL_EXPORT_DOCUMENT },
  // 章节锁定/出处（PATCH .../provenance）与导演模式执行合同属于正式版能力，这里不放行。
];

function allowsLimitedWrite(method: string, pathname: string): boolean {
  return LIMITED_WRITE_ALLOW.some((rule) => rule.method === method && rule.pattern.test(pathname));
}

function cookieToken(req: Request): string {
  const value = req.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(`${COOKIE_NAME}=`));
  try { return value ? decodeURIComponent(value.slice(COOKIE_NAME.length + 1)) : ""; } catch { return ""; }
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const pathname = (req.originalUrl ?? req.path ?? "").split("?")[0].replace(/\/$/, "");

  // —— 第一道：远程访问令牌（可选，上游能力）——
  if (!publicRequests.has(`${req.method} ${pathname}`)) {
    const expected = process.env.AI_NOVEL_ACCESS_TOKEN?.trim();
    // Access protection is opt-in: without a configured token the API keeps its previous open behavior.
    if (expected) {
      const authorization = req.get("authorization");
      const token = authorization ? /^Bearer (.+)$/i.exec(authorization)?.[1] ?? "" : cookieToken(req);
      const digest = (value: string) => createHash("sha256").update(value).digest();
      if (!token || !timingSafeEqual(digest(token), digest(expected))) {
        res.status(401).json({ success: false, code: "ACCESS_TOKEN_REQUIRED", error: "请输入有效的访问令牌。" });
        return;
      }
    }
  }

  // —— 第二道：授权门禁（我方商业化规则）——
  if (isLicenseTestBypassEnabled()) {
    next();
    return;
  }
  const path = req.originalUrl ?? req.path ?? "";
  const method = (req.method ?? "GET").toUpperCase();

  if (PUBLIC_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    next();
    return;
  }
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }

  // 写操作放行条件统一问权限层：正式授权、试用、公测免费期都是 full，
  // 只有「未激活且活动已结束」才是 limited。
  void getEntitlement(null)
    .then((entitlement) => {
      if (entitlement.mode !== "full") {
        // 免费版：放行新建作品与章节相关写操作，交给业务层按 1 部 / 累计 3 章记账。
        if (allowsLimitedWrite(method, pathname)) {
          (req as Request & { license?: unknown }).license = entitlement;
          next();
          return;
        }
        res.status(403).json({
          success: false,
          error: {
            code: "LICENSE_REQUIRED",
            message: entitlement.reason === "expired"
              ? "授权已到期：免费版保留 1 部作品、累计 3 章；续费或重新激活后可继续使用全部功能。"
              : "当前为免费版：保留 1 部作品、累计 3 章。领取免费试用或输入激活码后可解除限制。",
          },
        });
        return;
      }
      (req as Request & { license?: unknown }).license = entitlement;
      next();
    })
    .catch(() => {
      res.status(503).json({
        success: false,
        error: { code: "LICENSE_CHECK_FAILED", message: "授权校验暂时不可用，请稍后重试。" },
      });
    });
}

/** Browser sessions keep credentials out of URLs and support native EventSource. */
export function establishAccessSession(req: Request, res: Response): void {
  const token = process.env.AI_NOVEL_ACCESS_TOKEN?.trim();
  if (token) res.cookie(COOKIE_NAME, token, { httpOnly: true, sameSite: "strict", secure: req.secure, path: "/api" });
  res.setHeader("Cache-Control", "no-store");
  res.json({ success: true });
}
