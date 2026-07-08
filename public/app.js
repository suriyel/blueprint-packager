// packager 多源向导前端：预设/历史(记忆) + 管理 N 个蓝图源 → 各自载入勾选 → 指基础包/输出 → 构建(SSE)。
const $ = (id) => document.getElementById(id);
const native = window.packagerAPI; // 仅 electron
const sources = []; // { root, repo, ref, subdir, token, selected:Set, bps:[], wantIds:string[]|null }
// 基础包内已有蓝图（识别后默认全勾选保留；随 build 以 keepBundled 携带）。inspected: 是否点过「识别」。
const bundled = { selected: new Set(), bps: [], wantIds: null, inspected: false };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function api(path, opts) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const setErr = (id, m) => { $(id).textContent = m || ''; };

// ---- 源行 ----
function addSource(preset = {}) {
  const src = { repo: preset.repo || '', ref: preset.ref || '', subdir: preset.subdir || '', token: '', selected: new Set(), bps: [], wantIds: Array.isArray(preset.ids) ? preset.ids : null };
  const root = document.createElement('div');
  root.className = 'src';
  root.innerHTML = `
    <div class="grid">
      <div><label>库地址 owner/repo 或 URL</label><input type="text" class="f-repo" placeholder="acme/blueprints"></div>
      <div><label>分支/标签/commit</label><input type="text" class="f-ref" placeholder="main / v1.0 / sha"></div>
      <div><label>子目录</label><input type="text" class="f-subdir" placeholder="blueprints"></div>
      <div><label>PAT（私有库）</label><input type="password" class="f-token" placeholder="留空/沿用"></div>
      <button class="btn small f-load">载入蓝图</button>
      <button class="btn ghost small f-del">删除</button>
    </div>
    <div class="hint f-status"></div>
    <div class="checks f-checks" style="display:none"></div>`;
  const q = (c) => root.querySelector(c);
  q('.f-repo').value = src.repo; q('.f-ref').value = src.ref; q('.f-subdir').value = src.subdir;
  q('.f-load').onclick = () => loadCatalog(src, root);
  q('.f-del').onclick = () => { const i = sources.indexOf(src); if (i >= 0) sources.splice(i, 1); root.remove(); updateCount(); };
  src.root = root;
  sources.push(src);
  $('sources').appendChild(root);
  return src;
}

async function loadCatalog(src, root) {
  const q = (c) => root.querySelector(c);
  src.repo = q('.f-repo').value.trim(); src.ref = q('.f-ref').value.trim();
  src.subdir = q('.f-subdir').value.trim() || 'blueprints'; src.token = q('.f-token').value;
  setErr('s1err', '');
  if (!src.repo || !src.ref) { q('.f-status').textContent = '需填库地址 + 分支/标签'; return; }
  q('.f-status').textContent = '载入中…';
  try {
    const url = `/api/catalog?repo=${encodeURIComponent(src.repo)}&ref=${encodeURIComponent(src.ref)}&subdir=${encodeURIComponent(src.subdir)}&token=${encodeURIComponent(src.token)}`;
    const { source, blueprints } = await api(url);
    src.bps = blueprints;
    if (src.wantIds) {
      // 复现预设/历史：只勾选保存过的 id，缺失的提示出来
      const avail = new Set(blueprints.map((b) => b.id));
      src.selected = new Set(src.wantIds.filter((id) => avail.has(id)));
      const missing = src.wantIds.filter((id) => !avail.has(id));
      q('.f-status').innerHTML = `<span class="ok">✓ ${blueprints.length} 个蓝图，已勾选 ${src.selected.size}</span>` + (missing.length ? ` <span style="color:var(--err)">（该 tag 已无: ${esc(missing.join(', '))}）</span>` : '');
      src.wantIds = null;
    } else {
      src.selected = new Set(blueprints.map((b) => b.id));
      q('.f-status').innerHTML = `<span class="ok">✓ ${blueprints.length} 个蓝图（${source === 'catalog' ? 'catalog.json' : '目录扫描'}）</span>`;
    }
    renderChecks(src, root);
  } catch (e) { q('.f-status').textContent = ''; setErr('s1err', `[${src.repo}] ${e.message}`); }
}

