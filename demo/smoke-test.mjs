// Headless smoke test of the built demo: opens the gallery, opens an avatar
// from its card, waits for the viewer's first frame, steps to the next avatar,
// and fails on a console error, a page error, a failed or refused request, a
// missing thumbnail or an empty canvas (its pixels are read back).
//
//   npm run demo:build && node demo/smoke-test.mjs
//
// serves dist/ with the fixture avatars (demo/fixture/, see demo/test-site.mjs)
// itself: no out/ needed. Runs on the GPU on macOS and on SwiftShader, the
// software renderer, elsewhere; DEMO_GL picks another (demo/test-site.mjs).
//
//   DEMO_URL=http://localhost:5173/ node demo/smoke-test.mjs
//
// tests a demo that is already served, with whatever avatars it has.
// CHROMIUM_PATH names another Chromium than Playwright's own. Exits 1 when a
// check fails.

/* global document, window, requestAnimationFrame, Image */

import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { browserArgs, canvasVerdict, serveFixtureSite, upperRows } from './test-site.mjs';

// The viewer frames the whole body, the ground under its feet: the upper part
// of the canvas holds the background and the avatar only.
const ABOVE_GROUND = 0.4;

const TIMEOUT = 60_000;

const problems = [];
const fail = (what) => {
  problems.push(what);
  console.log(`FAIL ${what}`);
};
const ok = (what) => console.log(`ok   ${what}`);
const check = (what, passed, detail) => (passed ? ok(what) : fail(detail === undefined ? what : `${what}: ${detail}`));

let site = null;
let base = process.env.DEMO_URL;
if (!base) {
  site = await serveFixtureSite();
  base = site.url;
}
const origin = new URL(base).origin;

// The test serves its own counter stub, so drop the SRI attribute from the
// page it serves; site-shell.test.mjs checks the real tag and hash.
async function withoutSri(route) {
  const response = await route.fetch();
  const body = (await response.text()).replace(/ integrity="[^"]*"/g, '');
  await route.fulfill({ response, body });
}

const browser = await chromium.launch({
  headless: true,
  args: browserArgs(),
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});

// The canvas's own pixels, a grid of about 100 x 100 of them: read in the
// frame the viewer drew them in, before the browser clears the buffer. A
// viewer with nothing moving has stopped drawing (#91) and its buffer is
// empty by then, so each read first asks for a frame the way a visitor can:
// the lighting menu's change event, with the lighting it already has. The
// best of a few frames, so one caught between two draws does not count.
function readCanvas(page) {
  return page.evaluate(async () => {
    const canvas = document.getElementById('scene');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return { error: 'the canvas has no WebGL context' };
    if (gl.isContextLost()) return { error: 'the WebGL context is lost' };
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    if (w < 2 || h < 2) return { error: `the drawing buffer is ${w} x ${h}` };
    const step = Math.max(1, Math.floor(Math.min(w, h) / 100));
    let best = null;
    for (let frame = 0; frame < 4; frame += 1) {
      // The viewer's own frame callback is queued by this, ahead of ours.
      document.getElementById('lighting').dispatchEvent(new Event('change'));
      await new Promise((done) => requestAnimationFrame(done));
      const all = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, all);
      const sample = [];
      const seen = new Set();
      let rows = 0;
      for (let y = 0; y < h; y += step, rows += 1) {
        for (let x = 0; x < w; x += step) {
          const i = (y * w + x) * 4;
          sample.push(all[i], all[i + 1], all[i + 2], all[i + 3]);
          seen.add(`${all[i]},${all[i + 1]},${all[i + 2]},${all[i + 3]}`);
        }
      }
      if (!best || seen.size > best.colours) best = { colours: seen.size, sample, rows, cols: sample.length / 4 / rows };
    }
    return { width: w, height: h, rgba: best.sample, cols: best.cols, rows: best.rows };
  });
}

