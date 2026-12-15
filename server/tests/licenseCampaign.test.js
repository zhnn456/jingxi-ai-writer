const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// 隔离数据目录：必须在 require 模块前设置，运行状态与额度账本都在这里。
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "license-campaign-"));
process.env.AI_NOVEL_APP_DATA_DIR = dataRoot;
process.env.AI_NOVEL_RUNTIME = "desktop";

const { evaluateCampaign, campaignWindow, trustedNowMs } = require("../dist/modules/license/campaign.js");
const { beginChapterGenerationWithStatus } = require("../dist/modules/license/entitlement.js");

const at = (iso) => Date.parse(iso);

test("活动窗口默认截止 2026-12-20 23:59:59（北京时间）", () => {
  const { endsAt } = campaignWindow();
  assert.equal(new Date(endsAt).toISOString(), "2026-12-20T15:59:59.000Z");
});

test("活动期内：active=true，剩余天数按向上取整", () => {
  const state = evaluateCampaign(at("2026-12-06T12:00:00+08:00"));
  assert.equal(state.active, true);
  assert.ok(state.daysLeft >= 14 && state.daysLeft <= 15, `daysLeft=${state.daysLeft}`);
  assert.match(state.label, /公测免费期 · 剩 \d+ 天/);
});

test("最后一天 23:00 仍算活动期内，且不会显示剩 0 天", () => {
  const state = evaluateCampaign(at("2026-12-20T23:00:00+08:00"));
  assert.equal(state.active, true);
  assert.equal(state.daysLeft, 1);
});

test("12 月 21 日 00:00 起活动结束", () => {
  const state = evaluateCampaign(at("2026-12-21T00:00:01+08:00"));
  assert.equal(state.active, false);
  assert.equal(state.daysLeft, 0);
  assert.equal(state.label, "公测免费期已结束");
});

test("活动开始前不算免费期", () => {
  const state = evaluateCampaign(at("2026-11-14T23:59:59+08:00"));
  assert.equal(state.active, false);
  assert.equal(state.label, "公测免费期未开始");
});

test("环境变量可以把活动延后，不需要重新发版", () => {
  const previous = process.env.FREE_CAMPAIGN_END;
  process.env.FREE_CAMPAIGN_END = "2026-12-31T23:59:59+08:00";
  try {
    assert.equal(evaluateCampaign(at("2026-12-20T10:00:00+08:00")).active, true);
  } finally {
    if (previous === undefined) delete process.env.FREE_CAMPAIGN_END;
    else process.env.FREE_CAMPAIGN_END = previous;
  }
});

test("可信时间只进不退：传进来的时间早于历史最大值时按历史最大值判定", () => {
  const { noteLocalProgress } = require("../dist/modules/license/campaign.js");
  const now = Date.now();
  // 先让运行状态记下「今天」，模拟用户已经用过一段时间。
  noteLocalProgress();
  assert.ok(trustedNowMs(now) >= now);
  // 时钟被拨回到 2000 年时，返回值不能跟着回去。
  assert.ok(trustedNowMs(at("2000-01-01T00:00:00+08:00")) >= now - 1000);
});

test("活动期内未激活：章节不限额，也不写额度账本", () => {
  const status = {
    activated: false,
    bound: false,
    edition: "none",
    machineFingerprint: "fp",
    activatedAt: null,
    plan: "trial",
    expiresAt: null,
    remainingDays: null,
    expired: false,
    price: null,
    planName: null,
    trialSignupUrl: null,
    campaign: evaluateCampaign(at("2026-12-06T12:00:00+08:00")),
    accessMode: "full",
  };
  for (let i = 0; i < 5; i += 1) {
    beginChapterGenerationWithStatus(status, "novel-campaign").commit();
  }
  const { readUsedChapters } = require("../dist/modules/license/entitlement.js");
  assert.equal(readUsedChapters("novel-campaign"), 0);
});

test("活动期结束后未激活：回落到每本书 3 章", () => {
  const status = {
    activated: false,
    bound: false,
    edition: "none",
    machineFingerprint: "fp",
    activatedAt: null,
    plan: "trial",
    expiresAt: null,
    remainingDays: null,
    expired: false,
    price: null,
    planName: null,
    trialSignupUrl: null,
    campaign: evaluateCampaign(at("2026-12-21T09:00:00+08:00")),
    accessMode: "limited",
  };
  const { LicenseLimitError } = require("../dist/modules/license/entitlement.js");
  const novelId = "novel-after-campaign";
  for (let i = 0; i < 3; i += 1) {
    beginChapterGenerationWithStatus(status, novelId).commit();
  }
  assert.throws(() => beginChapterGenerationWithStatus(status, novelId), LicenseLimitError);
});