function renderChecks(src, root) {
  const box = root.querySelector('.f-checks');
  box.style.display = ''; box.innerHTML = '';
  for (const b of src.bps) {
    const item = document.createElement('label');
    item.className = 'item';
    item.innerHTML = `<input type="checkbox"${src.selected.has(b.id) ? ' checked' : ''}><span><b>${esc(b.title || b.id)}</b> <span class="meta">${esc(b.id)}${b.category ? ' · ' + esc(b.category) : ''}</span>${b.description ? `<div class="meta">${esc(b.description)}</div>` : ''}</span>`;
    const cb = item.querySelector('input');
    cb.onchange = () => { cb.checked ? src.selected.add(b.id) : src.selected.delete(b.id); updateCount(); };
    box.appendChild(item);
  }
  updateCount();
}
function updateCount() {
  const n = sources.reduce((a, s) => a + s.selected.size, 0);
  const nb = bundled.selected.size;
  $('selCount').textContent = `已选 ${n + nb} 个蓝图（${sources.length} 个源${nb ? ` · 含内置 ${nb}` : ''}）`;
}

// ---- 基础包内已有蓝图：识别 + 复选（默认全勾保留）----
async function inspectBase() {
  const p = $('baseWin').value.trim();
  setErr('s2err', '');
  if (!p) { $('bundledStatus').innerHTML = '<span style="color:var(--err)">请先填/浏览/下载基础便携 exe</span>'; return; }
  $('bundledStatus').textContent = '识别中…（解包扫描，稍候）'; $('inspectBase').disabled = true;
  try {
    const { blueprints, hasProvenance } = await api('/api/base-catalog', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: { win: p } }),
    });
    bundled.bps = blueprints; bundled.inspected = true;
    if (bundled.wantIds) {
      // 复现预设/历史：只勾选保存过的 id，缺失的提示出来
      const avail = new Set(blueprints.map((b) => b.id));
      bundled.selected = new Set(bundled.wantIds.filter((id) => avail.has(id)));
      const miss = bundled.wantIds.filter((id) => !avail.has(id));
      $('bundledStatus').innerHTML = `<span class="ok">✓ 识别到 ${blueprints.length} 个内置蓝图，已勾选 ${bundled.selected.size}</span>` + (miss.length ? ` <span style="color:var(--err)">（基础包内已无: ${esc(miss.join(', '))}）</span>` : '');
      bundled.wantIds = null;
    } else {
      bundled.selected = new Set(blueprints.map((b) => b.id));
      $('bundledStatus').innerHTML = blueprints.length
        ? `<span class="ok">✓ 识别到 ${blueprints.length} 个内置蓝图，默认全部保留${hasProvenance ? '（含来源锁）' : ''}</span>`
        : '<span>基础包内无内置蓝图</span>';
    }
    renderBundledChecks();
  } catch (e) { $('bundledStatus').textContent = ''; setErr('s2err', '识别包内蓝图失败：' + e.message); }
  finally { $('inspectBase').disabled = false; }
}

function renderBundledChecks() {
  const box = $('bundledChecks');
  box.style.display = bundled.bps.length ? '' : 'none';
  box.innerHTML = '';
  for (const b of bundled.bps) {
    const item = document.createElement('label');
    item.className = 'item';
    item.innerHTML = `<input type="checkbox"${bundled.selected.has(b.id) ? ' checked' : ''}><span><b>${esc(b.title || b.id)}</b> <span class="meta">${esc(b.id)}${b.category ? ' · ' + esc(b.category) : ''}</span>${b.description ? `<div class="meta">${esc(b.description)}</div>` : ''}</span>`;
    const cb = item.querySelector('input');
    cb.onchange = () => { cb.checked ? bundled.selected.add(b.id) : bundled.selected.delete(b.id); updateCount(); };
    box.appendChild(item);
  }
  updateCount();
}

// ---- 环境变量行（放法一：随成品种子 .env 预置；按机密——仅 build 携带，不存预设/历史）----
function addEnvRow(k = '', v = '') {
  const row = document.createElement('div');
  row.className = 'row envrow';
  row.style.marginBottom = '6px';
  row.innerHTML = `
    <input type="text" class="env-k" placeholder="KEY" style="flex:1" />
    <input type="password" class="env-v" placeholder="value" style="flex:2" />
    <button class="btn ghost small env-show" type="button" title="显示/隐藏">👁</button>
    <button class="btn ghost small env-del" type="button">删除</button>`;
  row.querySelector('.env-k').value = k;
  row.querySelector('.env-v').value = v;
  row.querySelector('.env-show').onclick = () => { const vi = row.querySelector('.env-v'); vi.type = vi.type === 'password' ? 'text' : 'password'; };
  row.querySelector('.env-del').onclick = () => row.remove();
  $('envRows').appendChild(row);
}
function collectEnv() {
  const env = {};
  for (const row of document.querySelectorAll('#envRows .envrow')) {
    const k = row.querySelector('.env-k').value.trim();
    if (k) env[k] = row.querySelector('.env-v').value;
  }
  return env;
}

