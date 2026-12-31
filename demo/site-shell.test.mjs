// node --test demo/site-shell.test.mjs
//
// The site shell around the demo: the favicon, the 404 page, and each live
// example's way back to the demo and its source. Reads files only.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const here = import.meta.dirname;
const read = (...parts) => readFileSync(join(here, ...parts), 'utf8');

const EXAMPLES = ['plain-html', 'cdn-library', 'vite-library', 'react-three-fiber', 'nextjs', 'face-tracking', 'react-avatar-table'];

test('the demo has an SVG favicon from the brand mark, copied to the site root', () => {
  const favicon = read('favicon.svg');
  assert.match(favicon, /<svg[^>]*viewBox="0 0 24 24"/);
  assert.match(favicon, /<circle cx="12" cy="6" r="3\.2"\/>/); // the header brand mark
  assert.match(read('index.html'), /<link rel="icon" href="\.\/favicon\.svg" type="image\/svg\+xml" \/>/);
  // A stable path, so the examples and the 404 page can name it.
  assert.match(read('vite.config.js'), /'favicon\.svg', '404\.html'/);
});

test('the 404 page is in the site look and links to the gallery and the examples', () => {
  const page = read('404.html');
  assert.match(page, /<title>Page not found · rocketbox-threejs<\/title>/);
  assert.match(page, /<main>/);
  assert.match(page, /<h1>Page not found<\/h1>/);
  assert.match(page, /href="\/rocketbox-threejs\/favicon\.svg"/);
  assert.match(page, /href="\/rocketbox-threejs\/">Avatar gallery</);
  assert.match(page, /href="\/rocketbox-threejs\/#examples">Examples</);
});

// The Next.js example has no index.html: its layout is checked below.
for (const name of EXAMPLES.filter((name) => name !== 'nextjs')) {
  test(`${name}: a description, the favicon, and a link back to the demo and its source`, () => {
    const index = read('..', 'examples', name, 'index.html');
    assert.match(index, /<meta name="description" content="[^"]+" \/>/);
    assert.match(index, /<link rel="icon" href="\.\.\/\.\.\/favicon\.svg" type="image\/svg\+xml" \/>/);
    // The React examples render their panel; the rest carry it in the page.
    const panel = name === 'react-three-fiber' ? read('..', 'examples', name, 'src', 'App.jsx')
      : name === 'react-avatar-table' ? read('..', 'examples', name, 'src', 'App.tsx')
      : index;
    assert.match(panel, /href="https:\/\/ch-bas\.github\.io\/rocketbox-threejs\/">rocketbox-threejs demo</);
    assert.ok(panel.includes(`https://github.com/ch-bas/rocketbox-threejs/tree/main/examples/${name}`), 'no source link');
    if (name !== 'react-avatar-table') {
      assert.match(panel, /<main[\s>]/);
      assert.match(panel, /<h1>/);
    }
  });
}

test('nextjs: a description, the favicon, and a link back to the demo and its source', () => {
  const layout = read('..', 'examples', 'nextjs', 'app', 'layout.tsx');
  assert.match(layout, /description: '[^']+'/);
  // Next.js links app/icon.svg by itself, under the example's own path.
  assert.equal(read('..', 'examples', 'nextjs', 'app', 'icon.svg'), read('favicon.svg'));
  assert.match(layout, /href="https:\/\/ch-bas\.github\.io\/rocketbox-threejs\/">rocketbox-threejs demo</);
  assert.ok(layout.includes('https://github.com/ch-bas/rocketbox-threejs/tree/main/examples/nextjs'), 'no source link');
  assert.match(layout, /<main>/);
  assert.match(layout, /<h1>/);
});

