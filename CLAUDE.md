# CLAUDE.md — blueprint-packager

## 范围原则（最重要，先读）

**本项目只针对 cancong 的「打包 / 构建态」——产出「种子」（成品内 `blueprints/user/` 及根级配置文件）。不管已经安装好的 cancong 实例。**

- 打包只有**一种产物状态 = 种子**。任何功能设计一律收敛成一句话：**往种子里放什么**。
- **不做**：在位更新、给已安装实例推送更新、运行时同步等——那些是 cancong 运行时 / 已安装实例的事，**不属本项目、不由本项目决策、不为其兜底**。
- cancong 运行时如何播种 / 扫描 / 消费种子，是 cancong（独立仓，源码在 `D:\03PyDemo\TechDemos`）的职责。设计打包功能时不要把运行时行为塞进本项目方案。

## 这个项目是什么

通用 cancong 便携 exe **蓝图重封器**：从多源 git 库按需勾选预置蓝图，注入已发布的 cancong 便携 exe，产出**与 cancong 逐处一致、仅 `blueprints/user` 不同**的成品。Linux 部署包内嵌在 with-linux 便携 exe 里（`resources/linux-deploy/*.tar.gz`），重封时随 Windows 侧一同注入、无需单独提供 Linux 基础包。详见 `README.md`、`docs/`。

## 两个在建功能在此范围下的形态

- **蓝图来源记录（Q1）**：种子里的 `blueprints/user/.provenance.json` 记录每个蓝图的来源库 / ref / sha，作为**构建审计 / 可复现锁**（类似 `package-lock.json`）。这是种子里的一份文件、纯打包关注；**不含**"给已安装实例更新"的机制。
- **环境变量预置（Q2）**：打包前配一组默认环境变量 → 写进成品种子的根级 `.env`，供**全新构建 / 全新安装**带默认配置。只作用于新种子，不涉及已安装实例。

## 关键模块

- `src/pipeline.js` — 多源聚合 + 冲突策略 + provenance + 便携 exe 重封（总编排）
- `src/github.js` — GitHub REST 多源拉取（resolveRef / catalog / tarball，纯 REST，不依赖本机 git）
- `src/repack-win.js` — Windows 偏移保头重封（换 `resources/blueprints/user`，SFX 品牌头逐字节不变）；with-linux 变体**同步**内嵌 `resources/linux-deploy/*.tar.gz`（复用 `inject-linux`），使单 exe 的 Win/Linux 种子一致
- `src/inject-linux.js` — Linux tar 直通（只换 `blueprints/user`，保执行位）；被 `repack-win` 复用注入 exe 内嵌 Linux 包，亦保留独立 CLI
- `src/validate-lite.js` — 自包含轻量结构校验（不依赖 cancong 源）
- `src/base-blueprints.js` — 识别基础便携 exe 内已有蓝图（7zr 解 `resources/blueprints/user` 子树 → catalog）；供向导默认全勾选保留（`keepBundled`），避免重封抹掉基础包自带精选集
- `src/env-inject.js` — 环境变量 → 种子 `.env`（Q2）
- `src/store.js` / `config.js` — 预设 / 历史 / 配置持久化（**token 一律不落盘**）
- `server.js` / `public/` — 向导 UI + 构建 API（SSE 进度）

## 测试

`npm test`（`node --test`）。新纯函数（如 `src/env-inject.js`）配单测；重封 / 拉取模块底部有 `require.main` CLI 手测入口。

## 相关

- cancong（成品本体，Electron 应用）源码在 `D:\03PyDemo\TechDemos`——独立仓、解耦持有。
- 方案评审：`docs/方案评审-运行时配置注入.html`。