// ---- 组配置快照（build 与 存预设共用）；withTokens 仅 build 用 ----
function collectPayload({ withTokens } = {}) {
  const built = sources.map((s) => {
    const o = { repo: s.repo, ref: s.ref, subdir: s.subdir, ids: [...s.selected] };
    if (withTokens) o.token = s.token;
    return o;
  }).filter((s) => s.repo && s.ref && s.ids.length);
  const payload = {
    sources: built,
    keepBundled: [...bundled.selected],
    base: { win: $('baseWin').value.trim() },
    platforms: { win: $('pWin').checked },
    outDir: $('outDir').value.trim(), label: $('label').value.trim(), version: $('version').value.trim(),
    collisionPolicy: $('collision').value, baseRepo: $('baseRepo').value.trim(), baseTag: $('baseTag').value.trim(),
  };
  // env 按机密：仅 build（withTokens）携带，绝不进预设/历史。
  if (withTokens) { const env = collectEnv(); if (Object.keys(env).length) payload.env = env; }
  return payload;
}

// ---- 载入预设/历史 → 复现整个向导 ----
function applyConfig(payload) {
  if (!payload) return;
  sources.splice(0).forEach((s) => s.root && s.root.remove());
  $('sources').innerHTML = '';
  $('envRows').innerHTML = ''; // env 按机密不持久化，载入预设/历史时清空（无值可回填）
  // 内置蓝图：清空后按 keepBundled 记为 wantIds，若已回填基础 exe 路径则自动识别并按交集回勾。
  bundled.selected = new Set(); bundled.bps = []; bundled.inspected = false;
  bundled.wantIds = Array.isArray(payload.keepBundled) ? payload.keepBundled : null;
  $('bundledStatus').textContent = '';
  renderBundledChecks();
  const b = payload.base || {};
  $('baseWin').value = b.win || '';
  if (bundled.wantIds && $('baseWin').value.trim()) inspectBase();
  const pf = payload.platforms || {};
  $('pWin').checked = pf.win !== false; // 旧历史/预设可能无 win 字段，默认勾选
  $('label').value = payload.label || ''; $('version').value = payload.version || '';
  if (payload.collisionPolicy) $('collision').value = payload.collisionPolicy;
  $('outDir').value = payload.outDir || '';
  if (payload.baseRepo != null) $('baseRepo').value = payload.baseRepo || '';
  if (payload.baseTag != null) $('baseTag').value = payload.baseTag || '';
  const srcs = Array.isArray(payload.sources) ? payload.sources : [];
  if (!srcs.length) { addSource(); return; }
  for (const s of srcs) {
    const src = addSource({ repo: s.repo, ref: s.ref, subdir: s.subdir, ids: s.ids });
    loadCatalog(src, src.root); // 异步：按 wantIds 自动勾选
  }
  updateCount();
}

// ---- 预设列表 ----
async function loadPresets() {
  try {
    const list = await api('/api/presets');
    const box = $('presetList');
    if (!list.length) { box.innerHTML = '<div class="mem-empty">暂无预设</div>'; return; }
    box.innerHTML = '';
    for (const p of list) {
      const row = document.createElement('div'); row.className = 'mem-row';
      row.innerHTML = `<span class="grow"><b>${esc(p.name)}</b> <span class="sub2">${esc(p.summary)}</span></span><button class="btn ghost small">载入</button><button class="btn ghost small">删除</button>`;
      const btns = row.querySelectorAll('button');
      btns[0].onclick = async () => { try { const full = await api('/api/presets/' + p.id); applyConfig(full.payload); $('s0msg').innerHTML = `<span class="ok">已载入预设「${esc(p.name)}」——可改基础包路径后构建</span>`; } catch (e) { $('s0msg').textContent = e.message; } };
      btns[1].onclick = async () => { try { await api('/api/presets/' + p.id, { method: 'DELETE' }); loadPresets(); } catch (e) { $('s0msg').textContent = e.message; } };
      box.appendChild(row);
    }
  } catch (_) { /* 忽略 */ }
}

