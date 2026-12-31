# Next.js

The loader works in a Next.js app without any configuration: no `transpilePackages`, no `ssr: false`. Importing it on the server is fine, and `avatarUrl()` works in a server component. **Loading works only in the browser**, so call `loadAvatar` and `loadClipSet` in an effect of a client component. On the server a path such as `/avatars/` is no URL to fetch, and with a full URL three.js stops at "ProgressEvent is not defined".

The code below is from [examples/nextjs](https://github.com/ch-bas/rocketbox-threejs/tree/main/examples/nextjs), a small App Router project that CI builds and opens in a browser. It also [runs live](https://ch-bas.github.io/rocketbox-threejs/examples/nextjs/).

## 1. Install

```bash
npm install rocketbox-threejs three
npm install --save-dev @types/three   # for TypeScript
```

## 2. Put the files in `public/`

Next.js serves `public/` at the root of the site. Take the files from the [release zips](https://github.com/ch-bas/rocketbox-threejs/releases) (see [[Getting started]]):

```
public/avatars/Female_Adult_01.mid.glb
public/avatars/animations/rocketbox-anims-female.glb
```

The clip sets may be in any folder, such as `public/animations/`: name it in `clipsUrl` below. With a [`basePath`](https://nextjs.org/docs/app/api-reference/config/next-config-js/basePath) in your `next.config`, write it in front of both folders (`/my-base/avatars/`): Next.js adds it to its own links, not to the files you load yourself.

## 3. The client component

`components/AvatarViewer.tsx`:

```tsx
'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type Avatar, AvatarAnimator, clipSetUrl, clipSkeletonFor, loadAvatar, loadClipSet } from 'rocketbox-threejs';
import * as THREE from 'three';

type Props = {
  id: string; // 'Female_Adult_01'
  baseUrl: string; // the folder of the avatar files: '/avatars/'
  clipsUrl: string; // the folder of the clip sets: '/avatars/animations/'
  fallback?: ReactNode; // shown under the message when something fails
};

export function AvatarViewer({ id, baseUrl, clipsUrl, fallback }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | Error>('loading');

  // Everything three.js happens in this effect. Effects run in the browser
  // only, and the clean-up at the end undoes all of it, on a route change and
  // on StrictMode's extra run in development.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    setState('loading');
    const fail = (error: unknown) => setState(error instanceof Error ? error : new Error(String(error)));

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch (error) {
      return fail(error); // no WebGL: say so, and leave the rest of the page as it is
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    element.append(renderer.domElement);

    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(2, 4, 3);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8d8d8d, 2), sun);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
    camera.position.set(0, 1.2, 3.6);
    camera.lookAt(0, 0.9, 0);

    const abort = new AbortController();
    let avatar: Avatar | undefined;
    let animator: AvatarAnimator | undefined;

    async function load() {
      const loaded = await loadAvatar({ id, baseUrl }, { signal: abort.signal });
      if (abort.signal.aborted) return loaded.dispose();
      avatar = loaded;
      scene.add(avatar.scene);
      animator = new AvatarAnimator(avatar);
      setState('ready');
      const clips = await loadClipSet(clipSetUrl(clipSkeletonFor(avatar) ?? 'female', clipsUrl), { signal: abort.signal });
      const idle = clips.clipFor('idle', avatar);
      if (idle && !abort.signal.aborted) animator.play(idle);
    }
    load().catch((error: unknown) => {
      if (!abort.signal.aborted) fail(error); // else the clean-up cancelled it
    });

    // The canvas follows the size of its container.
    const observer = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = element;
      if (!clientWidth || !clientHeight) return;
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(clientWidth, clientHeight);
      renderer.render(scene, camera); // resizing clears the canvas
    });
    observer.observe(element);

    const timer = new THREE.Timer();
    timer.connect(document); // no jump in time after the tab was hidden
    renderer.setAnimationLoop((time) => {
      timer.update(time);
      animator?.update(timer.getDelta());
      renderer.render(scene, camera);
    });

    return () => {
      abort.abort();
      renderer.setAnimationLoop(null);
      observer.disconnect();
      timer.dispose();
      animator?.dispose();
      avatar?.dispose();
      renderer.dispose();
      renderer.forceContextLoss(); // browsers keep only about 16 WebGL contexts alive
      renderer.domElement.remove();
    };
  }, [id, baseUrl, clipsUrl]);

  return (
    <div ref={container} className="viewer">
      <p role="status">
        {state === 'loading' && 'Loading…'}
        {state instanceof Error && state.message}
      </p>
      {state instanceof Error && fallback}
    </div>
  );
}
```

It takes its size from the page's CSS. `isolation` keeps the canvas, which lies behind the message, in front of the page's own background:

```css
.viewer { position: relative; height: 70vh; isolation: isolate; }
.viewer canvas { position: absolute; inset: 0; z-index: -1; }
```

## 4. Use it in a page

A page is a server component by default, and can stay one:

```tsx
import { AvatarViewer } from '../components/AvatarViewer';

export default function Page() {
  return <AvatarViewer id="Female_Adult_01" baseUrl="/avatars/" clipsUrl="/avatars/animations/" />;
}
```

## Why the clean-up looks like this

- **It runs often.** Next.js removes the component on every change of route, and in development React's StrictMode runs each effect, its clean-up and the effect again. What the clean-up leaves out piles up.
- **The renderer and its canvas are made in the effect,** not in the JSX, so the second run does not get the canvas of a renderer that was disposed of.
- **`abort.abort()`** stops downloads that are still running, and the library frees what they had loaded.
- **`avatar.dispose()`** frees the avatar's geometries, materials and textures. The clip set stays: `loadClipSet` keeps it for the next visit (see [`clearClipSetCache`](https://github.com/ch-bas/rocketbox-threejs/blob/main/docs/api.md#clearclipsetcacheurl-options)).
- **`forceContextLoss()`** gives the WebGL context back at once. Without it the browser keeps contexts until it collects garbage, and warns "Too many active WebGL contexts" after about 16 visits.

With React Three Fiber, `<Canvas>` does the renderer's part; the [[FAQ]] has a component for it. It needs `'use client'` too.
