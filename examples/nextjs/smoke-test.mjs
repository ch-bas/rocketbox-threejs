#!/usr/bin/env node
// Browser smoke test of this example, with the fixture avatars (demo/fixture/):
//
//   node smoke-test.mjs dev     `next dev`: StrictMode runs every effect twice
//                               there, and only there
//   node smoke-test.mjs start   `next start`, on the build in .next/
//   node smoke-test.mjs site    the static export in out/, under the path of
//                               the project's site (SITE_BASE_PATH)
//
// Several names run one after the other; none runs dev and start. For each, it
// checks that the server's HTML has what the server component wrote, that the
// avatar shows and moves, that the clean-up of a change of route has freed
// the avatar's geometries and textures (renderer.info.memory) by the time it disposes of
// the renderer, and that the canvas is gone. It fails on a console error or
// warning, a page error and a refused request. A browser warns past 16 live
// WebGL contexts, so there are more changes of route than that.
//
// Runs Playwright from the repository root's node_modules (npm install there);
// CHROMIUM_PATH and DEMO_GL as for the demo's checks (demo/test-site.mjs).

/* global document, window */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { browserArgs, canvasVerdict, FIXTURE, resolveFile, serveStatic, SITE_PATH } from '../../demo/test-site.mjs';

const HERE = import.meta.dirname;
const TIMEOUT = 60_000;
const ROUTE_CHANGES = 20;
const MODES = ['dev', 'start', 'site'];

const modes = process.argv.length > 2 ? process.argv.slice(2) : ['dev', 'start'];
for (const mode of modes) {
  if (MODES.includes(mode)) continue;
  console.error(`unknown mode "${mode}"; expected ${MODES.join(', ')}`);
  process.exit(1);
}

