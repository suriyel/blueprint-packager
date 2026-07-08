'use strict';
// src/pipeline.js
//
// 定制打包总编排（**多源 git 聚合 + 解耦**）：逐源拉取所选蓝图 → 汇聚 staging(冲突按策略处理) →
// 轻量校验(validate-lite，无 cancong 源依赖) → 落 .provenance.json 溯源锁 → 偏移保头重封(win) → 单个成品。
// Linux 部署包内嵌在 with-linux 便携 exe 里，repack-win 重封时会自动同步（见 repack-win.js），本编排不再
// 单独产 standalone tar.gz。基础包由调用方给本地路径（UI 选发布 exe，或先经 /api/download-base）。

const fs = require('fs');
const path = require('path');
const os = require('os');
const github = require('./github');
const { repackWin } = require('./repack-win');
const { extractBaseUserDir, catalogBaseUserDir } = require('./base-blueprints');
const { validateBlueprintDir } = require('./validate-lite');
const { validateEnvKeys, formatDotenv } = require('./env-inject');

// 从 Linux 基础包文件名解析版本：cancong-server-<ver>-linux-<arch>.tar.gz。
function parseLinuxVersion(file) {
  const m = path.basename(file || '').match(/cancong-server-(.+?)-linux-/);
  return m ? m[1] : null;
}
// 从 Windows 便携 exe 文件名解析版本：`<name> Portable <ver>[ with-linux].exe`。
function parseWinVersion(file) {
  const m = path.basename(file || '').match(/Portable\s+([0-9][\w.\-]*?)(?:\s+with-linux)?\.exe$/i);
  return m ? m[1] : null;
}
const sanitize = (s) => String(s || '').trim().replace(/[^\w.\-]+/g, '-').replace(/^-+|-+$/g, '') || 'custom';
const srcLabel = (s) => `${s.repo}@${s.ref}${s.subdir && s.subdir !== 'blueprints' ? '/' + s.subdir : ''}`;

// 命名空间改写（冲突 policy=prefix 时用）：改 blueprint.json id + .claude-plugin/plugin.json name + 目录名。
function namespaceRewrite(dir, newId) {
  const bpf = path.join(dir, 'blueprint.json');
  const bp = JSON.parse(fs.readFileSync(bpf, 'utf8'));
  bp.id = newId;
  fs.writeFileSync(bpf, JSON.stringify(bp, null, 2));
  const pj = path.join(dir, '.claude-plugin', 'plugin.json');
  if (fs.existsSync(pj)) {
    const p = JSON.parse(fs.readFileSync(pj, 'utf8'));
    p.name = 'bp-' + newId;
    fs.writeFileSync(pj, JSON.stringify(p, null, 2));
  }
}

/**
 * @param {object} o
 * @param {Array<{repo,ref,subdir?,token?,ids:string[]}>} o.sources  每源及其勾选的蓝图 id
 * @param {{win?:string}} o.base  本地基础包路径（win=发布的 cancong 便携 exe；with-linux 变体内嵌 Linux 包）
 * @param {{win?:boolean}} o.platforms
 * @param {string} o.outDir
 * @param {string} [o.label]  组织标识（进成品文件名）
 * @param {string} [o.version]  默认从便携 exe 名解析
 * @param {'reject'|'prefix'} [o.collisionPolicy]  跨源 id 冲突策略（默认 reject）
 * @param {string[]} [o.keepBundled]  要保留的「基础包内已有蓝图」id（从 base.win 的 resources/blueprints/user 识别）
 * @param {Record<string,string>} [o.env]  构建全局环境变量 → 成品种子根级 .env（放法一，按机密处理）
 * @param {object} [o.assets]  { tools7z }（打包态覆盖）；win 重封只需 7zr
 * @param {string} [o.generatedAt]  ISO 时间戳（写进 provenance；不传则 pipeline 自取）
 * @param {(m:string)=>void} [o.onProgress]
 * @returns {Promise<{outputs:string[], blueprints:string[], provenance:object}>}
 */
