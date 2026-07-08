'use strict';
// src/inject-linux.js
//
// 把组织自选的预置蓝图注入「已预构建好的」Linux 自包含 tar.gz，只换归档内的 blueprints/user。
//
// ⚠️ 关键：流式「直通」重写——逐条读入原归档，除 blueprints/user/** 外的每一条**连同原始头
// （mode/uid/gid/mtime/type/linkname）逐字节透传**，绝不落 Windows 磁盘再重打。原因：Windows 无
// 执行位，若「解开→改→重打」，runtime/node、原生 *.node、bin/* 的执行位会丢，远端起不来。直通保头
// 即保执行位。只有新的 blueprints/user/** 用新头（目录 0755 / 文件 0644，蓝图文件走 `node x` 无需执行位）。
//
// 归档前缀两态：dist:linux（Docker，容器内 `tar -czf x .`）条目带 `./` 前缀；dist:linux:src
// （buildSourceTar，`tar -C root <items>`）不带。检测并镜像该前缀，两态通吃。

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const tar = require('tar-stream');

const FIXED_MTIME = new Date('2020-01-01T00:00:00Z'); // 确定性 mtime（新蓝图条目）

// 递归列出 blueprintsDir 下的目录/文件（相对路径，目录在其内容之前）。
function walk(dir, rel = '') {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      out.push({ type: 'directory', rel: r });
      out.push(...walk(abs, r));
    } else if (st.isFile()) {
      out.push({ type: 'file', rel: r, abs, size: st.size });
    }
  }
  return out;
}

function appendEntry(pack, header, buf) {
  return new Promise((resolve, reject) => {
    const cb = (err) => (err ? reject(err) : resolve());
    if (buf === undefined) pack.entry(header, cb);
    else pack.entry(header, buf, cb);
  });
}

const isUserBp = (name) => {
  const norm = name.replace(/^\.\//, '').replace(/\/$/, '');
  return norm === 'blueprints/user' || norm.startsWith('blueprints/user/');
};
const isRootEnv = (name) => name.replace(/^\.\//, '').replace(/\/$/, '') === '.env';

/**
 * 注入 + 重压 → 单个 Linux tar.gz。
 * @param {object} o
 * @param {string} o.base           基础 tar.gz（cancong-server-*-linux-<arch>.tar.gz）
 * @param {string} o.blueprintsDir  新的 blueprints/user 内容（含各蓝图 <id>/ 子目录）
 * @param {string} o.outTar         输出 tar.gz 路径
 * @param {string} [o.dotenvText]   非空则在归档顶层写 .env（放法一环境变量种子；与 blueprints 同层）
 * @param {(msg:string)=>void} [o.log]
 * @returns {Promise<string>} outTar
 */
function injectLinux(o) {
  const log = o.log || console.log;
  if (!o.base) throw new Error('injectLinux: 缺 base');
  if (!o.blueprintsDir) throw new Error('injectLinux: 缺 blueprintsDir');
  if (!o.outTar) throw new Error('injectLinux: 缺 outTar');
  fs.mkdirSync(path.dirname(o.outTar), { recursive: true });

  return new Promise((resolve, reject) => {
    const extract = tar.extract();
    const pack = tar.pack();
    let sawDotSlash = false;
    let passed = 0;
    let done = false;
    const fail = (e) => { if (!done) { done = true; reject(e); } };

    fs.createReadStream(o.base)
      .on('error', fail)
      .pipe(zlib.createGunzip())
      .on('error', fail)
      .pipe(extract)
      .on('error', fail);

    const out = fs.createWriteStream(o.outTar);
    out.on('error', fail);
    out.on('finish', () => {
      if (done) return;
      done = true;
      log(`[inject-linux] ✓ 透传 ${passed} 条 + 新蓝图 → ${path.basename(o.outTar)}`);
      resolve(o.outTar);
    });
    pack.on('error', fail);
    pack.pipe(zlib.createGzip()).on('error', fail).pipe(out);

    extract.on('entry', (header, stream, next) => {
      if (header.name.startsWith('./')) sawDotSlash = true;
      if (isUserBp(header.name)) {          // 丢弃旧 blueprints/user/**（稍后重建）
        stream.on('end', next);
        stream.on('error', fail);
        stream.resume();
        return;
      }
      if (o.dotenvText && isRootEnv(header.name)) {  // 注入新 .env 前丢弃原有顶层 .env（避免重复条目）
        stream.on('end', next);
        stream.on('error', fail);
        stream.resume();
        return;
      }
      passed++;
      // 原始 header 逐字节透传 → 保 mode/执行位/符号链接。空数据条目（目录/符号链接）piped 空流即自然收尾。
      stream.pipe(pack.entry(header, next)).on('error', fail);
    });

    extract.on('finish', async () => {
      try {
        const prefix = sawDotSlash ? './' : '';
        const entries = [
          { type: 'directory', rel: '' }, // blueprints/user 本身
          ...walk(o.blueprintsDir),
        ];
        for (const e of entries) {
          const name = e.rel ? `${prefix}blueprints/user/${e.rel}` : `${prefix}blueprints/user`;
          if (e.type === 'directory') {
            await appendEntry(pack, { name: `${name}/`, type: 'directory', mode: 0o755, mtime: FIXED_MTIME });
          } else {
            await appendEntry(pack, { name, type: 'file', mode: 0o644, size: e.size, mtime: FIXED_MTIME }, fs.readFileSync(e.abs));
          }
        }
        // 放法一：归档顶层 .env（与 blueprints/user 同层 → 全新安装随其播种）。
        if (o.dotenvText) {
          const buf = Buffer.from(o.dotenvText, 'utf8');
          await appendEntry(pack, { name: `${prefix}.env`, type: 'file', mode: 0o644, size: buf.length, mtime: FIXED_MTIME }, buf);
          log(`[inject-linux] + 顶层 .env（环境变量种子）`);
        }
        pack.finalize();
      } catch (e) {
        fail(e);
      }
    });
  });
}

module.exports = { injectLinux };

// --- CLI（里程碑 3 手测）：node inject-linux.js <base.tar.gz> <blueprintsDir> <outTar> ---
if (require.main === module) {
  const [base, blueprintsDir, outTar] = process.argv.slice(2);
  if (!base || !blueprintsDir || !outTar) {
    console.error('用法: node inject-linux.js <base.tar.gz> <blueprintsDir> <outTar>');
    process.exit(2);
  }
  injectLinux({ base, blueprintsDir, outTar })
    .then((p) => console.log('[inject-linux] ✓ ' + p))
    .catch((e) => { console.error('[inject-linux] FAILED:', e.message); process.exit(1); });
}
