import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `--mode source` (npm run dev:source, npm run build:source) takes
// rocketbox-threejs from the repository's src/ folder instead of the npm
// package in node_modules: for working on the loader, and for the build of
// the project's site.
function loaderSource(mode) {
  // The published version pinned here predates the hooks. Use this checkout's
  // entry until the next release, and match the subpath before the root.
  const hooks = { 'rocketbox-threejs/r3f': resolve(import.meta.dirname, '../../src/lib/r3f.ts') };
  if (mode !== 'source') return hooks;
  return { ...hooks, 'rocketbox-threejs': resolve(import.meta.dirname, '../../src/lib/index.ts') };
}

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react()],
  resolve: {
    alias: loaderSource(mode),
    // In source mode the loader is outside this folder: make it use
    // this project's copy of three.js, never one from the repository root.
    dedupe: ['three', 'react', '@react-three/fiber'],
  },
}));
