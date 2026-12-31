# Next.js

A minimal [Next.js](https://nextjs.org) project (App Router): a server component that names the avatar's file with `avatarUrl`, and a client component that loads the avatar in an effect, plays `idle` and frees everything when you leave the page.

![Screenshot](screenshot.jpg)

## Run it

From this folder, fetch the avatar and its clip set from the project site, then start the dev server:

```bash
node ../fetch-avatars.mjs nextjs
npm install
npm run dev                # or: npm run build && npm start
```

`npm install` takes `rocketbox-threejs` from npm, at the version pinned in `package.json`, as your own app would (`npm install rocketbox-threejs three`). Nothing has to be built at the repository root.

The avatars are not in git. To skip the download, add `?base=https://ch-bas.github.io/rocketbox-threejs/` to the page URL, which loads them from the [demo site](https://ch-bas.github.io/rocketbox-threejs/). Any folder that has `Female_Adult_01.mid.glb` and `animations/rocketbox-anims-female.glb` works as the base; `NEXT_PUBLIC_AVATAR_BASE`, set when building, changes the default, `/avatars/`.

## The files

- [`components/AvatarViewer.tsx`](components/AvatarViewer.tsx) is the part to copy. The wiki page [Next.js](../../docs/wiki/Nextjs.md) explains it.
- `components/Viewer.tsx` is for this example only: it reads `?base=` and says what to do when the files are missing.
- `app/page.tsx` is the server component, `app/about/page.tsx` a second route to go to.
- `next.config.ts` is for this repository only (see below). The package needs no configuration: no `transpilePackages`, no `ssr: false`.

## Clean-up

`node smoke-test.mjs`, after `npm run build`, opens the example in headless Chromium with the fixture avatars, under `next start` and under `next dev`, where React's StrictMode runs every effect twice. It goes to the other route and back 20 times, and checks that each renderer held nothing of the avatar any more when it was disposed of (`renderer.info.memory`), that no canvas is left, and that a change of route cancels a download. It needs the repository's own `npm install` at the root, for Playwright. CI runs it on every push.

### Against the loader in this repository

When you work on the loader (`src/`), run the example on its source instead of the npm package:

```bash
npm run dev:source         # or: npm run build:source
```

`next.config.ts` then points `rocketbox-threejs` at `../../src/lib/index.ts`. These two scripts use webpack: Turbopack, which the others use, does not find `avatar.ts` for the import of `./avatar.js` in that source. The project's site (the Pages workflow) builds the example this way, as a static export: `SITE_BASE_PATH` is the path it is served under.
