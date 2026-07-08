'use strict';
// src/github.js
//
// 从可配置的 GitHub 蓝图库拉取预置蓝图（纯 REST，不依赖本机 git）。公开库免鉴权，私有库带 PAT。
// GitHub.com 与 GitHub Enterprise（GHE，api/v3）均支持——apiBase 由库地址的 host 推导。
//
// 库布局约定：库内 `blueprints/<id>/`（与 blueprints/user/<id>/ 同构）。清单优先读根 `catalog.json`
// （[{id,title,description,category,tags}]）；缺则用 git tree 扫 `blueprints/*/blueprint.json` 出 id 列表。
// 拉取：一次性 GET `/tarball/{ref}`，流式只解出所选 blueprints/<id>/**（单请求，稳）。

const https = require('https');
const zlib = require('zlib');
const tar = require('tar-stream');
const fs = require('fs');
const path = require('path');

// 解析库地址 → { host, owner, repo, apiBase, slug }。
// 接受："owner/repo" | "https://github.com/owner/repo(.git)" | "git@github.com:owner/repo.git" | GHE URL。
function parseRepo(spec) {
  if (!spec || typeof spec !== 'string') throw new Error('库地址为空');
  let host, owner, repo;
  const s = spec.trim().replace(/\.git$/, '');

  const scp = s.match(/^git@([^:]+):([^/]+)\/(.+)$/); // scp-like ssh
  if (scp) { host = scp[1]; owner = scp[2]; repo = scp[3]; }
  else if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    host = u.host;
    const parts = u.pathname.replace(/^\/+/, '').split('/');
    if (parts.length < 2) throw new Error(`库地址缺 owner/repo：${spec}`);
    owner = parts[0]; repo = parts[1];
  } else {
    const parts = s.split('/');
    if (parts.length !== 2) throw new Error(`库地址应为 owner/repo 或完整 URL：${spec}`);
    host = 'github.com'; owner = parts[0]; repo = parts[1];
  }

  const apiBase = /(^|\.)github\.com$/i.test(host)
    ? 'https://api.github.com'
    : `https://${host}/api/v3`;
  return { host, owner, repo, apiBase, slug: `${owner}/${repo}` };
}

function headers(token, accept = 'application/vnd.github+json') {
  const h = { 'User-Agent': 'blueprint-packager', Accept: accept };
  if (token) h.Authorization = `token ${token}`;
  return h;
}

// 底层 GET，跟随重定向。onResponse(res) 由调用方决定如何消费（JSON 收集 / 流式解 tar / 落盘）。
// 跨 host 重定向（tarball/asset → codeload/S3 签名 URL）时丢弃 Authorization（不把 PAT 发去别家主机）。
function get(url, token, onResponse, reject, opts = {}) {
  const { accept, originHost } = opts;
  let u;
  try { u = new URL(url); } catch (e) { return reject(e); }
  const sendToken = !originHost || u.host === originHost;
  https.get(url, { headers: headers(sendToken ? token : null, accept) }, (res) => {
    const sc = res.statusCode;
    if (sc >= 300 && sc < 400 && res.headers.location) {
      res.resume();
      const next = new URL(res.headers.location, url).toString();
      return get(next, token, onResponse, reject, { accept, originHost: originHost || u.host });
    }
    onResponse(res, sc);
  }).on('error', reject);
}

function getJson(url, token) {
  return new Promise((resolve, reject) => {
    get(url, token, (res, sc) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (sc < 200 || sc >= 300) {
          const rl = res.headers['x-ratelimit-remaining'];
          const hint = sc === 403 && rl === '0' ? '（GitHub API 限流，配 PAT 可提额）'
            : sc === 404 ? '（库/路径不存在或私有未授权）' : '';
          return reject(new Error(`GitHub ${sc} ${url}${hint}: ${body.slice(0, 300)}`));
        }
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error(`JSON 解析失败: ${e.message}`)); }
      });
      res.on('error', reject);
    }, reject);
  });
}

