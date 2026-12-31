# Examples

Small, self-contained examples to copy from. Each folder runs on its own and has its own README.

| Example | Shows | Build step |
| --- | --- | --- |
| [`plain-html/`](plain-html/) | One HTML file: three.js from a CDN, `GLTFLoader` + `MeshoptDecoder`, face shapes moved by sliders | none |
| [`cdn-library/`](cdn-library/) | One HTML file: three.js and the `rocketbox-threejs` loader from one CDN import map (`loadAvatar`, `loadClipSet`, `AvatarAnimator`), `idle` playing and a button that waves once | none |
| [`vite-library/`](vite-library/) | The `rocketbox-threejs` loader: `loadAvatar`, `setMorph`, `AvatarAnimator`, `avatarLod` with two levels, a crowd of 20 from `clone()`, `dispose()`; `?renderer=webgpu` draws it with three's `WebGPURenderer` | Vite |
| [`react-three-fiber/`](react-three-fiber/) | React Three Fiber: load once, clone per instance, face shapes from React state, clean disposal under StrictMode | Vite |
| [`nextjs/`](nextjs/) | Next.js App Router: a server component beside a client component that loads the avatar in an effect, and a clean-up checked under StrictMode and after changes of route | Next.js |
| [`face-tracking/`](face-tracking/) | MediaPipe Face Landmarker blendshapes mapped to the avatar's `AK_…` shapes, from a webcam or a fake input | none |
| [`react-avatar-table/`](react-avatar-table/) | All 115 avatars in a searchable, sortable, paged table built with [FrontFamily](https://frontfamily.com), next to a three.js viewer with every control of the demo's: levels of detail, lip sync, lighting, all the clips, face shapes, stats and the code to copy; the previous avatar is disposed on every switch | Vite |

<p>
  <img src="plain-html/screenshot.jpg" alt="plain-html" width="240">
  <img src="cdn-library/screenshot.jpg" alt="cdn-library" width="240">
  <img src="vite-library/screenshot.jpg" alt="vite-library" width="240">
  <img src="react-three-fiber/screenshot.jpg" alt="react-three-fiber" width="240">
  <img src="nextjs/screenshot.jpg" alt="nextjs" width="240">
  <img src="face-tracking/screenshot.jpg" alt="face-tracking" width="240">
  <img src="react-avatar-table/screenshot.jpg" alt="react-avatar-table" width="240">
</p>

## The avatar files

The `.glb` files are not in git. Every example loads them from a base URL that defaults to a local `./avatars/` folder:

- `plain-html/avatars/`, `cdn-library/avatars/` and `face-tracking/avatars/`, next to `index.html`;
- `vite-library/public/avatars/` and `react-three-fiber/public/avatars/` (Vite serves `public/` at the root);
- `nextjs/public/avatars/` (Next.js serves `public/` at the root too);
- `react-avatar-table/` reads the repository's `out/` folder as `./avatars/`.

From the repository root, `node examples/fetch-avatars.mjs <example>` downloads the files that example names from the [demo site](https://ch-bas.github.io/rocketbox-threejs/) into that folder and checks each sha256 against its `index.json`, which catches a download that was cut short or damaged. A redirect is followed only on the host the files are asked of; one to another host stops the download. For `react-avatar-table` that is 233 files, about 136 MB, written into `out/`; an `out/` that already holds a build is left as it is. Those folders are ignored by git.

To skip the download, add `?base=https://ch-bas.github.io/rocketbox-threejs/` to the page URL, or set `VITE_AVATAR_BASE` when building the Vite examples, `NEXT_PUBLIC_AVATAR_BASE` for `nextjs`. Any other `?base=<url>` works too. A build's `out/` folder (see "Building from source" in the main README) or an unzipped [release zip](https://github.com/ch-bas/rocketbox-threejs/releases) also has the files. Every example runs live on the [demo site](https://ch-bas.github.io/rocketbox-threejs/#examples), which serves them from its root. GitHub Pages allows cross-origin requests, so `?base=https://ch-bas.github.io/rocketbox-threejs/` works from your own page too.

## Running them

The three HTML examples need any static server, because module scripts do not load from `file://`:

```bash
cd examples/plain-html      # or examples/cdn-library, examples/face-tracking
npx serve .
```

`cdn-library` takes `rocketbox-threejs` from jsDelivr, at the version in its import map. The Vite and Next.js examples take it from npm, at the version pinned in their `package.json`, so they run from a fresh clone with nothing built at the repository root:

```bash
cd examples/vite-library            # or examples/react-three-fiber, examples/react-avatar-table, examples/nextjs
npm install
npm run dev                         # or: npm run build && npm run preview (nextjs: npm start)
```

To run one on the loader in this repository instead (`src/lib/`, read as source: no `npm run build:lib` needed), use Vite's `source` mode (`nextjs` has the same two scripts, on webpack). The Pages workflow builds the site's copies this way:

```bash
npm run dev:source                  # or: npm run build:source
```

`node --test examples/examples.test.mjs` checks that the four examples keep both ways.

`vite-library` also has a browser smoke test, which CI runs on its source build: it opens the page with `WebGLRenderer`, with `WebGPURenderer` (`?renderer=webgpu`) and with `WebGPURenderer` on its WebGL 2 backend (`?renderer=webgpu-webgl`), using the fixture avatars in `demo/fixture/`, and fails on an error, an empty canvas, a crowd that does not move or geometry left after "Dispose everything". It needs the repository's own `npm install` (for Playwright) at the root:

```bash
cd examples/vite-library
npm run build:source
node smoke-test.mjs                 # --require-webgpu on a machine with a GPU, --no-webgpu as CI runs it
```

`nextjs` has a browser smoke test too, for its clean-up: see [its README](nextjs/README.md#clean-up).

Each example installs into its own `node_modules/`; neither those nor `dist/` are committed.

## Versions

Pinned in each example:

- three.js 0.188.0 (CDN import maps and `package.json`)
- `rocketbox-threejs` 0.3.0 (`package.json` of the Vite and Next.js examples, and the import map of `cdn-library`); `node scripts/check-release.mjs` checks that they agree
- Vite 8.4.5
- React 19.3.1, React DOM 19.3.1, React Three Fiber 9.8.2, `@vitejs/plugin-react` 6.4.0
- Next.js 16.5.3 (`nextjs`)
- TypeScript 7.1.2 (`react-avatar-table` and `nextjs`)
- `@mediapipe/tasks-vision` 1.4.0 (jsDelivr), with the `float16/1` Face Landmarker model

## How they were checked

Each example was run in headless Chromium against the converted files: the screenshots above are from those runs. The Vite and React Three Fiber examples were built, and their clean-up was checked through `renderer.info.memory` (geometries back to 0 after disposing); the avatar table's GPU counts stay the same after switching between ten avatars and back. The `vite-library` renderer smoke test runs in CI on every push (see above); the runners have no GPU and their software WebGPU fails, so CI hides WebGPU (`--no-webgpu`) and `?renderer=webgpu` tests `WebGPURenderer` on its WebGL 2 backend. The WebGPU backend itself was checked on a Mac with `--require-webgpu`. The face tracking smoke test checks camera start, stop and source switching using Chromium's fake camera; checking actual tracking quality still needs a webcam. The face tracking example's camera path was also run with the real MediaPipe 1.4.0 and Chromium's fake camera device (headless Chromium 160 on macOS): start, 150 seconds with the tracker running, stop, with every request recorded. After the start the page contacted jsDelivr, Google's storage and `odml.pa.googleapis.com` (MediaPipe's usage log), and no other host.
