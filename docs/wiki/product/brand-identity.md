# 品牌命名规范

## 唯一对外名称

| 场景 | 名称 |
| --- | --- |
| 中文正式名 | **鲸喜AI写作** |
| 英文正式名 | **Jingxi AI Writer** |
| 组合展示 | 鲸喜AI写作 / Jingxi AI Writer |

界面、桌面应用、安装包、公开介绍站、文档、仓库标题，全部使用这一组名称，不再使用其他品牌名。

## 已废弃的名称

以下名称只允许作为**历史记录**或**搜索关键词**出现，不得再作为当前品牌展示：

- `Whale Novel Studio` —— 上游过渡期英文名，已全面停用
- `AI 小说创作工作台` —— 旧中文名，已全面停用
- `AI Novel Writing Workspace`、`AI Novel Production Engine` —— 历史英文名

## 必须保留的上游署名

本项目基于 **Biz Novel Studio**（作者 ExplosiveCoderflome，AGPL-3.0）二次开发。以下位置**必须**保留 `Biz Novel Studio` 字样，不得替换或删除：

- `NOTICE`、`LICENSE`、`UPSTREAM.md`、`README.md` 的来源与许可章节
- 软件内「开源许可」卡片（`client/src/pages/settings/components/OpenSourceLicenseCard.tsx`）
- 源文件头部的原始版权声明

这是 AGPL-3.0 第 5 条的强制要求，与品牌统一无关。

## 保留的技术标识（不要改）

这些字符串承载链接、升级、数据兼容职责，仅为视觉统一而修改会导致老用户更新中断或数据失效：

| 标识 | 位置 | 原因 |
| --- | --- | --- |
| `debiaoai.com/whale/files/` | 客户端更新地址 | 已发布安装包写死了这个地址 |
| `/var/www/homeshow/whale`、`/var/www/downloads/whale` | 服务器目录 | 站点与安装包存放路径 |
| `whale_admin_token` | 授权后台 localStorage 键 | 改了会让已登录管理员掉线 |
| `ai-novel-writing-assistant-v2` | 历史包名引用 | 数据库兼容识别 |

## 品牌位与关键词的区别

搜索关键词（SEO）里保留旧名有助于老用户找到新站，但**页面主标题必须只出现当前品牌**：

- 保留：`<meta name="keywords">`、`structuredData.alternateName`
- 必须改：`<title>`、`og:title`、`twitter:title`、页面首屏标题