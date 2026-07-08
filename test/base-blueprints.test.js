'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { catalogBaseUserDir } = require('../src/base-blueprints');

// 搭一个临时目录当 resources/blueprints/user：若干蓝图目录 + 一个 .provenance.json + 干扰项。
function makeUserDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-base-test-'));
  const put = (rel, obj) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj));
  };
  put('foo/blueprint.json', { id: 'foo', title: 'Foo BP', description: '一个蓝图', category: '工具', tags: ['a', 'b'] });
  put('bar/blueprint.json', { id: 'bar' });                    // 最小：title 回退到 id、tags 回退到 []
  put('notabp/README.md', 'no blueprint.json here');           // 非蓝图目录 → 跳过
  put('.provenance.json', { generatedAt: 'X', blueprints: { foo: { source: 'acme/x@main', sha: 'abc' } } });
  put('.env', 'K=v');                                          // 非目录 → 跳过
  return dir;
}

test('catalogBaseUserDir: 枚举蓝图目录、跳过非蓝图/非目录、回带 provenance', () => {
  const dir = makeUserDir();
  try {
    const { blueprints, provenance } = catalogBaseUserDir(dir);
    assert.deepStrictEqual(blueprints.map((b) => b.id), ['bar', 'foo']); // 按目录名排序
    const foo = blueprints.find((b) => b.id === 'foo');
    assert.deepStrictEqual(foo, { id: 'foo', title: 'Foo BP', description: '一个蓝图', category: '工具', tags: ['a', 'b'] });
    const bar = blueprints.find((b) => b.id === 'bar');
    assert.deepStrictEqual(bar, { id: 'bar', title: 'bar', description: '', category: '', tags: [] });
    assert.ok(provenance && provenance.blueprints && provenance.blueprints.foo);
    assert.strictEqual(provenance.blueprints.foo.sha, 'abc');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('catalogBaseUserDir: 无 .provenance.json → provenance 为 null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-base-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'only'));
    fs.writeFileSync(path.join(dir, 'only', 'blueprint.json'), JSON.stringify({ id: 'only' }));
    const { blueprints, provenance } = catalogBaseUserDir(dir);
    assert.deepStrictEqual(blueprints.map((b) => b.id), ['only']);
    assert.strictEqual(provenance, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('catalogBaseUserDir: null / 不存在目录 → 空集', () => {
  assert.deepStrictEqual(catalogBaseUserDir(null), { blueprints: [], provenance: null });
  assert.deepStrictEqual(catalogBaseUserDir(path.join(os.tmpdir(), 'definitely-nope-' + process.pid)), { blueprints: [], provenance: null });
});
