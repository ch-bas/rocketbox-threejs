// node --test 'pipeline/*.test.mjs'
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertFreeSpace, downloadFile, pendingBytes } from './download-file.mjs';

const HOSTS = ['https://raw.example/', 'https://media.example/'];
const ok = (body = 'abc') => ({ ok: true, status: 200, body: new Response(body).body });
const httpError = (status) => ({ ok: false, status, body: null });
const verify = async () => {};
const isValid = async () => false;
const noSleep = async () => {};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'download-file-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const fileIn = (dir, over = {}) => ({ remote: 'a/b.tga', local: join(dir, 'b.tga'), size: 3, ...over });

test('a local write error is reported as it is, without retrying', async (t) => {
  const dir = fixture(t);
  // The destination is a non-empty folder, so the rename fails locally
  // (EISDIR/ENOTDIR) the way a read-only cache folder fails the write.
  mkdirSync(join(dir, 'b.tga'));
  writeFileSync(join(dir, 'b.tga', 'keep'), 'x');
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return ok();
  };
  await assert.rejects(
    downloadFile(fileIn(dir), { hosts: HOSTS, verify, isValid, fetchImpl, sleepImpl: noSleep }),
    (err) => ['EACCES', 'EISDIR', 'ENOTDIR'].includes(err.code),
  );
  assert.equal(urls.length, 1);
});

test('a file without an lfsOid never tries the LFS host, and a 404 is not retried', async (t) => {
  const dir = fixture(t);
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return httpError(404);
  };
  await assert.rejects(
    downloadFile(fileIn(dir), { hosts: HOSTS, verify, isValid, fetchImpl, sleepImpl: noSleep }),
    /HTTP 404 for https:\/\/raw\.example\/a\/b\.tga/,
  );
  assert.deepEqual(urls, ['https://raw.example/a/b.tga']);
});

test('for an lfsOid file the LFS host 404 does not hide the earlier error', async (t) => {
  const dir = fixture(t);
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return url.startsWith(HOSTS[1]) ? httpError(404) : httpError(500);
  };
  await assert.rejects(
    downloadFile(fileIn(dir, { lfsOid: 'abc123' }), { hosts: HOSTS, verify, isValid, fetchImpl, sleepImpl: noSleep }),
    /HTTP 500/,
  );
  assert.ok(urls.some((u) => u.startsWith(HOSTS[1])));
});

test('a network error is retried and the file lands in place', async (t) => {
  const dir = fixture(t);
  let calls = 0;
  const fetchImpl = async () => (++calls === 1 ? httpError(500) : ok());
  const file = fileIn(dir);
  assert.equal(await downloadFile(file, { hosts: HOSTS, verify, isValid, fetchImpl, sleepImpl: noSleep }), 'downloaded');
  assert.equal(calls, 2);
  assert.equal(readFileSync(file.local, 'utf8'), 'abc');
  assert.equal(existsSync(`${file.local}.part`), false);
});

test('pendingBytes counts only the files not already valid, and free space is compared with it', async (t) => {
  const dir = fixture(t);
  const done = fileIn(dir, { local: join(dir, 'done.tga') });
  writeFileSync(done.local, 'abc');
  const todo = fileIn(dir, { local: join(dir, 'todo.tga'), size: 10 });
  const valid = async (path) => path === done.local;
  assert.equal(await pendingBytes([done, todo], valid), 10);

  const statfsImpl = async () => ({ bavail: 1, bsize: 4096 });
  await assertFreeSpace(dir, 4096, statfsImpl);
  await assert.rejects(assertFreeSpace(dir, 4097, statfsImpl), /not enough free space.*4097 bytes still to download, 4096 bytes free/);
});