// ---- 历史列表 ----
async function loadHistoryList() {
  try {
    const list = await api('/api/history');
    const box = $('historyList');
    if (!list.length) { box.innerHTML = '<div class="mem-empty">暂无历史</div>'; return; }
    box.innerHTML = '';
    for (const h of list) {
      let t = h.ranAt; try { t = new Date(h.ranAt).toLocaleString(); } catch (_) {}
      const plats = h.platforms && h.platforms.win ? 'win' : '';
      const ok = h.result && h.result.ok;
      const mark = ok ? '<span class="ok">✓</span>' : '<span style="color:var(--err)">✗</span>';
      const row = document.createElement('div'); row.className = 'mem-row';
      row.innerHTML = `<span class="grow">${mark} <span class="sub2">${esc(t)}</span> ${esc(h.label || '')} <span class="sub2">${esc(h.summary)}${plats ? ' · ' + plats : ''}</span></span><button class="btn ghost small">载入配置</button>`;
      row.querySelector('button').onclick = async () => { try { const full = await api('/api/history/' + h.id); applyConfig(full.payload); $('s0msg').innerHTML = '<span class="ok">已载入该次历史配置</span>'; } catch (e) { $('s0msg').textContent = e.message; } };
      box.appendChild(row);
    }
  } catch (_) { /* 忽略 */ }
}

$('savePreset').addEventListener('click', async () => {
  const name = $('presetName').value.trim();
  if (!name) { $('s0msg').textContent = '请先填预设名'; return; }
  const payload = collectPayload({ withTokens: false });
  if (!payload.sources.length) { $('s0msg').textContent = '没有已载入并勾选蓝图的源'; return; }
  try {
    await api('/api/presets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, payload }) });
    $('presetName').value = ''; $('s0msg').innerHTML = `<span class="ok">已保存预设「${esc(name)}」</span>`; loadPresets();
  } catch (e) { $('s0msg').textContent = e.message; }
});
$('clearHistory').addEventListener('click', async () => { try { await api('/api/history', { method: 'DELETE' }); loadHistoryList(); } catch (_) {} });

// ---- 基础包选择 / 下载 ----
if (!native) document.querySelectorAll('.pick').forEach((b) => (b.style.display = 'none'));
document.querySelectorAll('.pick').forEach((b) => b.addEventListener('click', async () => {
  const p = b.dataset.dir ? await native.pickDir()
    : await native.pickFile([{ name: 'base', extensions: [b.dataset.ext || '*', '*'] }]);
  if (p) $(b.dataset.target).value = p;
}));
// 下载进度条：p=null 隐藏；p.connecting 不定态；p.pct>=0 精确百分比；否则（无 content-length）只报已下载量。
const fmtMB = (n) => (Number(n || 0) / 1048576).toFixed(1) + ' MB';
function setDlProgress(p) {
  const bar = $('dlbar'), fill = $('dlbarFill'), txt = $('dlbarText');
  if (!p) { bar.style.display = 'none'; fill.className = 'fill'; fill.style.width = '0'; txt.textContent = ''; return; }
  bar.style.display = 'flex';
  if (p.connecting) { fill.className = 'fill indet'; txt.textContent = '连接中…'; return; }
  if (p.pct >= 0) { fill.className = 'fill'; fill.style.width = p.pct + '%'; txt.textContent = `${fmtMB(p.received)} / ${fmtMB(p.total)}（${p.pct}%）`; }
  else { fill.className = 'fill indet'; txt.textContent = `已下载 ${fmtMB(p.received)}`; }
}
document.querySelectorAll('.dl').forEach((b) => b.addEventListener('click', async () => {
  const plat = b.dataset.plat;
  setErr('s2err', '');
  const baseRepo = $('baseRepo').value.trim(); const baseTag = $('baseTag').value.trim();
  if (!baseRepo) { setErr('s2err', '请先填「基础包发布库 baseRepo」再点下载（例：acme/cancong-releases）'); $('baseRepo').focus(); return; }
  if (!baseTag) { setErr('s2err', '请先填 release tag 再点下载（例：v0.0.1）'); $('baseTag').focus(); return; }
  const old = b.textContent; b.textContent = '下载中…'; b.disabled = true;
  setDlProgress({ connecting: true });
  try {
    const { jobId } = await api('/api/download-base', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: plat, tag: baseTag, baseRepo, token: $('baseToken').value.trim() }) });
    const filePath = await new Promise((resolve, reject) => {
      const es = new EventSource('/api/download-base/' + jobId + '/stream');
      es.addEventListener('progress', (e) => setDlProgress(JSON.parse(e.data)));
      es.addEventListener('done', (e) => { es.close(); resolve(JSON.parse(e.data).path); });
      es.addEventListener('error', (e) => { es.close(); reject(new Error(e.data ? JSON.parse(e.data) : '连接中断')); });
    });
    $({ win: 'baseWin' }[plat]).value = filePath;
  } catch (e) { setErr('s2err', e.message); } finally { b.textContent = old; b.disabled = false; setDlProgress(null); }
}));

