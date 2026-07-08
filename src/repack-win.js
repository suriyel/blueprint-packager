'use strict';
// src/repack-win.js
//
// 「偏移保头」重封：把组织蓝图注入已发布的 cancong 便携 exe，产出**与 cancong 逐处一致、仅蓝图不同**的成品。
//
// 便携 exe = [品牌 SFX 头(含 cancong 图标 + 版本元数据 + RunProgram 配置)] + [7z 归档]。
// 手法：`7zr l` 定位 7z 归档 Offset → **保 [0,Offset) 头 byte 级不动**（图标/品牌/配置全在这）→ 解出归档、
// 只换 resources/blueprints/user → 重建 7z → 拼回 [原头]+[新归档]。**不需要 rcedit、不需要图标资产、
// 不依赖 cancong 源**——工具与本项目解耦，图标由基础 exe 自带、原样保留。
//
// 变体（slim / with-linux）由基础 exe 决定，本模块不重新裁剪——喂什么基础就产什么变体。
//
// with-linux 变体：Linux 部署包内嵌在 resources/linux-deploy/*.tar.gz（cancong 运行时连远程 Linux
// 一键部署时从这里取）。故重封时**同步**复用 injectLinux 对每个内嵌 tarball 注入同一批蓝图/.env，
// 使单个 exe 的 Windows 侧(resources/blueprints/user)与 Linux 侧(内嵌 tar)种子逐处一致。slim 变体无
// linux-deploy → 该步 no-op。

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { injectLinux } = require('./inject-linux');

const ROOT = path.resolve(__dirname, '..');

// 7zr 定位：打包态由 PACKAGER_TOOLS_7Z 覆盖（工具自带 resources/tools/7z），dev 用项目自带 tools/。
function default7zr() {
  const dir = process.env.PACKAGER_TOOLS_7Z || path.join(ROOT, 'tools', '7z');
  return path.join(dir, '7zr.exe');
}

// 用 `7zr l` 解出 exe 内附 7z 归档的起始偏移（= 品牌头长度）。非 7z-SFX 则报错。
function archiveOffset(z7r, exe) {
  const out = execFileSync(z7r, ['l', exe]).toString('utf8');
  const m = out.match(/Offset\s*=\s*(\d+)/);
  if (!m) throw new Error('未能在 exe 里定位 7z 归档 Offset —— 基础包不是 7z-SFX 便携 exe？（请喂已发布的 cancong 便携 exe）');
  return parseInt(m[1], 10);
}

/**
 * @param {object} o
 * @param {string} o.base           已发布的 cancong 便携 exe（黑盒）
 * @param {string} o.blueprintsDir  新的 blueprints/user 内容（子目录为各蓝图 <id>/）
 * @param {string} o.outExe         输出便携 exe
 * @param {string} [o.bpPath]       归档内蓝图目录（默认 resources/blueprints/user）
 * @param {string} [o.dotenvText]   非空则写成品资源根 .env（与 blueprints 同层；放法一环境变量种子）
 * @param {boolean} [o.syncEmbeddedLinux]  默认 true：with-linux 变体连内嵌 resources/linux-deploy/*.tar.gz 一起注入
 * @param {string} [o.z7r]          7zr.exe 路径
 * @param {(m:string)=>void} [o.log]
 * @returns {Promise<string>} outExe
 */
