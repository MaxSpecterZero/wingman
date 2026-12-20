// Written by gpt-6-luna through Wingman on 2026-12-16 (job 5pgcc210); audited and approved by Claude.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snapshot, diffSnap, globToRe, relTo } from '../src/snapshot.mjs';

let failures = 0;
function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}: ${error?.stack ?? error}`);
  }
}

run('globToRe matches * within a path segment', () => {
  const re = globToRe('src/*.mjs');
  assert.match('src/snapshot.mjs', re);
  assert.doesNotMatch('src/nested/snapshot.mjs', re);
});

run('globToRe matches ** across path segments', () => {
  const re = globToRe('src/**/*.mjs');
  assert.match('src/nested/deep/snapshot.mjs', re);
  assert.doesNotMatch('test/nested/deep/snapshot.mjs', re);
});

run('globToRe treats a literal dot literally', () => {
  const re = globToRe('file.name');
  assert.match('file.name', re);
  assert.doesNotMatch('fileXname', re);
});

run('relTo returns forward-slash relative paths', () => {
  const root = path.join(os.tmpdir(), 'snapshot-rel-root');
  assert.equal(relTo(root, path.join(root, 'nested', 'file.txt')), 'nested/file.txt');
});

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-test-'));
try {
  run('snapshot captures root and nested files', () => {
    fs.mkdirSync(path.join(tempRoot, 'nested'));
    fs.writeFileSync(path.join(tempRoot, 'base.txt'), 'base');
    fs.writeFileSync(path.join(tempRoot, 'nested', 'keep.txt'), 'keep');
    const result = snapshot(tempRoot);
    assert.deepEqual([...result.map.keys()].sort(), ['base.txt', 'nested/keep.txt']);
    assert.equal(result.truncated, false);
  });

  run('diffSnap reports added, changed, and removed files', () => {
    const before = snapshot(tempRoot);
    fs.writeFileSync(path.join(tempRoot, 'base.txt'), 'changed content');
    fs.unlinkSync(path.join(tempRoot, 'nested', 'keep.txt'));
    fs.writeFileSync(path.join(tempRoot, 'added.txt'), 'new');
    const diff = diffSnap(before, snapshot(tempRoot));
    assert.deepEqual(diff.added, ['added.txt']);
    assert.deepEqual(diff.modified, ['base.txt']);
    assert.deepEqual(diff.deleted, ['nested/keep.txt']);
    assert.deepEqual(diff.all, ['added.txt', 'base.txt', 'nested/keep.txt']);
    assert.equal(diff.truncated, false);
  });
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

if (failures) process.exitCode = 1;