// ---- 构建 ----
$('build').addEventListener('click', async () => {
  setErr('s2err', ''); setErr('s1err', '');
  const body = collectPayload({ withTokens: true });
  const keptN = body.keepBundled ? body.keepBundled.length : 0;
  if (!body.sources.length && !keptN) { setErr('s1err', '没有已勾选的蓝图（git 源或基础包内置至少择一）'); return; }
  if (!$('outDir').value.trim()) { setErr('s2err', '请填输出目录'); $('outDir').focus(); return; }
  if ($('pWin').checked && !$('baseWin').value.trim()) { setErr('s2err', '已勾选 Windows，请提供基础便携 exe（可用上面的「浏览」或「下载」）'); $('baseWin').focus(); return; }
  // 安全网：基础 exe 已填但从未「识别包内蓝图」→ 本次重封会丢弃基础包自带蓝图，二次确认。
  if ($('pWin').checked && $('baseWin').value.trim() && !bundled.inspected &&
      !confirm('未识别「基础包内已有蓝图」。\n继续会丢弃基础包原本自带的蓝图（成品只留本次从 git 源勾选的）。\n如需保留请先点「识别包内蓝图」。\n\n仍要继续吗？')) return;

  // 记住「最后一次」（预填；token 由后端抹）
  await api('/api/config', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sources: body.sources.map((s) => ({ repo: s.repo, ref: s.ref, subdir: s.subdir })), baseRepo: body.baseRepo, outDir: body.outDir }) }).catch(() => {});

  $('s3').style.display = ''; $('log').textContent = ''; $('outs').innerHTML = '';
  $('build').disabled = true; $('buildHint').textContent = '构建中…';
  const log = (m, cls) => { const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = m; $('log').appendChild(d); $('log').scrollTop = $('log').scrollHeight; };
  try {
    const { jobId } = await api('/api/build', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const es = new EventSource('/api/build/' + jobId + '/stream');
    es.addEventListener('log', (e) => log(JSON.parse(e.data)));
    es.addEventListener('done', (e) => {
      const r = JSON.parse(e.data); es.close(); log('✓ 完成', 'ok');
      $('outs').innerHTML = '<b>成品：</b>' + r.outputs.map((p) => `<div><code>${esc(p)}</code></div>`).join('') +
        `<div class="hint">聚合 ${r.blueprints.length} 个蓝图：${esc(r.blueprints.join(', '))}</div>`;
      $('build').disabled = false; $('buildHint').innerHTML = '<span class="ok">构建成功</span>'; loadHistoryList();
    });
    es.addEventListener('error', (e) => {
      es.close(); const msg = e.data ? JSON.parse(e.data) : '连接中断';
      log('✗ ' + msg, 'err'); setErr('s2err', msg);
      $('build').disabled = false; $('buildHint').textContent = ''; loadHistoryList();
    });
  } catch (e) { setErr('s2err', e.message); $('build').disabled = false; $('buildHint').textContent = ''; }
});

// ---- 预填 + 记忆 ----
api('/api/config').then((c) => {
  $('outDir').value = c.outDir || '';
  $('baseRepo').value = c.baseRepo || '';
  if (Array.isArray(c.sources) && c.sources.length) c.sources.forEach((s) => addSource(s));
  else addSource();
}).catch(() => addSource());
loadPresets();
loadHistoryList();

$('addSource').addEventListener('click', () => addSource());
$('addEnvVar').addEventListener('click', () => addEnvRow());
$('inspectBase').addEventListener('click', inspectBase);