async function repackWin(o) {
  const log = o.log || console.log;
  const z7r = o.z7r || default7zr();
  const bpPath = o.bpPath || 'resources/blueprints/user';
  if (!o.base) throw new Error('repackWin: 缺 base');
  if (!o.blueprintsDir) throw new Error('repackWin: 缺 blueprintsDir');
  if (!o.outExe) throw new Error('repackWin: 缺 outExe');
  if (!fs.existsSync(o.base) || !fs.statSync(o.base).isFile()) {
    throw new Error('repackWin: base 不是文件（偏移保头只支持便携 exe；win-unpacked 目录/zip 走另一路径）：' + o.base);
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pkgr-repack-'));
  try {
    const offset = archiveOffset(z7r, o.base);
    log(`[repack-win] 7z 归档 Offset=${offset}；保留 [0,${offset}) 品牌头（cancong 图标/RunProgram 原样）`);

    // 1) 解出归档内容（根布局：cancong.exe / resources/ …）
    const content = path.join(work, 'content');
    fs.mkdirSync(content, { recursive: true });
    execFileSync(z7r, ['x', '-y', `-o${content}`, o.base], { stdio: ['ignore', 'ignore', 'pipe'] });

    // 2) 只换 blueprints 目录
    const target = path.join(content, ...bpPath.split('/'));
    if (!fs.existsSync(path.dirname(target))) {
      throw new Error(`repackWin: 基础包内无 ${path.dirname(bpPath)}/ —— 归档布局与预期不符（bpPath=${bpPath}）`);
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(o.blueprintsDir, target, { recursive: true });
    const n = fs.readdirSync(target).filter((f) => fs.statSync(path.join(target, f)).isDirectory()).length;
    log(`[repack-win] 已换 ${bpPath}（${n} 个蓝图），其余原样`);

    // 2b) 写成品资源根 .env（放法一：环境变量种子，与 blueprints 同层 → 全新安装时随其播种）。
    if (o.dotenvText) {
      const resourcesRel = path.dirname(path.dirname(bpPath)); // resources/blueprints/user → resources
      const envPath = path.join(content, ...resourcesRel.split('/'), '.env');
      fs.mkdirSync(path.dirname(envPath), { recursive: true });
      fs.writeFileSync(envPath, o.dotenvText);
      log(`[repack-win] 已写 ${resourcesRel}/.env（环境变量种子）`);
    }

    // 2c) 同步内嵌 Linux 部署包（with-linux 变体）：resources/linux-deploy/*.tar.gz 逐个复用 injectLinux
    //     注入同一批蓝图/.env → 使单 exe 的 Win 与 Linux 种子一致。injectLinux 流式透传原始 tar 头，
    //     执行位/符号链接自然保住；base≠out 才安全，故写 .new 临时文件再原地换名。slim 变体无此目录 → 跳过。
    if (o.syncEmbeddedLinux !== false) {
      const deployDir = path.join(content, 'resources', 'linux-deploy');
      const tarballs = fs.existsSync(deployDir)
        ? fs.readdirSync(deployDir).filter((f) => /\.tar\.gz$/i.test(f))
        : [];
      if (tarballs.length) {
        log(`[repack-win] 同步内嵌 Linux 部署包 ${tarballs.length} 个（种子随 Windows 侧一致）...`);
        for (const name of tarballs) {
          const abs = path.join(deployDir, name);
          const tmp = abs + '.new';
          await injectLinux({ base: abs, blueprintsDir: o.blueprintsDir, outTar: tmp, dotenvText: o.dotenvText, log });
          fs.rmSync(abs);
          fs.renameSync(tmp, abs);
          log(`[repack-win] 已同步内嵌 ${name}`);
        }
      }
    }

    // 3) 重建 7z 归档（cwd=content、归档 * → 根布局，与原一致；-mx=5 同 build-portable）
    const newArc = path.join(work, 'app.7z');
    execFileSync(z7r, ['a', '-mx=5', newArc, '*'], { cwd: content, stdio: ['ignore', 'ignore', 'pipe'] });

    // 4) 拼回：原品牌头 [0,offset) + 新归档
    fs.mkdirSync(path.dirname(o.outExe), { recursive: true });
    const header = Buffer.alloc(offset);
    const fd = fs.openSync(o.base, 'r');
    try { fs.readSync(fd, header, 0, offset, 0); } finally { fs.closeSync(fd); }
    fs.writeFileSync(o.outExe, Buffer.concat([header, fs.readFileSync(newArc)]));

    const mb = (fs.statSync(o.outExe).size / 1048576).toFixed(1);
    log(`[repack-win] ✓ ${path.basename(o.outExe)} (${mb} MB) —— 与 cancong 一致，仅蓝图不同`);
    return o.outExe;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { repackWin, archiveOffset, default7zr };

// --- CLI（手测）：node repack-win.js <cancong便携exe> <blueprintsDir> <outExe> ---
if (require.main === module) {
  const [base, blueprintsDir, outExe] = process.argv.slice(2);
  if (!base || !blueprintsDir || !outExe) {
    console.error('用法: node repack-win.js <cancong便携exe> <blueprintsDir> <outExe>');
    process.exit(2);
  }
  repackWin({ base, blueprintsDir, outExe })
    .then((p) => console.log('[repack-win] ✓ ' + p))
    .catch((e) => { console.error('[repack-win] FAILED:', e.message); process.exit(1); });
}