test('react-avatar-table: small screens hide only the FrontFamily note, not the way back', () => {
  const styles = read('..', 'examples', 'react-avatar-table', 'src', 'styles.css');
  assert.match(styles, /\.credit-note \{\s*display: none;/);
  assert.doesNotMatch(styles, /\.credit \{\s*display: none;/);
  const panel = read('..', 'examples', 'react-avatar-table', 'src', 'App.tsx');
  assert.match(panel, /className="credit-note"/);
});

test('face-tracking: the way back sits above the live shape list, so it stays still', () => {
  const index = read('..', 'examples', 'face-tracking', 'index.html');
  assert.ok(index.indexOf('class="back"') < index.indexOf('id="shapes"'));
});

test('the demo pins GoatCounter with SRI and a CSP that allows only what it needs', () => {
  const html = read('index.html');
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)" \/>/);
  assert.ok(csp, 'no Content-Security-Policy meta tag');
  const directives = Object.fromEntries(
    csp[1].split('; ').map((part) => {
      const [name, ...values] = part.split(' ');
      // A set of whole source expressions: each is matched exactly, never as part of a longer one.
      return [name, new Set(values)];
    }),
  );
  assert.deepEqual([...directives['default-src']], ["'self'"]);
  assert.ok(directives['script-src'].has("'self'"));
  assert.ok(directives['script-src'].has('https://gc.zgo.at'));
  assert.ok(directives['script-src'].has("'wasm-unsafe-eval'"));
  assert.ok(directives['connect-src'].has('https://rocketbox-three.goatcounter.com'));
  assert.ok(directives['img-src'].has('blob:'));
  // count.v5.js sends an image request when sendBeacon refuses.
  assert.ok(directives['img-src'].has('https://rocketbox-three.goatcounter.com'));
  // The inline script's hash is in script-src, so no 'unsafe-inline' is needed.
  const inline = html.match(/<script>([\s\S]*?)<\/script\s*>/i);
  assert.ok(inline, 'no inline script');
  const hash = createHash('sha256').update(inline[1], 'utf8').digest('base64');
  assert.ok(directives['script-src'].has(`'sha256-${hash}'`), 'the CSP hash does not match the inline script');
  assert.ok(!directives['script-src'].has("'unsafe-inline'"));
  assert.doesNotMatch(html, /count\.js/);
  const counter = html.match(/<script data-goatcounter="https:\/\/rocketbox-three\.goatcounter\.com\/count"[^>]*><\/script>/);
  assert.ok(counter, 'no GoatCounter script tag');
  assert.match(counter[0], /src="https:\/\/gc\.zgo\.at\/count\.v5\.js"/);
  assert.match(counter[0], /crossorigin="anonymous"/);
  assert.match(counter[0], /integrity="sha384-atnOLvQb9t\+jTSipvd75X2yginT4PjVbqDdlJAmxMm\+wYElFmeR6EmLP5bYeoRVQ"/);
});

test('a script that adds a style tag to the page runs it without the CSP', () => {
  // style-src 'self' refuses page.addStyleTag's inline sheet.
  for (const file of readdirSync(here).filter((name) => name.endsWith('.mjs'))) {
    const source = read(file);
    if (/\.add(Style|Script)Tag\(/.test(source)) assert.match(source, /bypassCSP: true/, file);
  }
});

test('the footer names the visit counting and its switch sets skipgc', () => {
  const html = read('index.html');
  assert.match(html, /Visits are counted without cookies/);
  assert.match(html, /href="https:\/\/github\.com\/ch-bas\/rocketbox-threejs\/blob\/main\/README\.md#privacy"/);
  assert.match(html, /<input type="checkbox" id="count-toggle" \/> Don't count me/);
  assert.match(html, /localStorage\.setItem\('skipgc', 't'\)/);
  assert.match(html, /localStorage\.removeItem\('skipgc'\)/);
});

test('each example has an h2 and links named after it', () => {
  const html = read('index.html');
  const cards = html.split('<li class="example">').slice(1);
  assert.equal(cards.length, EXAMPLES.length);
  const names = new Set();
  cards.forEach((card, i) => {
    const title = card.match(/<h2 class="example-title">([^<]+)<\/h2>/)?.[1];
    assert.ok(title, `${EXAMPLES[i]}: no h2 title`);
    // The visible text stays short; the name a screen reader lists says which example.
    assert.ok(card.includes(`data-goatcounter-click="example:${EXAMPLES[i]}" aria-label="Open ${title} live">Open live</a>`), `${EXAMPLES[i]}: Open live`);
    assert.ok(card.includes(`data-goatcounter-click="example-source:${EXAMPLES[i]}" aria-label="${title} source">Source</a>`), `${EXAMPLES[i]}: Source`);
    names.add(title);
  });
  assert.equal(names.size, cards.length, 'two examples share a title');
  // The page's headings step down one level at a time.
  assert.doesNotMatch(html, /<h3[\s>]/);
});

test('sliders are at least 24 px tall for a coarse pointer', () => {
  const block = read('style.css').match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/);
  assert.ok(block, 'no (pointer: coarse) block');
  const height = block[1].match(/input\[type="range"\]\s*\{[^}]*min-height:\s*(\d+)px;/);
  assert.ok(height && Number(height[1]) >= 24, 'the sliders have no minimum height there');
});

test('the canvas is an interactive element whose label names its keys', () => {
  const canvas = read('index.html').match(/<canvas id="scene"[^>]*>/)?.[0] ?? '';
  // It takes focus and keys: not an image.
  assert.match(canvas, /role="application"/);
  const label = canvas.match(/aria-label="([^"]+)"/)?.[1] ?? '';
  assert.match(label, /Left and Right arrows change the avatar/);
  assert.match(label, /W A S D turn the view, plus and minus zoom/);
  // The keys the label names are the keys the viewer listens for.
  const keys = read('viewer.js').match(/const VIEW_KEYS = \{([\s\S]*?)\n {2}\};/)?.[1] ?? '';
  for (const key of ['a:', 'd:', 'w:', 's:', "'+':", "'-':"]) assert.ok(keys.includes(`\n    ${key} `), `no ${key} in VIEW_KEYS`);
});
