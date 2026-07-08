'use strict';
// server.js — 定制打包工具本地服务：向导 UI + 多源蓝图库查询 + 构建（SSE 进度）。
// 既可 electron 内嵌（electron-main require 拿 port），也可纯 web 跑（node packager/server.js）。

const path = require('path');
const crypto = require('crypto');
const express = require('express');

const config = require('./config');
const store = require('./src/store');
const github = require('./src/github');
const { runBuild } = require('./src/pipeline');
const { inspectBaseBlueprints } = require('./src/base-blueprints');

// 打包态资产覆盖：偏移保头重封只需 7zr（不再需要 rcedit/图标）。
const ASSETS = process.env.PACKAGER_TOOLS_7Z ? { tools7z: process.env.PACKAGER_TOOLS_7Z } : undefined;

const jobs = new Map(); // jobId → { logs, done, error, result, subs:Set<res> }

function sse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}
function pushLog(job, msg) {
  job.logs.push(msg);
  for (const res of job.subs) sse(res, 'log', msg);
}
const tokenFor = (t) => t || config.load().token || undefined;

function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/api/config', (req, res) => res.json(config.publicView()));

  app.post('/api/config', (req, res) => {
    const patch = {};
    for (const k of ['sources', 'baseRepo', 'outDir', 'baseDir', 'token']) {
      if (req.body[k] !== undefined) patch[k] = req.body[k];
    }
    if (patch.token === '') delete patch.token; // 空串不覆盖已存
    config.save(patch);
    res.json(config.publicView());
  });

  app.get('/api/tags', async (req, res) => {
    try {
      res.json({ tags: await github.listTags(req.query.repo, tokenFor(req.query.token)) });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.get('/api/catalog', async (req, res) => {
    try {
      res.json(await github.getCatalog(req.query.repo, req.query.ref, tokenFor(req.query.token), req.query.subdir || 'blueprints'));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // 识别「基础便携 exe 内已有的蓝图」→ 前端复选（默认全勾保留，见 keepBundled）。解 exe 只取 blueprints/user 子树。
  app.post('/api/base-catalog', (req, res) => {
    try {
      const p = (req.body && (req.body.path || (req.body.base && req.body.base.win))) || '';
      if (!p) throw new Error('未提供基础便携 exe 路径');
      const z7r = ASSETS && ASSETS.tools7z ? path.join(ASSETS.tools7z, '7zr.exe') : undefined;
      const { blueprints, provenance } = inspectBaseBlueprints(p, { z7r });
      res.json({ blueprints, hasProvenance: !!provenance });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // 「缺则下载」：从 baseRepo 某 release 下载指定平台基础包到本地缓存 → jobId；进度经 SSE（同 build 模式）。
  app.post('/api/download-base', (req, res) => {
    try {
      const { platform, tag } = req.body;
      const baseRepo = req.body.baseRepo || config.load().baseRepo;
      const cacheDir = req.body.destDir || config.load().baseDir || path.join(config.DIR, 'base-cache');
      const patterns = {
        win: /(Portable.*\.exe|win-unpacked.*\.zip)$/i,
      };
      if (!patterns[platform]) throw new Error(`未知平台 ${platform}`);
      if (!baseRepo) throw new Error('未填「基础包发布库 baseRepo」（用于「下载」按钮，例：acme/cancong-releases）');
      if (!tag) throw new Error('未填 release tag（例：v0.0.1）');
      const jobId = crypto.randomUUID();
      const job = { logs: [], done: false, error: null, result: null, subs: new Set(), progress: null };
      jobs.set(jobId, job);
      const onProgress = (p) => { job.progress = p; for (const r of job.subs) sse(r, 'progress', p); };
      github.downloadReleaseAsset(baseRepo, tag, patterns[platform], cacheDir, tokenFor(req.body.token), (m) => pushLog(job, m), onProgress)
        .then((file) => {
          job.done = true; job.result = { path: file };
          for (const r of job.subs) { sse(r, 'done', job.result); r.end(); }
        })
        .catch((e) => {
          job.done = true; job.error = e.message;
          for (const r of job.subs) { sse(r, 'error', e.message); r.end(); }
        });
      res.json({ jobId });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.get('/api/download-base/:id/stream', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).end();
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    if (res.flushHeaders) res.flushHeaders();
    if (job.progress) sse(res, 'progress', job.progress);
    for (const m of job.logs) sse(res, 'log', m);
    if (job.done) {
      if (job.error) sse(res, 'error', job.error); else sse(res, 'done', job.result);
      return res.end();
    }
    job.subs.add(res);
    req.on('close', () => job.subs.delete(res));
  });

  // 启动构建 → jobId；进度经 GET /api/build/:id/stream (SSE)。
  app.post('/api/build', (req, res) => {
    const jobId = crypto.randomUUID();
    const job = { logs: [], done: false, error: null, result: null, subs: new Set() };
    jobs.set(jobId, job);
    const b = req.body || {};
    const gTok = config.load().token || undefined;
    const sources = (Array.isArray(b.sources) ? b.sources : []).map((s) => ({ ...s, token: s.token || gTok }));
    // 记进历史的可复现配置快照（token 由 store.appendHistory 统一抹）。
    const histPayload = {
      sources: b.sources, base: b.base, platforms: b.platforms, outDir: b.outDir,
      label: b.label, version: b.version, collisionPolicy: b.collisionPolicy,
      keepBundled: b.keepBundled, baseRepo: b.baseRepo, baseTag: b.baseTag,
    };
    const record = (result) => {
      try { store.appendHistory({ payload: histPayload, result }); } catch (_) { /* 历史写盘失败不影响构建 */ }
    };
    runBuild({
      sources,
      base: b.base || {},
      platforms: b.platforms || {},
      outDir: b.outDir || config.load().outDir,
      label: b.label,
      version: b.version,
      collisionPolicy: b.collisionPolicy || 'reject',
      keepBundled: b.keepBundled,       // 保留的基础包内已有蓝图 id（默认前端全勾）
      env: b.env,                       // 环境变量 → 成品种子 .env（放法一）；仅 build 携带，不进历史
      assets: ASSETS,
      onProgress: (m) => pushLog(job, m),
    }).then((result) => {
      job.done = true; job.result = result;
      record({ ok: true, outputs: result.outputs, blueprints: result.blueprints });
      for (const r of job.subs) { sse(r, 'done', result); r.end(); }
    }).catch((e) => {
      job.done = true; job.error = e.message;
      record({ ok: false, error: e.message });
      for (const r of job.subs) { sse(r, 'error', e.message); r.end(); }
    });
    res.json({ jobId });
  });

  app.get('/api/build/:id/stream', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).end();
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    if (res.flushHeaders) res.flushHeaders();
    for (const m of job.logs) sse(res, 'log', m);
    if (job.done) {
      if (job.error) sse(res, 'error', job.error); else sse(res, 'done', job.result);
      return res.end();
    }
    job.subs.add(res);
    req.on('close', () => job.subs.delete(res));
  });

  // ---- 命名预设（记忆） ----
  app.get('/api/presets', (req, res) => res.json(store.listPresets()));
  app.get('/api/presets/:id', (req, res) => {
    const p = store.getPreset(req.params.id);
    if (!p) return res.status(404).json({ error: 'preset not found' });
    res.json(p);
  });
  app.post('/api/presets', (req, res) => {
    try {
      const { id, name, payload } = req.body || {};
      if (!id && !name) return res.status(400).json({ error: '缺 name' });
      res.json(store.savePreset({ id, name, payload }));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.delete('/api/presets/:id', (req, res) => res.json(store.deletePreset(req.params.id)));

  // ---- 构建历史 ----
  app.get('/api/history', (req, res) => res.json(store.listHistory()));
  app.get('/api/history/:id', (req, res) => {
    const h = store.getHistory(req.params.id);
    if (!h) return res.status(404).json({ error: 'history not found' });
    res.json(h);
  });
  app.delete('/api/history/:id', (req, res) => res.json(store.deleteHistory(req.params.id)));
  app.delete('/api/history', (req, res) => res.json(store.clearHistory()));

  return app;
}

function start(port = Number(process.env.PACKAGER_PORT) || 0) {
  return new Promise((resolve) => {
    const server = createApp().listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

module.exports = { createApp, start };

if (require.main === module) {
  start(Number(process.env.PACKAGER_PORT) || 5280).then(({ port }) => console.log(`[packager] http://127.0.0.1:${port}`));
}
