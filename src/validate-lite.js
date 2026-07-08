'use strict';
// src/validate-lite.js
//
// 自包含轻量结构校验（**不依赖 cancong 源**）——重封器只做「不会明显把播种搞坏」的健壮性检查；
// 深度拓扑校验交给库自身 + cancong 运行时。检查：blueprint.json 可解析 + 有 id + 皮肤节点有 SKILL.md +
// 文件名合法。皮肤节点判定镜像 server-blueprint/import.js collectSkillNodeIds（稳定契约，非代码依赖）。

const fs = require('fs');
const path = require('path');

// 皮肤节点 = 非 loop（recurse body）、非 script、非 call 节点，且有 string id → 需 skills/<id>/SKILL.md。
function collectSkillNodeIds(nodes, out) {
  if (!Array.isArray(nodes)) return;
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    if (n.kind === 'loop') {
      if (n.body && Array.isArray(n.body.nodes)) collectSkillNodeIds(n.body.nodes, out);
      continue;
    }
    if (n.kind === 'script') continue;
    if (n.call && n.call.name) continue;
    if (typeof n.id === 'string' && n.id) out.push(n.id);
  }
}

const ILLEGAL = /[\x00-\x1f<>:"|?*]/; // 控制字符 + Windows 保留字符（'/' 是分隔符，由遍历处理）

function findIllegalNames(root) {
  const bad = [];
  (function walk(dir, rel) {
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const r = rel ? rel + '/' + name : name;
      if (ILLEGAL.test(name)) bad.push(r);
      const abs = path.join(dir, name);
      let st; try { st = fs.statSync(abs); } catch { continue; }
      if (st.isDirectory()) walk(abs, r);
    }
  })(root, '');
  return bad;
}

/**
 * 校验一个蓝图目录。
 * @returns {{ok:true, id:string} | {ok:false, code:string, error:string}}
 */
function validateBlueprintDir(dir) {
  const bpFile = path.join(dir, 'blueprint.json');
  if (!fs.existsSync(bpFile)) return { ok: false, code: 'missing-blueprint-json', error: '缺 blueprint.json' };
  let bp;
  try { bp = JSON.parse(fs.readFileSync(bpFile, 'utf8')); }
  catch (e) { return { ok: false, code: 'invalid-blueprint-json', error: 'blueprint.json 非法 JSON: ' + e.message }; }
  if (typeof bp.id !== 'string' || !bp.id) return { ok: false, code: 'missing-id', error: 'blueprint.json 缺 id' };

  const skillIds = [];
  collectSkillNodeIds(bp.nodes, skillIds);
  const missing = skillIds.filter((id) => !fs.existsSync(path.join(dir, 'skills', id, 'SKILL.md')));
  if (missing.length) return { ok: false, code: 'missing-skill-md', error: '皮肤节点缺 SKILL.md: ' + missing.join(', ') };

  const bad = findIllegalNames(dir);
  if (bad.length) return { ok: false, code: 'illegal-filename', error: '非法文件名: ' + bad.slice(0, 5).join(', ') };

  return { ok: true, id: bp.id };
}

module.exports = { validateBlueprintDir, collectSkillNodeIds };