// 列出可选版本（tag 优先，兼列 release）。返回 [{ name, kind }]，去重、tag 在前。
async function listTags(spec, token) {
  const { apiBase, slug } = parseRepo(spec);
  const tags = await getJson(`${apiBase}/repos/${slug}/tags?per_page=100`, token).catch(() => []);
  const rels = await getJson(`${apiBase}/repos/${slug}/releases?per_page=100`, token).catch(() => []);
  const seen = new Set();
  const out = [];
  for (const t of Array.isArray(tags) ? tags : []) {
    if (t && t.name && !seen.has(t.name)) { seen.add(t.name); out.push({ name: t.name, kind: 'tag' }); }
  }
  for (const r of Array.isArray(rels) ? rels : []) {
    const n = r && r.tag_name;
    if (n && !seen.has(n)) { seen.add(n); out.push({ name: n, kind: 'release' }); }
  }
  return out;
}

// 把 branch/tag/任意 ref 解析成不可变 commit SHA（多源可复现的锁值）。
async function resolveRef(spec, ref, token) {
  const { apiBase, slug } = parseRepo(spec);
  const c = await getJson(`${apiBase}/repos/${slug}/commits/${encodeURIComponent(ref)}`, token);
  if (!c || !c.sha) throw new Error(`无法解析 ref '${ref}'（分支/标签/commit 不存在？）`);
  return c.sha;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normSubdir = (s) => String(s || 'blueprints').replace(/^\/+|\/+$/g, '') || 'blueprints';

// 取某 ref 的蓝图清单。优先 catalog.json；缺则 git tree 扫 <subdir>/*/blueprint.json。
// 返回 { source:'catalog'|'scan', blueprints:[{id,title,description,category,tags}] }。
async function getCatalog(spec, ref, token, subdir = 'blueprints') {
  const { apiBase, slug } = parseRepo(spec);
  const sub = normSubdir(subdir);
  // catalog.json（先 <subdir>/catalog.json 再库根 catalog.json；contents API，base64）
  for (const cat of [`${sub}/catalog.json`, 'catalog.json']) {
   try {
    const c = await getJson(`${apiBase}/repos/${slug}/contents/${cat}?ref=${encodeURIComponent(ref)}`, token);
    if (c && c.content) {
      const json = JSON.parse(Buffer.from(c.content, 'base64').toString('utf8'));
      const arr = Array.isArray(json) ? json : (Array.isArray(json.blueprints) ? json.blueprints : []);
      const blueprints = arr.filter((b) => b && b.id).map((b) => ({
        id: b.id, title: b.title || b.id, description: b.description || '',
        category: b.category || '', tags: b.tags || [],
      }));
      if (blueprints.length) return { source: 'catalog', blueprints };
    }
   } catch (_) { /* 该位置无 catalog → 试下一个 / 扫目录 */ }
  }

  // git tree 扫 <subdir>/*/blueprint.json
  const scanRe = new RegExp(`^${escapeRe(sub)}/([^/]+)/blueprint\\.json$`);
  const tree = await getJson(`${apiBase}/repos/${slug}/git/trees/${encodeURIComponent(ref)}?recursive=1`, token);
  const ids = [];
  for (const n of (tree && tree.tree) || []) {
    const m = n.path && n.path.match(scanRe);
    if (m) ids.push(m[1]);
  }
  if (tree && tree.truncated) {
    // 目录树过大被 GitHub 截断——提示改用 catalog.json（一次拿全）。
    throw new Error('git tree 被 GitHub 截断（库过大）；请在库根/子目录提供 catalog.json 以列出蓝图。');
  }
  return {
    source: 'scan',
    blueprints: ids.sort().map((id) => ({ id, title: id, description: '', category: '', tags: [] })),
  };
}

// 流式从「GitHub 风格 tarball」（顶层 {owner}-{repo}-{sha}/）里只解出所选 <subdir>/<id>/** 到 destDir。
// destDir/<id>/... 落盘（destDir 即将成为成品包的 blueprints/user）。与 HTTP 解耦，便于单测。
function extractSelected(readable, ids, destDir, log = console.log, subdir = 'blueprints') {
  const want = new Set(ids);
  const got = new Set();
  const sub = normSubdir(subdir);
  const re = new RegExp(`^${escapeRe(sub)}/([^/]+)/(.*)$`);
  fs.mkdirSync(destDir, { recursive: true });
  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (e) => { if (!done) { done = true; reject(e); } };
    const extract = tar.extract();
    readable.on('error', fail);
    extract.on('error', fail);
    extract.on('entry', (header, stream, next) => {
      // 归档顶层是 {owner}-{repo}-{sha}/；剥掉首段。
      const rel = header.name.split('/').slice(1).join('/');
      const m = rel.match(re);
      if (!m || !want.has(m[1]) || header.type !== 'file' || !m[2]) {
        stream.on('end', next); stream.resume(); return;
      }
      got.add(m[1]);
      const outPath = path.join(destDir, m[1], m[2]);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const ws = fs.createWriteStream(outPath);
      ws.on('error', fail);
      ws.on('finish', next);
      stream.on('error', fail);
      stream.pipe(ws);
    });
    extract.on('finish', () => {
      if (done) return;
      done = true;
      const missing = ids.filter((id) => !got.has(id));
      log(`[github] 拉取完成：${got.size}/${ids.length} 个蓝图` + (missing.length ? `（缺: ${missing.join(', ')}）` : ''));
      resolve({ fetched: [...got], missing });
    });
    readable.pipe(zlib.createGunzip()).on('error', fail).pipe(extract);
  });
}