try {
  // The unenhanced document also has to work when script loading is blocked
  // while the browser's JavaScript setting is still on.
  for (const mode of ['JavaScript disabled', 'scripts blocked by CSP', 'external scripts blocked']) {
    const fallback = await browser.newContext({ javaScriptEnabled: mode !== 'JavaScript disabled' });
    try {
      await fallback.route('**/*', async (route) => {
        if (mode === 'scripts blocked by CSP' && route.request().isNavigationRequest()) {
          const response = await route.fetch();
          return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "script-src 'none'" } });
        }
        return route.request().resourceType() === 'script' ? route.abort() : route.continue();
      });
      const page = await fallback.newPage();
      await page.goto(base, { waitUntil: 'load' });
      const notice = page.locator('#gallery-fallback');
      check(`${mode}: gallery explains that it needs JavaScript`, await notice.isVisible() && /need JavaScript/i.test(await notice.innerText()));
      check(`${mode}: filters are hidden`, !(await page.locator('#filters').isVisible()));
      const destinations = await notice.getByRole('link').evaluateAll((links) => links.map((link) => link.href));
      check(`${mode}: links lead to the repository, avatar list and release downloads`,
        ['https://github.com/ch-bas/rocketbox-threejs', 'https://github.com/ch-bas/rocketbox-threejs#the-avatars',
          'https://github.com/ch-bas/rocketbox-threejs/releases'].every((url) => destinations.includes(url)));
      check(`${mode}: the header links to working example source`,
        await page.getByRole('link', { name: 'Examples', exact: true }).getAttribute('href') ===
          'https://github.com/ch-bas/rocketbox-threejs/tree/main/examples');
    } finally {
      await fallback.close();
    }
  }
  // Keep the report request in flight until we inspect the actual rendered page.
  const delayed = await browser.newContext();
  try {
    await delayed.route((url) => url.origin !== origin, (route) => route.fulfill({ body: '' }));
    let resumeReport;
    const pendingReport = new Promise((resolve) => { resumeReport = resolve; });
    await delayed.route('**/report.json', async (route) => {
      await pendingReport;
      await route.continue();
    });
    try {
      const page = await delayed.newPage();
      const reportStarted = page.waitForRequest('**/report.json');
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await reportStarted;
      check('with report.json pending, only the interactive gallery chrome is visible',
        !(await page.locator('#gallery-fallback').isVisible()) &&
        await page.locator('#gallery-hello').isVisible() && await page.locator('#filters').isVisible());
      check('with report.json pending, Examples already points to the in-page view',
        await page.locator('#examples-link').getAttribute('href') === './#examples');
    } finally {
      resumeReport();
    }
  } finally {
    await delayed.close();
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // Nothing leaves the machine: the analytics script and anything else from
  // another origin gets an empty answer.
  await context.route(
    (url) => url.origin !== origin,
    (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
  );
  await context.route((url) => url.origin === origin && url.pathname === new URL(base).pathname, withoutSri);
  const page = await context.newPage();
  // Count WebGL draw calls for the render-loop checks (#91), and keep the
  // callback of the observer that watches the canvas, to hand it a batch.
  await page.addInitScript(() => {
    const Observer = window.IntersectionObserver;
    window.IntersectionObserver = class extends Observer {
      constructor(callback, options) {
        super(callback, options);
        this.callback = callback;
      }
      observe(target) {
        if (target.id === 'scene') window.__sceneObserved = this.callback;
        super.observe(target);
      }
    };
    window.__drawCalls = 0;
    for (const proto of [window.WebGLRenderingContext?.prototype, window.WebGL2RenderingContext?.prototype]) {
      if (!proto) continue;
      for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
        const original = proto[name];
        if (!original) continue;
        proto[name] = function (...args) {
          window.__drawCalls += 1;
          return original.apply(this, args);
        };
      }
    }
  });
  page.on('console', (m) => {
    if (m.type() === 'error') fail(`console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`page error: ${e.message}`));
  let cancelling = false; // a download the test has the viewer give up
  page.on('requestfailed', (r) => (cancelling && r.failure()?.errorText === 'net::ERR_ABORTED') || fail(`request failed: ${r.url()} (${r.failure()?.errorText ?? 'no reason given'})`));
  page.on('response', (r) => {
    if (r.status() >= 400) fail(`request refused: ${r.url()} (HTTP ${r.status()})`);
  });

  // ---------- the gallery ----------
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => document.body.dataset.app === 'ready', null, { timeout: TIMEOUT });
  check('the interactive gallery shows filters instead of the JavaScript notice',
    await page.locator('#filters').isVisible() && !(await page.locator('#gallery-fallback').isVisible()));
  check('the enhanced Examples link opens the in-page view',
    await page.getByRole('link', { name: 'Examples', exact: true }).getAttribute('href') === './#examples');
  const cards = await page.evaluate(() => [...document.querySelectorAll('#grid a.avatar-card')].map((a) => a.dataset.id));
  const expected = site ? site.report.avatars.map((a) => a.name) : null;
  if (expected) check(`the gallery lists the fixture's avatars (${expected.join(', ')})`, expected.every((id) => cards.includes(id)) && cards.length === expected.length, `it lists ${cards.join(', ') || 'none'}`);
  else check(`the gallery lists avatars (${cards.length})`, cards.length > 0);
  if (cards.length === 0) throw new Error('no avatar card to open');
  const id = cards[0];
  const direct = await browser.newContext();
  try {
    await direct.route((url) => url.origin !== origin, (route) => route.fulfill({ body: '' }));
    await direct.route((url) => url.origin === origin && url.pathname === new URL(base).pathname, withoutSri);
    // Capture visits locally. Simulate the automatic page view unless the
    // app defers it until the avatar and its level have been resolved.
    await direct.route('https://gc.zgo.at/count.v5.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `
        window.visits = [];
        window.goatcounter.count = (visit) => {
          if (localStorage.getItem('skipgc') === 't') return;
          window.visits.push(visit);
        };
        if (!window.goatcounter.no_onload) window.goatcounter.count({});
      `,
    }));
    let resumeModel;
    const pendingModel = new Promise((resolve) => { resumeModel = resolve; });
    await direct.route('**/*.glb', async (route) => {
      await pendingModel;
      await route.continue();
    });
    try {
      const page = await direct.newPage();
      const modelStarted = page.waitForRequest('**/*.glb');
      await page.goto(new URL(`?avatar=${encodeURIComponent(id)}`, base).href, { waitUntil: 'domcontentloaded' });
      await modelStarted;
      await page.waitForLoadState('load');
      const visits = await page.evaluate(() => window.visits);
      const path = new URL(base).pathname + `?avatar=${id}&lod=mid`;
      const title = `${id.replace(/_/g, ' ')} (mid) · rocketbox-threejs`;
      check('a direct link counts the resolved avatar once', visits.length === 1 &&
        visits[0].path === path && visits[0].title === title, JSON.stringify(visits));
      const toggle = page.locator('#count-toggle');
      check('the footer names the counting and offers the switch',
        /Visits are counted without cookies/.test(await page.locator('.site-footer').innerText()) &&
        await toggle.isVisible() && !(await toggle.isChecked()));
      await toggle.check();
      check('the switch sets skipgc', await page.evaluate(() => localStorage.getItem('skipgc')) === 't');
      const counted = await page.evaluate(() => window.visits.length);
      // The stub above honours skipgc as the real script does; this shows only
      // that the page itself adds no way of counting around the switch.
      await page.evaluate(() => window.goatcounter.count({ path: 'after-switch' }));
      check('with the switch on, a counter that honours skipgc (the stub) records nothing', await page.evaluate(() => window.visits.length) === counted);
      // The real script falls back to an image request when sendBeacon refuses.
      const refused = await page.evaluate(() => new Promise((done) => {
        const violations = [];
        document.addEventListener('securitypolicyviolation', (event) => violations.push(event.violatedDirective));
        const image = new Image();
        image.onload = image.onerror = () => setTimeout(() => done(violations), 200);
        image.src = 'https://rocketbox-three.goatcounter.com/count?p=smoke-test';
      }));
      check('the page lets the counter fall back to an image request', refused.length === 0, refused.join(', '));
      await toggle.uncheck();
      check('the switch clears skipgc', await page.evaluate(() => localStorage.getItem('skipgc')) === null);
      const picture = page.locator('#picture');
      await page.setViewportSize({ width: 360, height: 740 });
      check('Save picture is hidden on phones while loading', await picture.isDisabled() && await picture.isHidden());
      await page.setViewportSize({ width: 421, height: 740 });
      check('Save picture stays visible on wider screens while loading', await picture.isVisible());
      for (const [width, height] of [[844, 390], [667, 375], [720, 450]]) {
        await page.setViewportSize({ width, height });
        const panel = await page.locator('#viewer .panel').boundingBox();
        check(`${width} × ${height}: leave room to scroll outside the canvas`, height - panel.y >= 64, panel.y);
      }
      await page.locator('#home-link').click();
      await page.waitForFunction(() => document.body.dataset.view === 'gallery');
      check('returning to the gallery while a direct-linked model loads keeps the interactive chrome',
        !(await page.locator('#gallery-fallback').isVisible()) && await page.locator('#filters').isVisible());
    } finally {
      resumeModel();
    }
  } finally {
    await direct.close();
  }
  const card = page.locator(`#grid a.avatar-card[data-id="${id}"]`);
  const thumb = card.locator('img');
  await thumb.evaluate((img) => (img.complete ? null : new Promise((done) => {
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  })));
  check(`${id}: its thumbnail loaded`, await thumb.evaluate((img) => img.naturalWidth > 0));

  // ---------- the viewer ----------
  const shown = async (name) => {
    // the first frame, or the page's own error message
    await page.waitForFunction(
      (n) => document.body.dataset.ready === n || document.body.dataset.ready === 'error' || !document.getElementById('error').hidden,
      name,
      { timeout: TIMEOUT },
    );
    const state = await page.evaluate(() => ({
      ready: document.body.dataset.ready,
      view: document.body.dataset.view,
      error: document.getElementById('error').hidden ? null : document.getElementById('error').textContent,
      current: window.rocketboxDemo?.current() ?? null,
      animation: window.rocketboxDemo?.animation() ?? null,
      title: document.getElementById('viewer-title').textContent,
    }));
    check(`${name}: the viewer drew its first frame`, state.ready === name && state.view === 'viewer' && state.current?.id === name, JSON.stringify(state));
    check(`${name}: no error shown`, state.error === null, state.error);
    if (state.ready !== name) return false;
    check(`${name}: a clip plays`, state.animation !== null && typeof state.animation.clip === 'string', JSON.stringify(state.animation));
    const read = await readCanvas(page);
    if (read.error) {
      fail(`${name}: ${read.error}`);
      return false;
    }
    const verdict = canvasVerdict(read.rgba);
    check(
      `${name}: the canvas is drawn on (${read.width} x ${read.height}, ${verdict.colours} colours, ${(verdict.drawn * 100).toFixed(1)} % of it off the background)`,
      !verdict.empty,
    );
    // the ground alone would pass the check above
    const above = canvasVerdict(upperRows(read.rgba, read.cols, read.rows, ABOVE_GROUND));
    check(
      `${name}: the avatar stands in view (${above.colours} colours, ${(above.drawn * 100).toFixed(1)} % of the canvas's upper part off the background)`,
      !above.empty,
    );
    return true;
  };

  await card.click();
  const opened = await shown(id);

  if (opened) {
    const dimensions = () => page.locator('#scene').evaluate((canvas) => [canvas.width, canvas.height].join('x'));
    const before = await dimensions();
    const downloads = [];
    const recordDownload = (file) => downloads.push(file);
    page.on('download', recordDownload);
    await page.locator('#picture').click();
    check('As shown reports the drawing buffer size',
      (await page.locator('#picture-size option').first().textContent()).includes(before.replace('x', ' × ')));
    // Hold the first real PNG until the next dialog has finished its download.
    await page.evaluate(() => {
      const canvas = document.getElementById('scene');
      const encode = canvas.toBlob.bind(canvas);
      canvas.toBlob = (done, type) => {
        delete canvas.toBlob;
        const encoded = new Promise((resolve) => encode(resolve, type));
        window.finishOldPicture = async () => done(await encoded);
      };
      document.getElementById('picture-size').value = '2048';
      document.getElementById('save-png').click();
      document.getElementById('picture-options').close();
      document.getElementById('picture').click();
    });
    if (await page.locator('#save-png').isDisabled()) throw new Error('The old export blocked the reopened dialog');
    await page.locator('#picture-size').selectOption('1024');
    await page.locator('#transparent').check();
    const pending = page.waitForEvent('download');
    await page.locator('#save-png').click();
    const download = await pending;
    const png = await readFile(await download.path());
    await page.evaluate(async () => {
      await window.finishOldPicture();
      delete window.finishOldPicture;
    });
    // Playwright receives download events asynchronously, after the encoder callback returns.
    await page.waitForTimeout(500);
    check('only the new export downloads', downloads.length === 1 && Math.max(png.readUInt32BE(16), png.readUInt32BE(20)) === 1024);
    page.off('download', recordDownload);
    check('PNG carries the avatar credit and software name',
      png.includes('tEXtCopyright\0Microsoft Rocketbox, MIT License') && png.includes('tEXtSoftware\0rocketbox-threejs'));
    const image = await page.locator('#open-png').evaluate(async (link) => {
      const img = document.createElement('img');
      img.src = link.href;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 64, 64);
      const alpha = ctx.getImageData(0, 0, 64, 64).data.filter((_, i) => i % 4 === 3);
      return Math.max(img.width, img.height) === 1024 && alpha.includes(0) && alpha.some((a) => a > 0);
    });
    check('the 1024 px PNG contains an avatar and transparent pixels', image);
    await page.keyboard.press('Escape');
    check('Escape closes only the picture dialog', await page.locator('#picture').isVisible() && !await page.locator('#picture-options').isVisible());
    check('saving restores the viewer size', await dimensions() === before);
  }

  // Use the actual sequential focus order, not a programmatic jump to Copy
  // or a CSS ordering check. The fixture has both Viseme and ARKit sliders.
  if (opened) {
    await page.locator('#lods input:checked').focus();
    let copyReached = false;
    let crossedSlider = false;
    let presses = 0;
    while (presses < 30 && !copyReached) {
      await page.keyboard.press('Tab');
      presses += 1;
      const focused = await page.evaluate(() => ({
        copy: document.activeElement?.id === 'copy',
        slider: document.activeElement?.matches('#morphs input[type="range"]'),
      }));
      copyReached = focused.copy;
      crossedSlider ||= focused.slider;
    }
    check('Copy is within 30 Tabs of the level picker, before the face sliders',
      copyReached && !crossedSlider,
      `after ${presses} Tabs: Copy reached = ${copyReached}; passed a slider = ${crossedSlider}`);

    const sliders = page.locator('#morphs input[type="range"]');
    const total = await sliders.count();
    if (site) check('the fixture supplies face sliders', total > 0);
    if (total > 0 && cards.length > 1) {
      // Closing a group, then stepping or changing level, used to open it again (#380).
      const visemes = page.locator('#morphs details.morph-group').filter({ hasText: 'Visemes' });
      const visemesOpen = () => visemes.evaluate((el) => el.open);
      const startedOpen = await visemesOpen();
      await visemes.locator('summary').click();
      const closed = !(await visemesOpen());
      const lod = await page.locator('#lods input:checked').inputValue();
      await page.locator('#next').click();
      await shown(cards[1]);
      const stayedClosed = !(await visemesOpen());
      let stayedOnLevel = stayedClosed;
      if (await page.locator('#lods input').count() > 1) {
        const other = await page.locator('#lods input:not(:checked)').first().inputValue();
        await page.locator(`label[for="lod-${other}"]`).click();
        await shown(cards[1]);
        stayedOnLevel = !(await visemesOpen());
        await page.locator(`label[for="lod-${lod}"]`).click();
        await shown(cards[1]);
      }
      await page.locator('#prev').click();
      await shown(id);
      const stayedBack = !(await visemesOpen());
      await visemes.locator('summary').click();
      check('a face group closed by hand stays closed on the next avatar, the next level, and the way back',
        startedOpen && closed && stayedClosed && stayedOnLevel && stayedBack && await visemesOpen(),
        JSON.stringify({ startedOpen, closed, stayedClosed, stayedOnLevel, stayedBack, openAgain: await visemesOpen() }));
    }
    if (total > 0) {
      await page.locator('#face-card > summary').focus();
      const reached = new Set();
      const changed = new Set();
      const groups = await page.locator('#morphs details').count();
      for (let steps = 0; reached.size < total && steps < total + groups + 2; steps += 1) {
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(() => {
          const el = document.activeElement;
          return {
            slider: el?.matches('#morphs input[type="range"]') ? el.id : null,
            closed: el?.matches('#morphs details:not([open]) > summary'),
          };
        });
        if (focused.closed) await page.keyboard.press('Enter');
        if (!focused.slider) continue;
        reached.add(focused.slider);
        const slider = page.locator('#morphs input:focus');
        const before = Number(await slider.inputValue());
        await page.keyboard.press('ArrowRight');
        const after = Number(await slider.inputValue());
        const output = await slider.evaluate((el) => el.nextElementSibling.textContent);
        if (after > before) {
          await page.keyboard.press('ArrowLeft');
          if (Number(await slider.inputValue()) === before && output === after.toFixed(2)) changed.add(focused.slider);
        }
      }
      check('all face sliders remain reachable and adjustable by keyboard',
        reached.size === total && changed.size === total,
        `reached ${reached.size}/${total}, adjusted ${changed.size}/${total}`);
    }
  }

  // The OS palette removes author colors unless selected controls deliberately
  // use the paired system colors. Check the actual built viewer and its toggles.
  if (opened) {
    await page.emulateMedia({ forcedColors: 'active' });
    const palette = await page.evaluate(() => {
      const sample = document.createElement('span');
      sample.style.cssText = 'forced-color-adjust:none;background:Highlight;color:HighlightText';
      document.body.append(sample);
      const style = window.getComputedStyle(sample);
      const colors = [style.backgroundColor, style.color].join('/');
      sample.remove();
      return colors;
    });
    const colors = (selector) => page.locator(selector).first().evaluate(async (node) => {
      // Read the final palette, not an intermediate frame of a button transition.
      await Promise.allSettled(node.getAnimations().map((animation) => animation.finished));
      const style = window.getComputedStyle(node);
      return [style.backgroundColor, style.color].join('/');
    });
    for (const [group, name] of [['#lods', 'level'], ['#anim-cats', 'category'], ['#anim-clips', 'clip']]) {
      const selected = await colors(`${group} input:checked + label`);
      const unselected = `${group} input:not(:checked) + label`;
      const other = (await page.locator(unselected).count()) ? await colors(unselected) : null;
      check(`forced colours distinguish the selected ${name}`, selected === palette && other !== palette, JSON.stringify({ selected, other, palette }));
    }
    const size = await page.locator('#lods input:checked + label .seg-size').evaluate((node) =>
      window.getComputedStyle(node).color === window.getComputedStyle(node.parentElement).color,
    );
    check('forced colours keep the selected level size legible', size);
    const loop = await colors('#anim-loop');
    const inPlace = await colors('#anim-inplace');
    const unpressed = await colors('#anim-pause');
    check('forced colours distinguish pressed toggles', loop === palette && inPlace === palette && unpressed !== palette, JSON.stringify({ loop, inPlace, unpressed, palette }));
    const pause = page.locator('#anim-pause');
    await pause.click();
    check('forced colours follow the Pause toggle after clicking it', (await pause.getAttribute('aria-pressed')) === 'true' && (await colors('#anim-pause')) === palette);
    await pause.click();
    await page.emulateMedia({ forcedColors: 'none' });
  }

  // The Talk toggle keeps its name: aria-pressed alone says whether the avatar talks (#282).
  {
    const talk = page.locator('#talk');
    await talk.click();
    check('Talk keeps its label while pressed', (await talk.getAttribute('aria-pressed')) === 'true' && (await talk.textContent()) === 'Talk', await talk.textContent());
    await talk.click();
    check('Talk keeps its label when released', (await talk.getAttribute('aria-pressed')) === 'false' && (await talk.textContent()) === 'Talk', await talk.textContent());
  }

  // The Props switch: on from the start; a clip that mimes holding something
  // gets its object in the hand, and the switch takes it away and gives it
  // back. On the fixture (three clips that hold nothing) this only proves
  // the switch's state: the prop path runs only with DEMO_URL against a full
  // site, whose clip set has phone_talk.
  if (opened) {
    const button = page.locator('#anim-props');
    const held = () => page.evaluate(() => JSON.stringify(window.rocketboxDemo.props()));
    check('the Props switch starts on', (await button.getAttribute('aria-pressed')) === 'true');
    const phone = JSON.stringify([{ hand: 'right', grip: 'phone' }]);
    if (await page.locator('#clip-phone_talk').count() === 0 && await page.locator('#anim-cat-action').count()) {
      await page.locator('label[for="anim-cat-action"]').click();
    }
    const withPhone = (await page.locator('#clip-phone_talk').count()) > 0;
    if (withPhone) await page.locator('label[for="clip-phone_talk"]').click();
    const before = await held();
    check(withPhone ? 'phone_talk puts a phone in the right hand' : 'a clip that holds nothing gets no props', before === (withPhone ? phone : '[]'), before);
    await button.click();
    const off = await held();
    check('the Props switch takes the props away', (await button.getAttribute('aria-pressed')) === 'false' && off === '[]', off);
    await button.click();
    const on = await held();
    check('the Props switch gives them back', (await button.getAttribute('aria-pressed')) === 'true' && on === before, on);
  }

  // The render loop stops when nothing moves or the canvas is off screen,
  // and draws again on demand (#91).
  if (opened) {
    const draws = () => page.evaluate(() => window.__drawCalls);
    const countDraws = async (ms) => {
      const before = await draws();
      await page.waitForTimeout(ms);
      return (await draws()) - before;
    };
    const drawsDuring = async (action, ms = 200) => {
      const before = await draws();
      await action();
      await page.waitForTimeout(ms);
      return (await draws()) - before;
    };
    const shot = () => page.locator('#scene').screenshot();
    await page.locator('#anim-pause').click();
    await page.waitForTimeout(500);
    const paused = await countDraws(600);
    check('paused with nothing moving, the viewer draws nothing', paused === 0, `${paused} draw calls in 600 ms`);

    const dark = await shot();
    const lit = await drawsDuring(() => page.locator('#lighting').selectOption('warm'));
    check('a lighting change draws while paused', lit > 0 && !dark.equals(await shot()), `${lit} draw calls`);
    await page.locator('#lighting').selectOption('studio');
    await page.waitForTimeout(100);

    const still = await shot();
    const slid = await drawsDuring(() => page.locator('#m-AK_25_JawOpen').fill('0.2'));
    check('a face slider draws while paused', slid > 0 && !still.equals(await shot()), `${slid} draw calls`);
    await page.locator('#m-AK_25_JawOpen').fill('0');
    await page.waitForTimeout(100);

    await page.locator('#scene').scrollIntoViewIfNeeded();
    const box = await page.locator('#scene').boundingBox();
    const beforeOrbit = await shot();
    const orbit = await drawsDuring(async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20, { steps: 4 });
      await page.mouse.up();
    });
    check('orbiting draws while paused', orbit > 0 && !beforeOrbit.equals(await shot()), `${orbit} draw calls`);

    // The turn eases out to its end before the loop stops: a later redraw
    // for another reason finds nothing of it left to play. Damping works by
    // the frame, not by the clock: the turn takes about 150 frames to run
    // out, which a software renderer on a busy machine spreads over ten
    // seconds and more. So the wait is counted in frames: until more of them
    // pass without a draw than the viewer lets pass before it stops (30), or
    // four times what the turn needs.
    const frames = await page.evaluate(() => new Promise((done) => {
      let last = window.__drawCalls;
      let quiet = 0;
      let count = 0;
      const frame = () => {
        count += 1;
        quiet = window.__drawCalls === last ? quiet + 1 : 0;
        last = window.__drawCalls;
        if (quiet >= 45 || count >= 600) done(count);
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }));
    const settled = await countDraws(400);
    const redraw = () => page.evaluate(async () => {
      document.getElementById('lighting').dispatchEvent(new Event('change'));
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      return window.rocketboxDemo.camera();
    });
    const rest = await redraw();
    let later = rest;
    for (let i = 0; i < 10; i += 1) later = await redraw();
    const creep = Math.hypot(...later.map((v, i) => v - rest[i]));
    check('after an orbit the camera comes to rest before the loop stops', settled === 0 && creep < 0.002,
      `${settled} draw calls in 400 ms after ${frames} frames, then ${(creep * 1000).toFixed(1)} mm of travel over ten redraws`);

    // A window moved to a screen of another density while nothing is drawn.
    const size = () => page.locator('#scene').evaluate((canvas) => ({ width: canvas.width, label: document.getElementById('picture-size').options[0].textContent }));
    const coarse = await size();
    const devtools = await context.newCDPSession(page);
    await devtools.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
    await page.waitForTimeout(300);
    const fine = await size();
    check('a change of display density is drawn while paused', fine.width === coarse.width * 2 && fine.label.includes(String(fine.width)),
      JSON.stringify({ coarse, fine }));
    await devtools.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.waitForTimeout(300);
    const again = await size();
    check('and a second change after it', again.width === coarse.width, JSON.stringify({ coarse, again }));
    await devtools.detach();

    await page.locator('#anim-pause').click();
    await page.waitForTimeout(150);
    const playing = await countDraws(600);
    check('playing draws every frame', playing > 0, `${playing} draw calls in 600 ms`);

    // Two crossings delivered in one batch: the last one is where the canvas is now.
    const batch = (...crossings) => page.evaluate((list) => window.__sceneObserved(list.map((isIntersecting) => ({ isIntersecting }))), crossings);
    await batch(true, false);
    await page.waitForTimeout(100);
    const left = await countDraws(300);
    await batch(false, true);
    await page.waitForTimeout(100);
    const returned = await countDraws(300);
    check('a batch of crossings counts by its last entry', left === 0 && returned > 0, `${left} draw calls after in-then-out, ${returned} after out-then-in`);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(300);
    const offscreen = await countDraws(600);
    check('off screen, the viewer draws nothing', offscreen === 0, `${offscreen} draw calls in 600 ms`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    const back = await countDraws(600);
    check('back on screen, the viewer draws again', back > 0, `${back} draw calls in 600 ms`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(200);
  }

  // The fixture starts at mid and also has low. Leave the plain example
  // selected while changing level so a stale URL in either control fails.
  if (opened && site) {
    const code = page.locator('#snippet');
    const download = page.locator('#download');
    await page.locator('label[for="loader-three"]').click();
    for (const lod of ['mid', 'low']) {
      if (lod === 'low') {
        await page.locator('label[for="lod-low"]').click();
        await page.waitForFunction(() => window.rocketboxDemo.current()?.lod === 'low', null, { timeout: TIMEOUT });
      }
      const file = `${id}.${lod}.glb`;
      const url = new URL(file, base).href;
      const size = await page.locator('#lods input:checked + label .seg-size').textContent();
      check(`${lod}: the download matches the selected file and size`,
        await download.getAttribute('download') === file && await download.evaluate((a) => a.href) === url &&
        await download.textContent() === `Download .glb (${size})`);
      check(`${lod}: plain three.js uses the full download URL`, (await code.textContent()).includes(url));
    }
    await page.locator('label[for="loader-rocketbox"]').click();
    check('the Rocketbox example follows the level too', (await code.textContent()).includes("lod: 'low'"));
  }

  // Copy button: "Copied" (1.6 s) when clipboard works; platform-specific
  // fallback hint ("Press Cmd+C" on macOS, "Press Ctrl+C" elsewhere) kept for
  // at least 4 s when clipboard write fails.
  if (opened) {
    const copyResult = await page.evaluate(async () => {
      const button = document.getElementById('copy');
      const snippet = document.getElementById('snippet');
      const origClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
      const origPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
      const origUad = Object.getOwnPropertyDescriptor(window.navigator, 'userAgentData');
      const origSetTimeout = window.setTimeout;
      const origClearTimeout = window.clearTimeout;
      const runCase = async ({ platform, userAgentData, succeed }) => {
        const timers = [];
        window.setTimeout = (fn, ms) => {
          const entry = { fn, ms, cleared: false };
          timers.push(entry);
          return timers.length;
        };
        window.clearTimeout = (id) => {
          if (timers[id - 1]) timers[id - 1].cleared = true;
        };
        Object.defineProperty(window.navigator, 'platform', { configurable: true, value: platform });
        Object.defineProperty(window.navigator, 'userAgentData', { configurable: true, value: userAgentData });
        Object.defineProperty(window.navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: () => (succeed ? Promise.resolve() : Promise.reject(new Error('denied'))),
          },
        });
        button.click();
        await Promise.resolve();
        await Promise.resolve();
        const label = button.textContent;
        const selected = window.getSelection().toString() === snippet.textContent;
        const timer = timers.at(-1);
        timer?.fn();
        return { label, delay: timer?.ms ?? null, selected, restored: button.textContent };
      };
      try {
        const macFallback = await runCase({ platform: 'MacIntel', userAgentData: { platform: 'macOS' }, succeed: false });
        const winFallback = await runCase({ platform: 'Win32', userAgentData: { platform: 'Windows' }, succeed: false });
        const copied = await runCase({ platform: 'MacIntel', userAgentData: { platform: 'macOS' }, succeed: true });
        return { macFallback, winFallback, copied };
      } finally {
        window.setTimeout = origSetTimeout;
        window.clearTimeout = origClearTimeout;
        const restore = (key, desc) => {
          if (desc) Object.defineProperty(window.navigator, key, desc);
          else delete window.navigator[key];
        };
        restore('clipboard', origClipboard);
        restore('platform', origPlatform);
        restore('userAgentData', origUad);
        window.getSelection().removeAllRanges();
      }
    });
    check(
      'Copy fallback on macOS says "Press Cmd+C", selects the code, and stays at least 4 s',
      copyResult.macFallback.label === 'Press Cmd+C' &&
        copyResult.macFallback.selected &&
        copyResult.macFallback.delay >= 4000 &&
        copyResult.macFallback.restored === 'Copy',
      JSON.stringify(copyResult.macFallback),
    );
    check(
      'Copy fallback off macOS says "Press Ctrl+C", selects the code, and stays at least 4 s',
      copyResult.winFallback.label === 'Press Ctrl+C' &&
        copyResult.winFallback.selected &&
        copyResult.winFallback.delay >= 4000 &&
        copyResult.winFallback.restored === 'Copy',
      JSON.stringify(copyResult.winFallback),
    );
    check(
      'Copy shows "Copied" for 1.6 s when the clipboard works',
      copyResult.copied.label === 'Copied' &&
        copyResult.copied.delay === 1600 &&
        copyResult.copied.restored === 'Copy',
      JSON.stringify(copyResult.copied),
    );
  }

  // Without a viewer there is no Next to press.
  if (opened && cards.length > 1) {
    // The next avatar: in the fixture, the other skeleton and its clip set.
    const next = cards[1];
    // Pick an expression and step on while a second one is still fading in:
    // the next avatar must show the second expression whole, nothing of the first.
    await page.selectOption('#expression', 'happy');
    await page.waitForTimeout(500);
    await page.selectOption('#expression', 'surprised');
    await page.waitForTimeout(100);
    await page.locator('#next').click();
    await shown(next);
    const slider = (name) => page.locator(`#m-${name}`).inputValue().then(Number);
    const face = { select: await page.inputValue('#expression'), smile: await slider('AK_44_MouthSmileLeft'), jaw: await slider('AK_25_JawOpen') };
    check('an expression fading when the avatar changes lands whole on the next one',
      face.select === 'surprised' && face.smile === 0 && face.jaw === 0.5, JSON.stringify(face));
    // A slider moved off the expression: the picker says Custom, and picking the expression again re-applies it.
    await page.locator('#m-AK_25_JawOpen').fill('0.2');
    const custom = await page.inputValue('#expression');
    await page.selectOption('#expression', 'surprised');
    await page.waitForFunction(() => document.getElementById('m-AK_25_JawOpen').value === '0.5', null, { timeout: 5000 }).catch(() => {});
    check('a slider tweak makes the picker say Custom, and the expression re-applies',
      custom === 'custom' && (await slider('AK_25_JawOpen')) === 0.5, JSON.stringify({ custom, jaw: await slider('AK_25_JawOpen') }));
    // Plain arrows on the focused canvas step to the previous and next avatar.
    await page.locator('#scene').focus();
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
    const prevId = await page.evaluate(() => window.rocketboxDemo?.current()?.id ?? null);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((n) => document.body.dataset.ready === n, next, { timeout: TIMEOUT });
    const nextId = await page.evaluate(() => window.rocketboxDemo?.current()?.id ?? null);
    check('plain Left and Right arrows on the focused canvas step through avatars',
      prevId === id && nextId === next, JSON.stringify({ prevId, nextId }));

    // Without reduced motion, an active auto-rotate carries on across avatars.
    const canvasMoves = async (targetPage) => {
      const first = await targetPage.locator('#scene').screenshot();
      await targetPage.waitForTimeout(800);
      const second = await targetPage.locator('#scene').screenshot();
      return !first.equals(second);
    };
    // Still for one interval within a few seconds: a view that keeps turning
    // never is, while the last frames of a load settling do not count as motion.
    const canvasStops = async (targetPage) => {
      for (let tries = 0; tries < 6; tries++) if (!(await canvasMoves(targetPage))) return true;
      return false;
    };
    await page.locator('#rotate').click();
    await page.locator('#prev').click();
    await shown(id);
    await page.locator('#anim-pause').click();
    check('without reduced motion, auto-rotate stays pressed and keeps turning on the next avatar',
      (await page.locator('#rotate').getAttribute('aria-pressed')) === 'true' && await canvasMoves(page));
    await page.locator('#rotate').click();
    await page.locator('#anim-pause').click();

    // Under reduced motion, stepping to another avatar stops auto-rotate and clears the button's pressed state.
    const reduced = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    try {
      await reduced.route(
        (url) => url.origin !== origin,
        (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
      );
      const rpage = await reduced.newPage();
      await rpage.goto(new URL(`?avatar=${encodeURIComponent(id)}`, base).href, { waitUntil: 'load' });
      await rpage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
      const rotate = rpage.locator('#rotate');
      await rotate.click();
      check('reduced motion: clicking Auto-rotate presses the button', (await rotate.getAttribute('aria-pressed')) === 'true');
      await rpage.locator('#next').click();
      await rpage.waitForFunction((n) => document.body.dataset.ready === n, next, { timeout: TIMEOUT });
      check('reduced motion: Next clears Auto-rotate pressed state and stops rotation',
        (await rotate.getAttribute('aria-pressed')) === 'false' && await canvasStops(rpage));
      await rotate.click();
      check('reduced motion: one click on Auto-rotate starts rotation and presses the button',
        (await rotate.getAttribute('aria-pressed')) === 'true' && await canvasMoves(rpage));
      await rpage.locator('#prev').click();
      await rpage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
      check('reduced motion: Previous clears Auto-rotate pressed state and stops rotation',
        (await rotate.getAttribute('aria-pressed')) === 'false' && await canvasStops(rpage));
    } finally {
      await reduced.close();
    }
  }

  // ---------- back ----------
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.body.dataset.view === 'gallery', null, { timeout: TIMEOUT });
  ok('Escape returns to the gallery');

  // Modified arrows on the focused canvas must not step through avatars or
  // cancel browser shortcuts such as Alt+Left (Back on Windows and Linux).
  if (opened && cards.length > 1) {
    const next = cards[1];
    await page.locator(`#grid a.avatar-card[data-id="${next}"]`).click();
    await page.waitForFunction((n) => document.body.dataset.ready === n, next, { timeout: TIMEOUT });
    await page.locator('#scene').focus();
    await page.evaluate(() => {
      window.__preventedArrowKeys = [];
      window.__trackArrowPrevent = (e) => {
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) && e.defaultPrevented) {
          window.__preventedArrowKeys.push(`${e.altKey ? 'Alt+' : ''}${e.ctrlKey ? 'Ctrl+' : ''}${e.metaKey ? 'Meta+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`);
        }
      };
      window.addEventListener('keydown', window.__trackArrowPrevent);
    });
    const modified = ['Control+ArrowLeft', 'Control+ArrowRight', 'Meta+ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Alt+ArrowRight'];
    if (process.platform !== 'darwin') modified.push('Meta+ArrowLeft');
    for (const combo of modified) await page.keyboard.press(combo);
    await page.waitForTimeout(100);
    const afterModified = await page.evaluate(() => ({
      view: document.body.dataset.view,
      id: window.rocketboxDemo?.current()?.id ?? null,
      avatar: new URL(window.location.href).searchParams.get('avatar'),
      prevented: window.__preventedArrowKeys.slice(),
    }));
    check('Ctrl, Cmd, Shift and Alt+Right on the focused canvas do not change the avatar',
      afterModified.view === 'viewer' && afterModified.id === next && afterModified.avatar === next && afterModified.prevented.length === 0,
      JSON.stringify(afterModified));
    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForTimeout(100);
    const afterAltLeft = await page.evaluate(() => ({
      view: document.body.dataset.view,
      id: window.rocketboxDemo?.current()?.id ?? null,
      avatar: new URL(window.location.href).searchParams.get('avatar'),
      prevented: window.__preventedArrowKeys.slice(),
    }));
    const backToGallery = afterAltLeft.view === 'gallery' && afterAltLeft.avatar === null;
    const stayedOnAvatar = afterAltLeft.view === 'viewer' && afterAltLeft.id === next && afterAltLeft.avatar === next;
    check('Alt+Left on the focused canvas is left to the browser instead of opening the previous avatar',
      afterAltLeft.prevented.length === 0 && (backToGallery || stayedOnAvatar),
      JSON.stringify(afterAltLeft));
    if (afterAltLeft.view !== 'gallery') {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.body.dataset.view === 'gallery', null, { timeout: TIMEOUT });
    }
    await page.evaluate(() => {
      window.removeEventListener('keydown', window.__trackArrowPrevent);
      delete window.__trackArrowPrevent;
      delete window.__preventedArrowKeys;
    });
  }
  if (opened && site) {
    // The level picker compares levels on the same clip: Loop stays as it was
    // set. The next avatar, and an address with loop=, set it anew.
    const loopState = async () => ({
      pressed: await page.locator('#anim-loop').getAttribute('aria-pressed'),
      plays: (await page.evaluate(() => window.rocketboxDemo.animation()))?.loop,
    });
    const toLevel = async (lod) => {
      await page.locator(`label[for="lod-${lod}"]`).click();
      await page.waitForFunction((name) => window.rocketboxDemo.current()?.lod === name, lod, { timeout: TIMEOUT });
    };
    await page.goto(new URL(`?avatar=${id}&lod=mid`, base).href);
    await shown(id);
    await page.locator('#anim-loop').click();
    await toLevel('low');
    const kept = await loopState();
    check('a level change keeps Loop switched off, and the clip plays once', kept.pressed === 'false' && kept.plays === false, JSON.stringify(kept));
    if (cards.length > 1) {
      await page.locator('#next').click();
      await page.waitForFunction((name) => ![null, name].includes(window.rocketboxDemo.current()?.id ?? null), id, { timeout: TIMEOUT });
      const next = await loopState();
      check("the next avatar starts on its clip's own Loop default", next.pressed === 'true' && next.plays === true, JSON.stringify(next));
    }
    await page.goto(new URL(`?avatar=${id}&lod=mid&loop=false`, base).href);
    await shown(id);
    const linked = await loopState();
    await toLevel('low');
    const linkedLow = await loopState();
    check('loop=false in the address switches Loop off, and a level change keeps it',
      [linked, linkedLow].every((state) => state.pressed === 'false' && state.plays === false), JSON.stringify({ linked, linkedLow }));
  }
  if (opened && site) {
    // Capture the copied URL without touching the user's clipboard.
    await page.goto(new URL(`?avatar=${id}&lod=low&anim=walk&animTime=0.25&unrelated=1`, base).href);
    await shown(id);
    const historyLength = await page.evaluate(() => {
      Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: (url) => { window.copiedLink = url; } } });
      return window.history.length;
    });
    await page.selectOption('#lighting', 'dusk');
    await page.locator('#m-AK_25_JawOpen').fill('0.4');
    await page.locator('#copy-link').click();
    check('Copy link says "Copied" on the button itself, which is no live region',
      await page.locator('#copy-link').textContent() === 'Copied' && await page.locator('#copy-link').getAttribute('aria-live') === null);
    const link = new URL(await page.evaluate(() => window.copiedLink));
    check('the share link only includes the selected face weights and viewer settings',
      !link.searchParams.has('unrelated') && link.searchParams.get('AK_25_JawOpen') === '0.4' &&
      !link.searchParams.has('AK_44_MouthSmileLeft') && !link.searchParams.has('loop') && !link.searchParams.has('expression'));
    check('editing and copying leave history alone', await page.evaluate(() => window.history.length) === historyLength);
    await page.goto(link.href);
    await shown(id);
    const pose = await page.evaluate(() => window.rocketboxDemo.animation());
    check('a share link restores the level, paused frame, lighting and face',
      await page.evaluate(() => window.rocketboxDemo.current().lod) === 'low' &&
      pose.clip === 'walk' && pose.time === 0.25 && await page.locator('#anim-pause').getAttribute('aria-pressed') === 'true' &&
      await page.inputValue('#lighting') === 'dusk' && await page.inputValue('#m-AK_25_JawOpen') === '0.4');
    await page.locator('#anim-pause').click();
    await page.locator('#anim-inplace').click();
    await page.evaluate(() => Object.defineProperty(window.navigator, 'clipboard', { value: undefined }));
    await page.locator('#copy-link').click();
    const fallback = new URL(await page.inputValue('#share-url'));
    check('without clipboard access the selectable link preserves motion without freezing playback',
      await page.locator('#share-url').isVisible() && !fallback.searchParams.has('animTime') && fallback.searchParams.get('inplace') === 'false');

    // The field is offered with the same hint, and for as long, as the other
    // Copy button's fallback; then it goes, so it cannot show an old link.
    const offer = await page.evaluate(() => {
      const button = document.getElementById('copy-link');
      const field = document.getElementById('share-url');
      const timers = [];
      const setTimeout = window.setTimeout;
      window.setTimeout = (fn, ms) => timers.push({ fn, ms });
      try {
        button.click();
      } finally {
        window.setTimeout = setTimeout;
      }
      const shown = { label: button.textContent, visible: !field.hidden, focused: document.activeElement === field, delay: timers.at(-1)?.ms ?? null };
      timers.at(-1)?.fn();
      return { ...shown, after: { label: button.textContent, visible: !field.hidden, focused: document.activeElement === button } };
    });
    check('the link field comes with a "Press Cmd+C" or "Press Ctrl+C" hint, for at least 4 s',
      /^Press (Cmd|Ctrl)\+C$/.test(offer.label) && offer.visible && offer.focused && offer.delay >= 4000, JSON.stringify(offer));
    check('then the field goes and the button takes the focus back',
      offer.after.label === 'Copy link' && !offer.after.visible && offer.after.focused, JSON.stringify(offer.after));

    // Paused at whatever frame, and copied while an expression still fades
    // in: the link has the face the fade ends on, in short numbers.
    await page.waitForTimeout(300);
    await page.locator('#anim-pause').click();
    const settings = new URL(await page.evaluate(() => {
      const picker = document.getElementById('expression');
      picker.value = 'happy';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('copy-link').click();
      return document.getElementById('share-url').value;
    })).searchParams;
    const numbers = [...settings].filter(([name]) => name === 'animTime' || name.startsWith('AK_'));
    check('a link copied during an expression fade carries the whole expression, in numbers of at most three decimals',
      settings.has('animTime') && settings.get('AK_44_MouthSmileLeft') === '1' && numbers.every(([, value]) => /^\d+(\.\d{1,3})?$/.test(value)),
      JSON.stringify(numbers));

    // Loop switched off on a clip that loops, with a named expression: the
    // opened link plays the clip once and its picker names the expression.
    await page.locator('#anim-loop').click();
    await page.locator('#copy-link').click();
    const switched = new URL(await page.inputValue('#share-url'));
    check('a link copied with Loop switched off and an expression picked says so',
      switched.searchParams.get('loop') === 'false' && switched.searchParams.get('expression') === 'happy', switched.search);
    await page.goto(switched.href);
    await shown(id);
    const restored = {
      loop: await page.locator('#anim-loop').getAttribute('aria-pressed'),
      plays: (await page.evaluate(() => window.rocketboxDemo.animation()))?.loop,
      expression: await page.inputValue('#expression'),
      smile: await page.inputValue('#m-AK_44_MouthSmileLeft'),
    };
    check('the opened link keeps Loop off, plays the clip once and names the expression the face shows',
      restored.loop === 'false' && restored.plays === false && restored.expression === 'happy' && restored.smile === '1', JSON.stringify(restored));

    // Stepping on and straight back while the next avatar still downloads
    // leaves the avatar on screen as it was, Copy link included.
    if (cards.length > 1) {
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      const hold = async (route) => {
        await held;
        await route.continue().catch(() => {});
      };
      await page.route('**/*.glb', hold);
      cancelling = true;
      try {
        // listening before the click: the request may leave before the click returns
        const asked = page.waitForRequest('**/*.glb', { timeout: TIMEOUT });
        await page.locator('#next').click();
        await asked;
        const during = await page.locator('#copy-link').isDisabled();
        await page.locator('#prev').click();
        await page.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
        check('stepping back to the avatar on screen enables Copy link again', during && await page.locator('#copy-link').isEnabled(), `disabled while loading: ${during}`);
      } finally {
        release();
        await page.unroute('**/*.glb', hold);
        await page.waitForTimeout(250);
        cancelling = false;
      }
    }

    // The same through the history, to a link that names an expression: the
    // load is dropped, so the menu and Copy link keep the face on screen.
    if (cards.length > 1) {
      await page.selectOption('#expression', 'surprised');
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      const hold = async (route) => {
        await held;
        await route.continue().catch(() => {});
      };
      await page.route('**/*.glb', hold);
      cancelling = true;
      try {
        const asked = page.waitForRequest('**/*.glb', { timeout: TIMEOUT });
        await page.evaluate((href) => {
          window.history.pushState(null, '', href);
          window.dispatchEvent(new window.PopStateEvent('popstate'));
        }, `?avatar=${cards[1]}&expression=happy`);
        await asked;
        await page.goBack();
        await page.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
        const menu = await page.inputValue('#expression');
        // the link itself, without the clipboard
        const copied = await page.evaluate(() => {
          let url = '';
          Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: (text) => { url = text; } } });
          document.getElementById('copy-link').click();
          return new URL(url).searchParams.get('expression');
        });
        check('a dropped load of a link with an expression leaves the menu and Copy link on the face on screen',
          menu === 'surprised' && copied === 'surprised', JSON.stringify({ menu, copied }));
      } finally {
        release();
        await page.unroute('**/*.glb', hold);
        await page.waitForTimeout(250);
        cancelling = false;
      }
    }
  }

  // ---------- screen readers, keys and touch (#40) ----------
  const assistive = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await assistive.route((url) => url.origin !== origin, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    await assistive.route((url) => url.origin === origin && url.pathname === new URL(base).pathname, withoutSri);
    const apage = await assistive.newPage();
    await apage.goto(new URL('#examples', base).href, { waitUntil: 'load' });
    await apage.waitForFunction(() => document.body.dataset.view === 'examples' && document.body.dataset.app === 'ready', null, { timeout: TIMEOUT });
    // The names and levels the accessibility tree gives, not the markup.
    const titles = await apage.locator('#examples').getByRole('heading', { level: 2 }).allTextContents();
    const links = await apage.locator('#examples .example-links a').evaluateAll((all) => all.map((a) => a.getAttribute('aria-label') ?? a.textContent.trim()));
    let named = titles.length > 0 && new Set(links).size === links.length;
    for (const title of titles) {
      named &&= await apage.getByRole('link', { name: `Open ${title} live`, exact: true }).count() === 1 &&
        await apage.getByRole('link', { name: `${title} source`, exact: true }).count() === 1;
    }
    check('each example is an h2 under the page title, with links named after it',
      named && await apage.locator('#examples').getByRole('heading', { level: 3 }).count() === 0, JSON.stringify({ titles, links }));

    // The canvas takes focus and keys, and says so: its role, its label, and
    // a way to turn and zoom the view without a pointer.
    await apage.goto(new URL(`?avatar=${encodeURIComponent(id)}`, base).href, { waitUntil: 'load' });
    await apage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
    const scene = apage.getByRole('application', { name: /^3D view of the avatar\./ });
    check('the canvas is an application whose name gives its keys',
      await scene.count() === 1 && /Left and Right arrows change the avatar, W A S D turn the view, plus and minus zoom/.test(await scene.getAttribute('aria-label') ?? ''));
    if (await apage.locator('#rotate').getAttribute('aria-pressed') === 'true') await apage.locator('#rotate').click();
    await apage.waitForTimeout(600); // a turn under way comes to rest
    await apage.locator('#scene').focus();
    // Where the camera is from the avatar: the angle round it, its height, its distance.
    const eye = async () => {
      const [x, y, z] = await apage.evaluate(() => window.rocketboxDemo.camera());
      return { angle: Math.atan2(x, z), y, flat: Math.hypot(x, z) };
    };
    const press = async (key) => {
      await apage.keyboard.press(key);
      return eye();
    };
    const start = await eye();
    const left = await press('a');
    const centre = await press('d');
    const up = await press('w');
    const level = await press('s');
    const near = await press('+');
    const nearer = await press('=');
    const far = await press('-');
    const close = (a, b) => Math.abs(a - b) < 1e-3;
    check('A and D turn the view round the avatar, and back',
      close(left.angle, start.angle - Math.PI / 12) && close(left.y, start.y) && close(centre.angle, start.angle) && close(centre.flat, start.flat),
      JSON.stringify({ start, left, centre }));
    check('W and S tilt the view, and back', up.y > start.y + 0.05 && close(level.y, start.y) && close(level.angle, start.angle), JSON.stringify({ start, up, level }));
    check('plus and minus zoom in and out', near.flat < start.flat * 0.9 && nearer.flat < near.flat * 0.9 && close(far.flat, near.flat), JSON.stringify({ start, near, nearer, far }));
    for (let presses = 0; presses < 40; presses += 1) await apage.keyboard.press('+');
    const nearest = await eye();
    const pressedAgain = await press('+');
    check('zooming by key stops at the nearest distance the controls allow',
      nearest.flat > 0.2 && nearest.flat < near.flat && close(pressedAgain.flat, nearest.flat), JSON.stringify({ nearest, pressedAgain }));
    check('the view keys leave the avatar and the page where they were',
      await apage.evaluate(() => window.rocketboxDemo.current()?.id) === id && await apage.evaluate(() => document.activeElement?.id) === 'scene');

    // What changes without moving the focus is said through the one polite
    // live region: every text it takes is kept here, as a screen reader hears it.
    await apage.evaluate(() => {
      window.__said = [];
      const region = document.getElementById('announce');
      new window.MutationObserver(() => {
        if (region.textContent) window.__said.push(region.textContent);
      }).observe(region, { childList: true, characterData: true, subtree: true });
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
    });
    const said = async () => {
      await apage.waitForTimeout(300);
      return apage.evaluate(() => window.__said.splice(0));
    };
    check('the live region is a polite status in the accessibility tree, with nothing to see',
      await apage.locator('#announce').evaluate((region) => {
        const box = region.getBoundingClientRect();
        const style = window.getComputedStyle(region);
        return region.getAttribute('role') === 'status' && !region.closest('[hidden]') && style.display !== 'none' && style.visibility !== 'hidden' && box.width <= 1 && box.height <= 1;
      }));
    if (cards.length > 1) {
      const name = (avatar) => avatar.replace(/_/g, ' ');
      await apage.keyboard.press('ArrowRight'); // the canvas still has the focus
      await apage.waitForFunction((n) => document.body.dataset.ready === n, cards[1], { timeout: TIMEOUT });
      const byKey = await said();
      await apage.locator('#prev').focus();
      await apage.keyboard.press('Enter');
      await apage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
      const byButton = await said();
      check('stepping to another avatar says its name, by arrow key and by button',
        byKey.join('|') === `Showing ${name(cards[1])}` && byButton.join('|') === `Showing ${name(id)}` &&
        await apage.evaluate(() => document.activeElement?.id) === 'prev', JSON.stringify({ byKey, byButton }));
    }
    const levels = apage.locator('#lods input:not(:checked)');
    if (await levels.count() > 0) {
      const level = await apage.evaluate(() => window.rocketboxDemo.current().lod);
      await levels.first().evaluate((input) => input.click()); // the level buttons are rebuilt by the pick
      await apage.waitForFunction(([n, was]) => document.body.dataset.ready === n && window.rocketboxDemo.current().lod !== was, [id, level], { timeout: TIMEOUT });
      const onLevel = await said();
      check('another level of the same avatar announces no avatar change', onLevel.length === 0, JSON.stringify(onLevel));
    }
    await apage.locator('#copy-link').click();
    const linkSaid = await said();
    await apage.locator('#copy').click();
    const codeSaid = await said();
    await apage.locator('#copy').click();
    const codeSaidAgain = await said();
    check('Copy link and Copy say so, each time they are pressed',
      linkSaid.join('|') === 'Link copied' && codeSaid.join('|') === 'Code copied' && codeSaidAgain.join('|') === 'Code copied',
      JSON.stringify({ linkSaid, codeSaid, codeSaidAgain }));
  } finally {
    await assistive.close();
  }
  // A phone: the face sliders are tall enough for a finger.
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await touch.route((url) => url.origin !== origin, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    await touch.route((url) => url.origin === origin && url.pathname === new URL(base).pathname, withoutSri);
    const tpage = await touch.newPage();
    await tpage.goto(new URL(`?avatar=${encodeURIComponent(id)}`, base).href, { waitUntil: 'load' });
    await tpage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
    const sliders = await tpage.evaluate(() => ({
      coarse: window.matchMedia('(pointer: coarse)').matches,
      heights: [...document.querySelectorAll('#morphs input[type="range"]')].map((input) => input.getBoundingClientRect().height),
    }));
    check('on a touch screen the face sliders are at least 24 px tall',
      sliders.coarse && sliders.heights.length > 0 && Math.min(...sliders.heights) >= 24, JSON.stringify({ coarse: sliders.coarse, least: Math.min(...sliders.heights) }));
  } finally {
    await touch.close();
  }

  // ---------- the clip set beside the avatar (#86) ----------
  // The avatar shows when its own file is in. Its clip set is asked for at
  // the same time, not after it, and a set that is slow or fails does not
  // hold the avatar back: its clips start when they arrive.
  {
    const isClips = (url) => /\/animations\/[^/]+\.glb$/.test(url.pathname);
    const isAvatar = (url) => url.pathname.endsWith('.glb') && !isClips(url);
    const quiet = async (context) => {
      await context.route((url) => url.origin !== origin, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
      await context.route((url) => url.origin === origin && url.pathname === new URL(base).pathname, withoutSri);
    };
    const waiting = (p) => p.evaluate(() => ({
      current: window.rocketboxDemo.current()?.id ?? null,
      ready: document.body.dataset.ready,
      overlay: !document.getElementById('loading').hidden,
      animation: window.rocketboxDemo.animation(),
      note: document.getElementById('anim-note').textContent,
      card: document.getElementById('anim-card').checkVisibility(),
      switches: document.getElementById('anim-loop').checkVisibility(),
      failed: document.getElementById('anim-error').checkVisibility(),
      talk: !document.getElementById('talk').disabled,
    }));
    const slow = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await quiet(slow);
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      let clipsAsked;
      const asked = new Promise((resolve) => { clipsAsked = resolve; });
      await slow.route(isClips, async (route) => {
        clipsAsked(true);
        await held;
        await route.continue().catch(() => {});
      });
      // The first avatar's file waits for the clip set's request, a while at
      // most: one that comes only after the avatar is in never arrives here.
      let together = null;
      await slow.route(isAvatar, async (route) => {
        const first = together === null;
        const came = await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, 3000, false))]);
        if (first) together = came;
        await route.continue().catch(() => {});
      });
      const spage = await slow.newPage();
      const errors = [];
      spage.on('pageerror', (e) => errors.push(e.message));
      spage.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      try {
        // a link that names a clip and both switches: they hold when the set comes late
        await spage.goto(new URL(`?avatar=${encodeURIComponent(id)}&anim=walk&loop=false&inplace=false`, base).href);
        await spage.waitForFunction(() => window.rocketboxDemo?.current() && document.getElementById('loading').hidden, null, { timeout: TIMEOUT });
        check('the clip set is asked for while the avatar still downloads', together === true);
        const before = await waiting(spage);
        check('the avatar is on screen, the loading bar gone and Talk ready, while its clip set still downloads',
          before.current === id && !before.overlay && before.talk && before.animation === null && before.ready === '', JSON.stringify(before));
        check('the Animation card says the clips are loading, with nothing to press yet',
          before.card && before.note === 'Loading animations…' && !before.switches && !before.failed, JSON.stringify(before));
        const read = await readCanvas(spage);
        const above = read.error ? null : canvasVerdict(upperRows(read.rgba, read.cols, read.rows, ABOVE_GROUND));
        check('the avatar stands in view before its clips are in', !!above && !above.empty, read.error ?? JSON.stringify({ colours: above.colours, drawn: above.drawn }));

        if (cards.length > 1) {
          // On to the next avatar and straight back while that one downloads:
          // the one on screen still gets its clips, and is ready only then.
          let releaseNext;
          const heldNext = new Promise((resolve) => { releaseNext = resolve; });
          const holdNext = async (route) => {
            await heldNext;
            await route.continue().catch(() => {});
          };
          await spage.route(isAvatar, holdNext);
          try {
            const next = spage.waitForRequest((r) => isAvatar(new URL(r.url())), { timeout: TIMEOUT });
            await spage.locator('#next').click();
            await next;
            await spage.goBack();
            await spage.waitForFunction((n) => new URLSearchParams(window.location.search).get('avatar') === n, id, { timeout: TIMEOUT });
            await spage.waitForTimeout(250);
            const back = await waiting(spage);
            check('stepping on and back keeps the avatar waiting for its clips, without an error',
              back.current === id && back.ready === '' && back.card && !back.failed && back.note === 'Loading animations…', JSON.stringify(back));
          } finally {
            releaseNext();
            await spage.unroute(isAvatar, holdNext);
          }
        }

        release();
        await spage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
        const after = await spage.evaluate(() => ({
          animation: window.rocketboxDemo.animation(),
          loop: document.getElementById('anim-loop').getAttribute('aria-pressed'),
          inPlace: document.getElementById('anim-inplace').getAttribute('aria-pressed'),
          chip: document.querySelector('input[name="clip"]:checked')?.value ?? null,
          switches: document.getElementById('anim-loop').checkVisibility(),
          note: document.getElementById('anim-note').textContent,
        }));
        check('clips that arrive late start the clip the link names, with its Loop and In place switches',
          after.animation?.clip === 'walk' && after.animation.loop === false && after.loop === 'false' && after.inPlace === 'false' &&
          after.chip === 'walk' && after.switches && after.note !== 'Loading animations…', JSON.stringify(after));
        check('no error while the clips came late', errors.length === 0, errors.join(' | '));
      } finally {
        release();
      }
    } finally {
      await slow.close();
    }

    const broken = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await quiet(broken);
      await broken.route(isClips, (route) => route.abort());
      const bpage = await broken.newPage();
      await bpage.goto(new URL(`?avatar=${encodeURIComponent(id)}`, base).href);
      await bpage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
      const state = await waiting(bpage);
      const read = await readCanvas(bpage);
      const above = read.error ? null : canvasVerdict(upperRows(read.rgba, read.cols, read.rows, ABOVE_GROUND));
      check('a clip set that fails leaves the avatar on screen, with a note in place of the Animation card',
        state.current === id && !state.overlay && state.failed && !state.card && state.animation === null && !!above && !above.empty, JSON.stringify(state));
    } finally {
      await broken.close();
    }
  }

  // ---------- before the viewer's script is in (#87) ----------
  // A card opens the viewer at once, and its script follows. Until it is in,
  // the avatar's name shows and nothing that needs the script can be pressed.
  {
    const early = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await early.route((url) => url.origin !== origin, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
      await early.route((url) => url.origin === origin && url.pathname === new URL(base).pathname, withoutSri);
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      await early.route((url) => /\/viewer[^/]*\.js$/.test(url.pathname), async (route) => {
        await held;
        await route.continue().catch(() => {});
      });
      const epage = await early.newPage();
      try {
        await epage.goto(base, { waitUntil: 'load' });
        await epage.waitForFunction(() => document.body.dataset.app === 'ready', null, { timeout: TIMEOUT });
        const script = epage.waitForRequest((r) => /\/viewer[^/]*\.js$/.test(new URL(r.url()).pathname), { timeout: TIMEOUT });
        await epage.locator(`#grid a.avatar-card[data-id="${id}"]`).click();
        await script;
        const pressable = () => epage.evaluate(() => new Promise((done) => requestAnimationFrame(() => done({
          title: document.getElementById('viewer-title').checkVisibility() ? document.getElementById('viewer-title').textContent : null,
          shown: ['back', 'prev', 'next', 'talk', 'rotate', 'lighting', 'anim-loop', 'copy', 'reset', 'download']
            .filter((name) => document.getElementById(name).checkVisibility()),
        }))));
        const before = await pressable();
        const name = await epage.locator(`#grid a.avatar-card[data-id="${id}"] .card-title`).textContent();
        check('before the viewer script is in, the avatar\'s name shows, with All avatars and no control that needs the script',
          before.title === name && before.shown.join() === 'back', JSON.stringify(before));
        release();
        await epage.waitForFunction((n) => document.body.dataset.ready === n, id, { timeout: TIMEOUT });
        const after = await pressable();
        check('with the script in, the controls and Previous/Next show',
          ['prev', 'next', 'talk', 'rotate', 'lighting', 'anim-loop', 'copy', 'download'].every((n) => after.shown.includes(n)), JSON.stringify(after));
      } finally {
        release();
      }
    } finally {
      await early.close();
    }
  }

  // a late console message or request still counts
  await page.waitForTimeout(250);
} catch (err) {
  fail(`the test stopped: ${err.message}`);
} finally {
  await browser.close();
  await site?.close();
}

console.log(problems.length ? `\nSMOKE TEST FAILED (${problems.length}):\n${problems.map((p) => `- ${p}`).join('\n')}` : '\nSmoke test passed');
process.exit(problems.length ? 1 : 0);
