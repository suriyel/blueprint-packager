'use strict';
// src/env-inject.js — 构建全局环境变量 → 成品种子 .env（放法一）。
//
// 纯函数、无 IO，便于单测；pipeline 调用它校验键名并生成 .env 文本，再由
// repack-win / inject-linux 把文本落到成品根级（Win: resources/.env；Linux: 归档顶层 .env）。
// cancong 侧启动时把该 .env 一并播种到数据目录并经 dotenv 读取（见 CANCONG-RUNTIME-CONTRACT.md）。

// 合法 env 变量名：字母/下划线开头，后接字母数字下划线（POSIX 名字约定，dotenv/子进程通吃）。
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// 校验 env 键。返回 { ok, invalid:[key,...] }。空/非对象视作合法空集。
function validateEnvKeys(env) {
  if (!env || typeof env !== 'object') return { ok: true, invalid: [] };
  const invalid = Object.keys(env).filter((k) => !ENV_KEY_RE.test(k));
  return { ok: invalid.length === 0, invalid };
}

// 单行化 + 只在必要时加双引号（dotenv 双引号内除 \n/\r 外原样保留，故 Windows 反斜杠路径安全）。
// 去掉 CR/LF（会破坏 dotenv 行语义）与内嵌双引号（dotenv v16 无法可靠还原转义双引号）——
// 种子 .env 只放非机密单行配置项（程序路径/端口/代理），这些约束不影响真实用途。
function formatValue(v) {
  const s = String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').replace(/"/g, '');
  return (s === '' || /[\s#]/.test(s)) ? '"' + s + '"' : s;
}

// 生成 dotenv 文本。返回 null 表示无变量（调用方据此决定是否落文件）。
// header（可选）作为顶部注释行。键顺序 = 传入顺序（Object.keys 保序）。
function formatDotenv(env, header) {
  if (!env || typeof env !== 'object') return null;
  const keys = Object.keys(env);
  if (!keys.length) return null;
  const lines = [];
  if (header) for (const h of String(header).split('\n')) lines.push('# ' + h);
  for (const k of keys) lines.push(`${k}=${formatValue(env[k])}`);
  return lines.join('\n') + '\n';
}

module.exports = { validateEnvKeys, formatDotenv, ENV_KEY_RE };
