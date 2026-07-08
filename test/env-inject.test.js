'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { validateEnvKeys, formatDotenv } = require('../src/env-inject');

test('validateEnvKeys: 合法键通过', () => {
  const r = validateEnvKeys({ CLAUDE_BIN: 'x', _PRIVATE: '1', A1: '2' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.invalid, []);
});

test('validateEnvKeys: 非法键被逐一标出', () => {
  const r = validateEnvKeys({ '1BAD': 'x', 'has-dash': 'y', 'has space': 'z', GOOD: 'ok' });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.invalid.sort(), ['1BAD', 'has space', 'has-dash']);
});

test('validateEnvKeys: 空/非对象视作合法空集', () => {
  assert.deepStrictEqual(validateEnvKeys(null), { ok: true, invalid: [] });
  assert.deepStrictEqual(validateEnvKeys({}), { ok: true, invalid: [] });
});

test('formatDotenv: 空 → null', () => {
  assert.strictEqual(formatDotenv({}), null);
  assert.strictEqual(formatDotenv(null), null);
});

test('formatDotenv: 无空白值不加引号；含空白/井号值加引号', () => {
  const out = formatDotenv({ HARNESS_PORT: '5300', PROXY: 'http://p:8080' });
  assert.strictEqual(out, 'HARNESS_PORT=5300\nPROXY=http://p:8080\n');
  const q = formatDotenv({ MSG: 'a b', TAG: 'x#y' });
  assert.strictEqual(q, 'MSG="a b"\nTAG="x#y"\n');
});

test('formatDotenv: Windows 反斜杠路径原样保留（不双写反斜杠）', () => {
  const out = formatDotenv({ CLAUDE_BIN: 'C:\\Program Files\\claude.exe' });
  // 含空格 → 加引号；反斜杠原样（dotenv 双引号内仅展开 \\n/\\r）
  assert.strictEqual(out, 'CLAUDE_BIN="C:\\Program Files\\claude.exe"\n');
});

test('formatDotenv: 值内换行被单行化，内嵌双引号被去除', () => {
  const out = formatDotenv({ K: 'a\nb"c' });
  assert.strictEqual(out, 'K="a bc"\n');
});

test('formatDotenv: header 作为注释行；键保序', () => {
  const out = formatDotenv({ B: '2', A: '1' }, '默认');
  assert.strictEqual(out, '# 默认\nB=2\nA=1\n');
});
