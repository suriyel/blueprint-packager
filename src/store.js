'use strict';
// src/store.js — 命名预设(记忆) + 构建历史持久化。复用 config.js 的 .data 目录；**token 一律不落盘**。
//   presets.json  [{id,name,savedAt,updatedAt,payload}]
//   history.json  [{id,ranAt,payload,result}]（cap 最近 HISTORY_CAP 条，超则裁最旧）

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DIR } = require('../config');

const PRESETS = path.join(DIR, 'presets.json');
const HISTORY = path.join(DIR, 'history.json');
const HISTORY_CAP = 100;

function readArr(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function writeArr(file, arr) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(arr, null, 2));
}

// 去 token（sources[].token + 顶层 token）与 env——预设/历史绝不落敏感项（纵深防护，镜像 config.publicView 口径）。
// env 按机密处理（放法一）：仅打包时注入成品种子 .env，绝不随预设/历史持久化。
function stripTokens(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const p = { ...payload };
  delete p.token;
  delete p.env;
  if (Array.isArray(p.sources)) p.sources = p.sources.map((s) => { const { token, ...rest } = s; return rest; });
  return p;
}

function summarize(payload) {
  const srcs = Array.isArray(payload && payload.sources) ? payload.sources : [];
  const bps = srcs.reduce((a, s) => a + (Array.isArray(s.ids) ? s.ids.length : 0), 0);
  return `${srcs.length} 源 / ${bps} 蓝图`;
}

// ---- 预设 ----
function listPresets() {
  return readArr(PRESETS).map((p) => ({ id: p.id, name: p.name, savedAt: p.savedAt, updatedAt: p.updatedAt, summary: summarize(p.payload) }));
}
function getPreset(id) { return readArr(PRESETS).find((p) => p.id === id) || null; }
function savePreset({ id, name, payload } = {}) {
  const now = new Date().toISOString();
  const arr = readArr(PRESETS);
  const clean = payload !== undefined ? stripTokens(payload) : undefined;
  let rec = id ? arr.find((p) => p.id === id) : null;
  if (rec) {
    if (name != null) rec.name = name;
    if (clean !== undefined) rec.payload = clean;
    rec.updatedAt = now;
  } else {
    rec = { id: crypto.randomUUID(), name: name || '未命名', savedAt: now, updatedAt: now, payload: clean || {} };
    arr.push(rec);
  }
  writeArr(PRESETS, arr);
  return rec;
}
function deletePreset(id) {
  const arr = readArr(PRESETS); const next = arr.filter((p) => p.id !== id);
  writeArr(PRESETS, next); return { deleted: arr.length - next.length };
}

// ---- 历史（新→旧返回） ----
function listHistory() {
  return readArr(HISTORY).slice().reverse().map((h) => ({
    id: h.id, ranAt: h.ranAt, result: h.result || {}, summary: summarize(h.payload),
    label: (h.payload && h.payload.label) || '', platforms: (h.payload && h.payload.platforms) || {},
  }));
}
function getHistory(id) { return readArr(HISTORY).find((h) => h.id === id) || null; }
function appendHistory(entry = {}) {
  const arr = readArr(HISTORY);
  const rec = { id: crypto.randomUUID(), ranAt: entry.ranAt || new Date().toISOString(), payload: stripTokens(entry.payload), result: entry.result || {} };
  arr.push(rec);
  while (arr.length > HISTORY_CAP) arr.shift();
  writeArr(HISTORY, arr);
  return rec;
}
function deleteHistory(id) {
  const arr = readArr(HISTORY); const next = arr.filter((h) => h.id !== id);
  writeArr(HISTORY, next); return { deleted: arr.length - next.length };
}
function clearHistory() { writeArr(HISTORY, []); return { ok: true }; }

module.exports = {
  listPresets, getPreset, savePreset, deletePreset,
  listHistory, getHistory, appendHistory, deleteHistory, clearHistory,
  stripTokens, summarize, PRESETS, HISTORY, HISTORY_CAP,
};
