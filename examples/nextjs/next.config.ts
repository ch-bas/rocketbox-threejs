import { join } from 'node:path';
import type { NextConfig } from 'next';

// Your own app needs nothing of this file: it is for this repository.

// `npm run dev:source` and `npm run build:source` take rocketbox-threejs from
// the repository's src/ folder instead of the npm package in node_modules: for
// working on the loader, and for the build of the project's site. They run on
// webpack, because Turbopack does not find ./avatar.ts for the import of
// './avatar.js' in that source.
const source = process.env.npm_lifecycle_event?.endsWith(':source') ?? false;

// The path the project's site serves this example under. The site is static
// files, so the build is then an export, written to out/.
const basePath = process.env.SITE_BASE_PATH;

const config: NextConfig = {
  // Without it Next.js looks for the project's root in the folders above.
  turbopack: { root: import.meta.dirname },
  ...(basePath && { output: 'export', basePath, trailingSlash: true }),
  ...(source && {
    experimental: { externalDir: true },
    webpack(webpackConfig) {
      const { resolve } = webpackConfig;
      resolve.alias['rocketbox-threejs$'] = join(import.meta.dirname, '../../src/lib/index.ts');
      resolve.extensionAlias = { '.js': ['.ts', '.js'] };
      // The loader is outside this folder: make it use this project's copy of
      // three.js, never one from the repository root.
      resolve.modules = [join(import.meta.dirname, 'node_modules'), 'node_modules'];
      return webpackConfig;
    },
  }),
};

export default config;