async function runBuild(o) {
  const log = (m) => { if (o.onProgress) o.onProgress(m); };
  const sources = Array.isArray(o.sources) ? o.sources.filter((s) => s && s.repo && s.ref && Array.isArray(s.ids) && s.ids.length) : [];
  const keepBundled = Array.isArray(o.keepBundled) ? o.keepBundled.filter((id) => typeof id === 'string' && id) : [];
  if (!sources.length && !keepBundled.length) throw new Error('未提供任何蓝图源，且未保留基础包内蓝图');
  if (!o.outDir) throw new Error('缺输出目录');
  const platforms = o.platforms || {};
  const base = o.base || {};
  if (platforms.win && !base.win) throw new Error('勾选了 Windows 但未提供基础便携 exe');
  if (keepBundled.length && !base.win) throw new Error('要保留基础包内蓝图，但未提供基础便携 exe');
  const policy = o.collisionPolicy || 'reject';
  // 全局环境变量 → 成品种子根级 .env（放法一）；键非法则早失败。仅打包时注入，不落预设/历史。
  const env = o.env && typeof o.env === 'object' ? o.env : null;
  const ek = validateEnvKeys(env);
  if (!ek.ok) throw new Error(`环境变量名非法（须匹配 [A-Za-z_][A-Za-z0-9_]*）：${ek.invalid.join(', ')}`);
  const dotenvText = formatDotenv(env, '组织默认（打包时写入；改本文件后重启生效）');
  fs.mkdirSync(o.outDir, { recursive: true });

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pkgr-build-'));
  const staging = path.join(work, 'blueprints-user');
  fs.mkdirSync(staging, { recursive: true });
  const label = sanitize(o.label);
  const version = o.version || parseWinVersion(base.win) || null;
  const vtag = version ? `-${version}` : '';

  const provenance = {
    generatedAt: o.generatedAt || new Date().toISOString(),
    label,
    sources: [],
    blueprints: {},
  };
  const seen = new Map();     // id → source label
  const collisions = [];

  try {
    // 0) 保留基础包内已有蓝图（keepBundled）：解基础 exe 的 resources/blueprints/user，把选中的复制进 staging。
    //    先于 git 源进 seen → 与 git 侧同 id 自然走既有 collisionPolicy（reject 报双方来源；prefix 改 git 那份）。
    if (keepBundled.length) {
      const z7r = o.assets && o.assets.tools7z ? path.join(o.assets.tools7z, '7zr.exe') : undefined;
      const userDir = extractBaseUserDir(base.win, path.join(work, 'base-user'), { z7r, log });
      const { blueprints: baseBps, provenance: basalProv } = catalogBaseUserDir(userDir);
      const available = new Set(baseBps.map((b) => b.id));
      const baseName = path.basename(base.win);
      const missing = [];
      let kept = 0;
      for (const id of keepBundled) {
        if (!available.has(id)) { missing.push(id); continue; }
        const dest = path.join(staging, id);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(path.join(userDir, id), dest, { recursive: true });
        seen.set(id, '基础包内置');
        // 溯源：基础包若带 .provenance.json 且含该 id → 沿用原条目（保持可复现锁准确）；否则标记为内置。
        const orig = basalProv && basalProv.blueprints && basalProv.blueprints[id];
        provenance.blueprints[id] = orig ? { ...orig, bundledFrom: baseName } : { source: `基础包内置(${baseName})`, bundled: true };
        kept++;
      }
      if (kept) provenance.sources.push({ bundled: true, base: baseName });
      log(`保留基础包内蓝图 ${kept} 个${missing.length ? `（跳过基础包内已无的：${missing.join(', ')}）` : ''}`);
    }

    // 1) 逐源拉取 → 汇聚
    for (const s of sources) {
      const subdir = s.subdir || 'blueprints';
      const sha = await github.resolveRef(s.repo, s.ref, s.token);
      log(`源 ${srcLabel(s)} → ${sha.slice(0, 10)}；拉取 ${s.ids.length} 个 ...`);
      const srcTmp = path.join(work, 'src-' + provenance.sources.length);
      const { fetched, missing } = await github.fetchBlueprints(s.repo, sha, s.ids, srcTmp, s.token, log, subdir);
      if (missing.length) throw new Error(`源 ${srcLabel(s)} 缺蓝图：${missing.join(', ')}`);
      provenance.sources.push({ repo: s.repo, ref: s.ref, sha, subdir });

      for (const id of fetched) {
        let finalId = id;
        if (seen.has(id)) {
          if (policy === 'reject') { collisions.push({ id, sources: [seen.get(id), srcLabel(s)] }); continue; }
          finalId = `${sanitize(s.repo.split('/').pop())}-${id}`;   // prefix 命名空间
        }
        const dest = path.join(staging, finalId);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.renameSync(path.join(srcTmp, id), dest);
        if (finalId !== id) namespaceRewrite(dest, finalId);
        seen.set(finalId, srcLabel(s));
        provenance.blueprints[finalId] = { source: srcLabel(s), sha, repo: s.repo, ref: s.ref, subdir, ...(finalId !== id ? { originalId: id } : {}) };
      }
    }

    if (collisions.length) {
      const lines = collisions.map((c) => `  · ${c.id}（同时来自 ${c.sources.join(' 与 ')}）`);
      throw new Error(`跨源蓝图 id 冲突（默认拒绝；如需自动改名请用 collisionPolicy='prefix'）：\n${lines.join('\n')}`);
    }
    if (!seen.size) throw new Error('汇聚后无蓝图');

    // 2) 轻量校验
    log('校验蓝图结构 ...');
    for (const id of seen.keys()) {
      const r = validateBlueprintDir(path.join(staging, id));
      if (!r.ok) throw new Error(`蓝图 ${id} 校验失败 [${r.code}]：${r.error}`);
    }

    // 3) 溯源锁
    fs.writeFileSync(path.join(staging, '.provenance.json'), JSON.stringify(provenance, null, 2));
    log(`汇聚 ${seen.size} 个蓝图，来自 ${provenance.sources.length} 个源；已写 .provenance.json`);
    if (dotenvText) log(`预置 ${Object.keys(env).length} 个环境变量 → 成品 .env（键：${Object.keys(env).join(', ')}）`);

    // 4) 重封 Windows 便携 exe（with-linux 变体：repackWin 内部自动同步内嵌 Linux 部署包）
    const outputs = [];
    if (platforms.win && base.win) {
      const outExe = path.join(o.outDir, `cancong-portable${vtag}-${label}.exe`);
      log(`重封 Windows（偏移保头，图标/品牌沿用基础包；含 Linux 则同步内嵌种子）→ ${path.basename(outExe)} ...`);
      await repackWin({
        base: base.win, blueprintsDir: staging, outExe, dotenvText,
        z7r: o.assets && o.assets.tools7z ? path.join(o.assets.tools7z, '7zr.exe') : undefined,
        log,
      });
      outputs.push(outExe);
    }

    log(`全部完成，产出 ${outputs.length} 个成品`);
    return { outputs, blueprints: [...seen.keys()], provenance };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { runBuild, parseLinuxVersion, parseWinVersion };