let failed = 0;
const check = (what, passed, detail) => {
  if (!passed) failed += 1;
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${what}${passed || detail === undefined ? '' : `: ${detail}`}`);
};

const freePort = () =>
  new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

/** Runs `next dev` or `next start`; resolves with `{ url, close }` once it answers. */
async function serveNext(command) {
  if (command === 'start' && !existsSync(join(HERE, '.next', 'BUILD_ID'))) throw new Error('no build in .next/: run `npm run build` first');
  const url = `http://127.0.0.1:${await freePort()}/`;
  const next = join(HERE, 'node_modules', 'next', 'dist', 'bin', 'next');
  const child = spawn(process.execPath, [next, command, '--hostname', '127.0.0.1', '--port', new URL(url).port], {
    cwd: HERE,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (text) => (output += text));
  const exited = new Promise((done) => child.once('exit', done));
  const close = async () => {
    child.kill();
    await exited;
  };
  const until = Date.now() + TIMEOUT;
  while (!(await fetch(url).then((response) => response.ok, () => false))) {
    if (child.exitCode !== null || Date.now() > until) {
      await close();
      throw new Error(`next ${command} did not start:\n${output}`);
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  return { url, close };
}

/** The export and the avatars as the Pages workflow lays them out: avatars at the site's root. */
async function serveExport() {
  const out = join(HERE, 'out');
  if (!existsSync(join(out, 'index.html'))) throw new Error('no export in out/: build with SITE_BASE_PATH set, as .github/workflows/pages.yml does');
  const folder = 'examples/nextjs/';
  const virtual = (path) => {
    const file = path.startsWith(folder) ? resolveFile([out], '/', `/${path.slice(folder.length)}`) : null;
    return file ? { file } : null;
  };
  const site = await serveStatic({ roots: [FIXTURE], prefix: SITE_PATH, virtual });
  return { url: `${site.url}${folder}`, close: site.close };
}

async function run(browser, mode) {
  const label = (what) => `${mode}: ${what}`;
  const server = mode === 'site' ? await serveExport() : await serveNext(mode);
  const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
  try {
    const { origin } = new URL(server.url);
    const html = await (await fetch(server.url)).text();
    check(label('avatarUrl() ran in the server component'), html.includes('<code>Female_Adult_01.mid.glb</code>'));

    let held = null; // the requests for .glb files, while they are kept waiting
    // Nothing leaves the machine, and public/avatars/ is the fixture.
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.fulfill({ status: 404, body: '' });
      if (url.pathname.endsWith('.glb') && held) return held.push(route);
      if (!url.pathname.startsWith('/avatars/')) return route.continue();
      const file = resolveFile([FIXTURE], '/avatars/', url.pathname);
      return file ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: '' });
    });
    // three.js announces each WebGLRenderer to its devtools extension here, at
    // the end of the constructor. What it holds is read as its dispose()
    // starts: that call frees what is left, and the counts with it.
    await context.addInitScript(() => {
      window.__renderers = [];
      window.__THREE_DEVTOOLS__ = new EventTarget();
      window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail: renderer }) => {
        if (!renderer.info?.memory) return; // a scene
        const entry = { info: renderer.info, left: null };
        window.__renderers.push(entry);
        const { dispose } = renderer;
        renderer.dispose = () => {
          entry.left ??= { ...renderer.info.memory };
          dispose();
        };
      });
    });

    const page = await context.newPage();
    const problems = [];
    page.on('console', (message) => {
      // SwiftShader, which draws where there is no GPU, warns when a screenshot reads the canvas.
      if (message.text().includes('GL Driver Message')) return;
      if (['error', 'warning'].includes(message.type())) problems.push(`console ${message.type()}: ${message.text()}`);
    });
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    const cancelled = [];
    page.on('requestfailed', (request) => cancelled.push(request.url()));
    // What each renderer held when it was disposed of; null for one in use.
    const left = () => page.evaluate(() => window.__renderers.map((entry) => entry.left));
    // One texture may be left: three's own lookup table for MeshStandardMaterial,
    // which it uploads with the first such material and keeps until dispose().
    const freed = (memory) => memory !== null && memory.geometries === 0 && memory.textures <= 1;
    const shown = () =>
      page
        .waitForFunction(() => document.querySelector('.viewer [role=status]')?.textContent === '' && window.__renderers.at(-1)?.info.memory.geometries > 0, null, { timeout: TIMEOUT })
        .then(() => true, () => false);

    await page.goto(server.url);
    const loaded = await shown();
    check(label('the avatar loaded'), loaded, `${await page.locator('main').innerText()} ${problems.join('; ')}`);
    if (!loaded) return;

    // A page may have a background of its own: the canvas is still in front of it.
    await page.addStyleTag({ content: 'main { background: #334; }' });
    const viewer = page.locator('.viewer');
    const pixels = async () => sharp(await viewer.screenshot()).ensureAlpha().raw().toBuffer();
    // The clip starts when its own file is in: look until the picture changes.
    const first = await pixels();
    let moved = false;
    for (let i = 0; i < 20 && !moved; i++) {
      await page.waitForTimeout(250);
      moved = !first.equals(await pixels());
    }
    const verdict = canvasVerdict(first);
    check(label('the canvas shows an avatar'), !verdict.empty, JSON.stringify(verdict));
    check(label('the avatar moves'), moved);

    // StrictMode's first run was cleaned up: one renderer in use, one canvas.
    const before = await left();
    const perVisit = mode === 'dev' ? 2 : 1;
    check(
      label(`${perVisit} renderer(s) made for the page, one in use`),
      before.length === perVisit && before.at(-1) === null && before.slice(0, -1).every(freed),
      JSON.stringify(before),
    );
    check(label('one canvas on the page'), (await page.locator('canvas').count()) === 1);

    for (let i = 0; i < ROUTE_CHANGES; i++) {
      await page.getByRole('link', { name: 'Another route' }).click();
      await page.waitForFunction(() => !document.querySelector('.viewer'));
      await page.getByRole('link', { name: 'Avatar', exact: true }).click();
      if (!(await shown())) break;
    }
    await page.getByRole('link', { name: 'Another route' }).click();
    await page.waitForFunction(() => !document.querySelector('.viewer'));
    const after = await left();
    check(label(`the avatar came back after ${ROUTE_CHANGES} changes of route`), after.length === perVisit * (ROUTE_CHANGES + 1), `${after.length} renderers`);
    check(label('every renderer was disposed of with nothing of the avatar left'), after.every(freed), JSON.stringify(after));
    check(label('no canvas is left on the page'), (await page.locator('canvas').count()) === 0);

    // Leaving while the avatar is still on its way cancels its download.
    held = [];
    cancelled.length = 0;
    await page.getByRole('link', { name: 'Avatar', exact: true }).click();
    for (let i = 0; i < 50 && held.length < perVisit; i++) await page.waitForTimeout(100);
    await page.getByRole('link', { name: 'Another route' }).click();
    await page.waitForFunction(() => !document.querySelector('.viewer'));
    for (let i = 0; i < 20 && cancelled.length < held.length; i++) await page.waitForTimeout(100);
    check(label('a change of route cancels a download'), held.length > 0 && cancelled.length === held.length, `${held.length} started, ${cancelled.length} cancelled`);
    check(label('the renderer that waited for it is freed too'), (await left()).every(freed), JSON.stringify(await left()));
    check(label('no error, warning or refused request'), problems.length === 0, problems.join('; '));

    // Without WebGL the viewer says so, and the rest of the page stays.
    const plain = await context.newPage();
    await plain.addInitScript(() => (window.HTMLCanvasElement.prototype.getContext = () => null));
    await plain.goto(server.url);
    const said = await plain
      .waitForFunction(() => /WebGL/.test(document.querySelector('.viewer [role=status]')?.textContent), null, { timeout: TIMEOUT })
      .then(() => true, () => false);
    check(label('without WebGL the page stays, with a message'), said && (await plain.locator('h1').count()) === 1, await plain.locator('body').innerText());
  } finally {
    await context.close();
    await server.close();
  }
}

const browser = await chromium.launch({
  args: browserArgs(),
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
try {
  for (const mode of modes) await run(browser, mode);
} catch (error) {
  check(`the test stopped: ${error.stack ?? error}`, false);
} finally {
  await browser.close();
}
console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
process.exitCode = failed ? 1 : 0;
