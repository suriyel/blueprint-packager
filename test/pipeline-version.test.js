'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { parseWinVersion, parseLinuxVersion } = require('../src/pipeline');

test('parseWinVersion: with-linux 变体名解析出版本', () => {
  assert.strictEqual(parseWinVersion('cancong Portable 0.0.1 with-linux.exe'), '0.0.1');
});

test('parseWinVersion: 普通便携 exe 名解析出版本', () => {
  assert.strictEqual(parseWinVersion('cancong Portable 1.2.3.exe'), '1.2.3');
  assert.strictEqual(parseWinVersion('acme Portable 2.0.0-rc1.exe'), '2.0.0-rc1');
});

test('parseWinVersion: 带完整路径也只看 basename', () => {
  assert.strictEqual(parseWinVersion('D:/x/dist-electron/cancong Portable 0.0.1 with-linux.exe'), '0.0.1');
});

test('parseWinVersion: 无法解析 → null', () => {
  assert.strictEqual(parseWinVersion('cancong.exe'), null);
  assert.strictEqual(parseWinVersion('random.tar.gz'), null);
  assert.strictEqual(parseWinVersion(''), null);
  assert.strictEqual(parseWinVersion(null), null);
});

test('parseLinuxVersion: 仍能从 tar.gz 名解析（保留能力）', () => {
  assert.strictEqual(parseLinuxVersion('cancong-server-0.0.1-linux-x64.tar.gz'), '0.0.1');
  assert.strictEqual(parseLinuxVersion('nope.exe'), null);
});
