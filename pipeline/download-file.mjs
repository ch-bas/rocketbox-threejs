// The download loop shared by pipeline/download.mjs and
// pipeline/download-anims.mjs: fetch one catalogue file to `<local>.part`,
// verify it, then rename it into place.
//
// Retries are for the network only. A local file-system error (a read-only
// cache folder, a full disk) cannot be fixed by asking the server again, so
// it stops the file at once and is the error reported. The Git LFS host
// (hosts[1]) is tried only for a file the catalogue marks with an `lfsOid`:
// for any other file it can only answer 404, and that 404 must not replace
// the real, earlier error.

import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ATTEMPTS = 6;

// Errors from the local disk, as opposed to the network or a bad download:
// retrying the request cannot change any of these.
const LOCAL_CODES = new Set([
  'EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'ENOTDIR', 'EISDIR', 'EEXIST', 'ENAMETOOLONG', 'ELOOP', 'EMLINK',
]);

export const isLocalError = (err) => LOCAL_CODES.has(err?.code);

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sizeOf(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return -1;
  }
}

async function fetchTo(url, part, fetchImpl) {
  const res = await fetchImpl(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    const err = new Error(`HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
}

/**
 * Download `file` ({ remote, local, size, lfsOid? }) from `hosts`
 * ([raw, lfs]), checking it with `verify(part, file)` before the rename.
 * Returns 'skipped' when the file already in place passes `isValid`, else
 * 'downloaded'. Throws the first error that retrying cannot fix, or the
 * last network error once the attempts run out.
 */
export async function downloadFile(file, { hosts, verify, isValid, fetchImpl = fetch, sleepImpl = defaultSleep, attempts = ATTEMPTS }) {
  if ((await sizeOf(file.local)) === file.size && (await isValid(file.local, file))) return 'skipped';
  await mkdir(dirname(file.local), { recursive: true });
  const part = `${file.local}.part`;
  // Only a file in Git LFS can be on the LFS host; the rest get raw alone.
  const usable = file.lfsOid ? hosts : hosts.slice(0, 1);
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    // Alternate hosts after the first failures on raw.githubusercontent.com.
    const host = usable[attempt < 3 ? 0 : attempt % usable.length];
    try {
      await fetchTo(host + encodePath(file.remote), part, fetchImpl);
      await verify(part, file);
      await rename(part, file.local);
      return 'downloaded';
    } catch (err) {
      await rm(part, { force: true }).catch(() => {});
      if (isLocalError(err)) throw err;
      // A 404 from the LFS host says nothing about the earlier failure,
      // which is the one worth reporting.
      if (!(err.status === 404 && host === hosts[1] && lastError)) lastError = err;
      // A 404 will still be a 404 on the next try, on either host.
      if (err.status === 404 && (usable.length === 1 || host === hosts[1])) break;
      if (attempt === attempts - 1) break;
      await sleepImpl(Math.min(60_000, 1000 * 2 ** attempt) + Math.random() * 500);
    }
  }
  throw lastError;
}

/** Bytes still to download: the files not already in place and valid. */
export async function pendingBytes(files, isValid) {
  let bytes = 0;
  for (const file of files) {
    if ((await sizeOf(file.local)) !== file.size || !(await isValid(file.local, file))) bytes += file.size;
  }
  return bytes;
}

/**
 * Throw before starting when the volume holding `dir` has less free space
 * than `bytes`, so a full disk is reported once, up front, instead of as a
 * failure per file. `dir` must exist.
 */
export async function assertFreeSpace(dir, bytes, statfsImpl = statfs) {
  if (!bytes) return;
  const { bavail, bsize } = await statfsImpl(dir);
  const free = bavail * bsize;
  if (free < bytes) {
    throw new Error(`not enough free space in ${dir}: ${bytes} bytes still to download, ${free} bytes free`);
  }
}
