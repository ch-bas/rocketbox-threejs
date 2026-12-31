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
