# cancong 运行时契约 — 成品种子 `.env` 播种

> 面向 cancong（成品本体，源码在 `D:\03PyDemo\TechDemos`）。blueprint-packager **只产种子**；本文件是打包器与 cancong 之间**唯一**需要 cancong 配合的一点——让打包器预置的 `.env` 在**全新安装**时生效。**不涉及已安装实例的更新**（那不属打包器范围，见打包器 `CLAUDE.md`）。

## 背景

- 打包器现在会在成品种子里额外写一个根级 `.env`：Windows 归档内 `resources/.env`；Linux 归档顶层 `.env`。它承载组织在打包前配置的默认环境变量（放法一）。
- cancong 现状：`ensureDataDir()`（`electron/main.js`）只在全新安装（目标 `blueprints/user` 不存在）时把 `resources/blueprints/user` 播种到 `<DATA_ROOT>/blueprints/user`；Linux 由 `deploy/bootstrap.sh` 同理。`.env` 目前**不在播种范围**。

## 需 cancong 做的（仅此一条）

全新安装首次播种时，把成品里的 `.env` 一并拷到数据目录，并让 dotenv 从数据目录读。

### Windows（`electron/main.js` `ensureDataDir()`）

在现有"目标不存在才拷 blueprints/user"旁补一段（示意）：

```js
const bundledEnv = path.join(process.resourcesPath, '.env');
const dataEnv = path.join(dataDir, '.env');
if (!fs.existsSync(dataEnv) && fs.existsSync(bundledEnv)) {
  fs.copyFileSync(bundledEnv, dataEnv);
}
```

并确保 dotenv 从数据目录加载（在任何业务模块读 env 之前）：

```js
require('dotenv').config({ path: path.join(dataDir, '.env') });
```

### Linux（`deploy/bootstrap.sh`）

```sh
if [ ! -f "$DATA_DIR/.env" ] && [ -f "$ROOT/.env" ]; then
  cp "$ROOT/.env" "$DATA_DIR/.env"
fi
```

server 端 dotenv 从 `$DATA_DIR/.env` 读。

## 语义与边界

- **「目标不存在才拷」**——与 blueprints/user 播种一致：只对全新安装生效，**不覆盖用户已改的 `.env`**。
- **优先级**（cancong 现状，天然满足）：`profiles.json.envOverrides`(UI) > `.env` > 默认。种子 `.env` 是「默认值」层，用户/运维可覆盖。
- `.env` 只放**非凭据项**（程序路径 / 端口 / 代理等）——契合 cancong「凭据走 `profiles.json`、不进 `.env`」的既定规矩，也契合打包器「不碰凭据」红线。
- **不涉及已安装实例的更新**：本契约只在全新安装首次播种路径生效；已安装实例的 env 变更由运维直接改其 `<DATA_ROOT>/.env`。

## 打包器侧（已实现，供参考）

- `src/env-inject.js`：env 键校验 + 生成 dotenv 文本（纯函数，含单测）。
- `src/pipeline.js`：`runBuild({ env })` → 校验 → 生成 `.env` 文本 → 下传重封器（日志只报键名、遮蔽值）。
- `src/repack-win.js`：写成品 `resources/.env`。
- `src/inject-linux.js`：归档顶层写 `.env`（并丢弃原有顶层 `.env` 避免重复）。
- 机密：env 值仅打包时注入种子，**绝不落**预设/历史（`src/store.js` `stripTokens` 一并剥离）。
