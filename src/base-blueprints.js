'use strict';
// src/base-blueprints.js
//
// 识别「基础便携 exe 内已有的蓝图」——即基础包自带的 resources/blueprints/user（cancong 出包时烤进去的
// 精选/上架蓝图集）。用 7zr 从 SFX exe 里**只解 blueprints/user 子树**、枚举各蓝图目录，产出与
// src/github.js getCatalog 同形状的 catalog，供向导以复选框列出、默认全勾、用户可选保留（keepBundled）。
//
// 纯「读」职责：不改基础包、不落成品。真正把保留的内置蓝图汇进 staging 的是 src/pipeline.js（复用本模块
// extractBaseUserDir 拿到目录后 cpSync 进 staging）。重封（repack-win/inject-linux）不感知本模块。

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { default7zr } = require('./repack-win');

const USER_REL = 'resources/blueprints/user';

function dirHasEntries(dir) {
  try { return fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length > 0; }
  catch (_) { return false; }
}

/**
 * 从基础便携 exe 解出 resources/blueprints/user 到 destDir。
 * 先试「只解子树」（快）；命中失败/为空则回退整包解包（与 repack 一致，必定可用）。
 * @param {string} exePath  基础便携 exe
 * @param {string} destDir  解包输出根（内部按归档布局落 resources/blueprints/user）
 * @param {{z7r?:string, log?:(m:string)=>void}} [opt]
 * @returns {string|null}   blueprints/user 绝对路径；基础包内无该目录则 null
 */
function extractBaseUserDir(exePath, destDir, opt = {}) {
  const z = opt.z7r || default7zr();
  const log = opt.log;
  fs.mkdirSync(destDir, { recursive: true });
  const userDir = path.join(destDir, ...USER_REL.split('/'));

  // 1) 只解子树：7zr 对 SFX exe 支持按路径通配 + -r 递归。命中不确定 → try/catch 交给兜底。
  try {
    execFileSync(z, ['x', '-y', '-r', `-o${destDir}`, exePath, `${USER_REL}/*`], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (_) { /* 过滤没命中/语法差异 → 兜底 */ }
  if (dirHasEntries(userDir)) return userDir;

  // 2) 兜底：整包解包（with-linux 变体较大、稍慢，但保证正确），再取该子目录。
  if (log) log('[base-blueprints] 子树解包未命中，回退整包解包 ...');
  execFileSync(z, ['x', '-y', `-o${destDir}`, exePath], { stdio: ['ignore', 'ignore', 'pipe'] });
  return fs.existsSync(userDir) ? userDir : null;
}

/**
 * 枚举 blueprints/user 目录下的蓝图（纯 fs 读，可单测）。目录名即 id（cancong 布局，与 staging/校验/冲突一致）。
 * 顶层 .provenance.json（若存在，来自上一次重封）一并读回，供 pipeline 保持可复现锁准确。
 * @param {string|null} userDir
 * @returns {{blueprints:Array<{id,title,description,category,tags}>, provenance:object|null}}
 */
function catalogBaseUserDir(userDir) {
  const blueprints = [];
  let provenance = null;
  if (!userDir || !fs.existsSync(userDir)) return { blueprints, provenance };

  const provFile = path.join(userDir, '.provenance.json');
  if (fs.existsSync(provFile)) {
    try { provenance = JSON.parse(fs.readFileSync(provFile, 'utf8')); } catch (_) { provenance = null; }
  }

  for (const name of fs.readdirSync(userDir).sort()) {
    const dir = path.join(userDir, name);
    let st;
    try { st = fs.statSync(dir); } catch (_) { continue; }
    if (!st.isDirectory()) continue;                     // .provenance.json 等非目录自然跳过
    const bpFile = path.join(dir, 'blueprint.json');
    if (!fs.existsSync(bpFile)) continue;                // 非蓝图目录跳过
    let bp;
    try { bp = JSON.parse(fs.readFileSync(bpFile, 'utf8')); } catch (_) { continue; }
    const id = name;                                     // 目录名 = 身份（重封/校验/冲突都按此）
    blueprints.push({
      id,
      title: bp.title || bp.id || id,
      description: bp.description || '',
      category: bp.category || '',
      tags: Array.isArray(bp.tags) ? bp.tags : [],
    });
  }
  return { blueprints, provenance };
}

/**
 * 一站式：解基础 exe → 枚举 → 清临时目录 → 返回 catalog。供 server /api/base-catalog 调用。
 * @param {string} exePath
 * @param {{z7r?:string, log?:(m:string)=>void}} [opt]
 * @returns {{blueprints:Array, provenance:object|null}}
 */
function inspectBaseBlueprints(exePath, opt = {}) {
  if (!exePath || !fs.existsSync(exePath) || !fs.statSync(exePath).isFile()) {
    throw new Error('基础 exe 不存在或不是文件：' + exePath);
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pkgr-inspect-'));
  try {
    const userDir = extractBaseUserDir(exePath, path.join(work, 'content'), opt);
    return catalogBaseUserDir(userDir);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { extractBaseUserDir, catalogBaseUserDir, inspectBaseBlueprints, USER_REL };

// --- CLI（手测）：node base-blueprints.js <基础便携exe> ---
if (require.main === module) {
  const exe = process.argv[2];
  if (!exe) { console.error('用法: node base-blueprints.js <基础便携exe>'); process.exit(2); }
  try {
    const { blueprints, provenance } = inspectBaseBlueprints(exe, { log: console.log });
    console.log(`[base-blueprints] 识别到 ${blueprints.length} 个内置蓝图${provenance ? '（含 .provenance.json）' : ''}：`);
    for (const b of blueprints) console.log(`  · ${b.id}${b.title && b.title !== b.id ? ` — ${b.title}` : ''}${b.category ? ` [${b.category}]` : ''}`);
  } catch (e) { console.error('[base-blueprints] FAILED:', e.message); process.exit(1); }
}
