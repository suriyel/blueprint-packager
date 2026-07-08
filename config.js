'use strict';
// config.js — 极简可持久化配置（库地址/PAT/基础包源/输出目录）。
// 写盘路径须可写：打包态 electron-main 设 PACKAGER_DATA_DIR 到 exe 同级 data/；dev 落 packager/.data/。

const fs = require('fs');
const path = require('path');

const DIR = process.env.PACKAGER_DATA_DIR || path.join(__dirname, '.data');
const FILE = path.join(DIR, 'config.json');

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; }
}

function save(patch) {
  const next = { ...load(), ...patch };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2));
  return next;
}

// 对外脱敏：不回传明文 token，只报是否已配（含每源 token）。
function publicView() {
  const c = load();
  const sources = Array.isArray(c.sources) ? c.sources.map((s) => ({
    repo: s.repo || '', ref: s.ref || '', subdir: s.subdir || '', hasToken: !!s.token,
  })) : [];
  return {
    sources,
    baseRepo: c.baseRepo || '',
    outDir: c.outDir || '',
    baseDir: c.baseDir || '',
    hasToken: !!c.token,
  };
}

module.exports = { load, save, publicView, DIR, FILE };