// 拉取所选蓝图到 destDir（destDir 即将成为成品包的 blueprints/user）。返回 { fetched, missing }。
// subdir：库内蓝图所在子目录（默认 blueprints）。
function fetchBlueprints(spec, ref, ids, destDir, token, log = console.log, subdir = 'blueprints') {
  const { apiBase, slug } = parseRepo(spec);
  const url = `${apiBase}/repos/${slug}/tarball/${encodeURIComponent(ref)}`;
  return new Promise((resolve, reject) => {
    get(url, token, (res, sc) => {
      if (sc < 200 || sc >= 300) {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => reject(new Error(`GitHub tarball ${sc}: ${Buffer.concat(chunks).toString('utf8').slice(0, 300)}`)));
        return;
      }
      extractSelected(res, ids, destDir, log, subdir).then(resolve, reject);
    }, reject);
  });
}

// 「缺则下载」：从某 release 下载匹配 pattern 的基础包资产到 destDir，返回本地路径。
// 公私库皆可（asset 的 API url + Accept:octet-stream + token；跨 host 重定向自动丢 token）。
function downloadReleaseAsset(spec, tag, pattern, destDir, token, log = console.log, onProgress) {
  const { apiBase, slug } = parseRepo(spec);
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  return getJson(`${apiBase}/repos/${slug}/releases/tags/${encodeURIComponent(tag)}`, token).then((rel) => {
    const asset = (rel.assets || []).find((a) => re.test(a.name));
    if (!asset) throw new Error(`release ${tag} 无匹配资产：${pattern}`);
    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, asset.name);
    return new Promise((resolve, reject) => {
      get(asset.url, token, (res, sc) => {
        if (sc < 200 || sc >= 300) {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => reject(new Error(`asset ${sc}: ${Buffer.concat(chunks).toString('utf8').slice(0, 200)}`)));
          return;
        }
        // 进度：优先 content-length，缺则回退 release JSON 里的 asset.size。按整百分比变化上报，避免刷屏。
        const total = Number(res.headers['content-length']) || asset.size || 0;
        let received = 0, lastPct = -1;
        if (onProgress) {
          res.on('data', (c) => {
            received += c.length;
            const pct = total ? Math.floor((received / total) * 100) : -1;
            if (pct !== lastPct) { lastPct = pct; onProgress({ received, total, pct }); }
          });
        }
        const ws = fs.createWriteStream(dest);
        res.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', () => { log(`[github] 下载基础包 → ${asset.name}`); resolve(dest); });
        res.pipe(ws);
      }, reject, { accept: 'application/octet-stream' });
    });
  });
}

module.exports = { parseRepo, resolveRef, listTags, getCatalog, fetchBlueprints, extractSelected, downloadReleaseAsset };

// --- CLI（手测）：
//   node github.js tags <repo> [token]
//   node github.js catalog <repo> <ref> [token]
//   node github.js fetch <repo> <ref> <id,id,...> <destDir> [token]
if (require.main === module) {
  const [cmd, repo, a, b, c] = process.argv.slice(2);
  (async () => {
    if (cmd === 'tags') console.log(JSON.stringify(await listTags(repo, a), null, 2));
    else if (cmd === 'catalog') console.log(JSON.stringify(await getCatalog(repo, a, b), null, 2));
    else if (cmd === 'fetch') console.log(JSON.stringify(await fetchBlueprints(repo, a, b.split(','), c, process.argv[7]), null, 2));
    else { console.error('用法: node github.js tags|catalog|fetch ...'); process.exit(2); }
  })().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}
