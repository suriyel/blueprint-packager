# Blueprint Packager

通用 **cancong 便携 exe 蓝图重封器**：从多个 git 库（分支/标签 + 子目录级）按需勾选预置蓝图，注入已发布的
cancong 便携 exe / Linux tar.gz，**产出与 cancong 逐处一致、仅 `blueprints/user` 不同的成品**（cancong 图标/品牌原样保留）。

与 cancong 项目**完全解耦**——独立仓、独立发版、独立持有。

## 原理

- **Windows（偏移保头）**：`7zr` 定位 exe 内 7z 归档 `Offset` → 保 `[0,Offset)` 品牌头 byte 级不动
  （cancong 图标 + `RunProgram` 都在这）→ 只换归档内 `resources/blueprints/user` → 重建 7z 拼回。
- **Linux**：`tar-stream` 直通，只换 `blueprints/user`，其余条目连同原始头逐字节透传（**保执行位**）。
- **多源**：`{repo, ref(分支/标签/commit), subdir, token}` 逐源拉取汇聚；`ref` 解析成 commit SHA 写进
  `blueprints/user/.provenance.json`（溯源锁）；跨源同 id 默认拒绝，可选前缀改名。

## 用法

```bash
npm install            # 装 express/tar-stream + electron/electron-builder（electron 二进制走本机缓存）
npm start              # Electron 桌面：向导 UI（选多源 + 基础包 + 输出 → 构建）
npm run start:web      # 纯 web：浏览器开 http://127.0.0.1:5280
npm run dist           # 打 portable 单 exe → dist/BlueprintPackager-<ver>-portable.exe
```

发布：`npm run dist` 出的 `dist/BlueprintPackager-<ver>-portable.exe` 即最终分发物，双击即用、自带 7zr、离线可跑。

## 预设 / 历史（记忆，可复用再打包）

- **命名预设**：把整套多源配置（源 repo/分支/子目录/勾选的蓝图 + 基础包路径 + 平台/标签等）存成命名预设，一键「载入」复现向导，换新版基础包后直接再打包——不必重填多源。
- **构建历史**：每次构建自动记一条（时间/标签/平台/成败/产物），可「载入配置」照着再跑。
- **token 一律不落盘**（预设/历史都抹）；载入后若源库该 tag 已无某蓝图会明确提示。
- 落盘 `.data/presets.json`、`.data/history.json`（历史 cap 最近 100 条）。

## 目录

```
src/            重封与拉取核心（repack-win / inject-linux / github / pipeline / validate-lite / store）
config.js server.js electron-main.js preload.js   服务 + Electron 壳
public/         向导 UI
tools/7z/7zr.exe  外置二进制（偏移保头重封调它；随 extraResources 打入 resources/）
build/icon.ico    应用图标（buildResources）
electron-builder.yml  portable 打包配置
```

## 输入约定

- **基础包**：Windows = 发布的 cancong 便携 exe；Linux = `cancong-server-<ver>-linux-{x64,arm64}.tar.gz`。
- **蓝图库**：库内 `<subdir>/<id>/`（默认 `blueprints/<id>/`，与 `blueprints/user/<id>/` 同构），可选库根/子目录 `catalog.json` 提供富选择清单。
- 定制包**仅对全新安装生效**（播种只在目标 `blueprints/user` 不存在时发生）。
