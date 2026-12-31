import { useLoader } from '@react-three/fiber';
import { act, create } from '@react-three/test-renderer';
import { createElement, StrictMode, Suspense, useLayoutEffect } from 'react';
import { type Mesh, type MeshStandardMaterial, Texture } from 'three';
import { type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, expect, it, vi } from 'vitest';
import { type Avatar, type AvatarAnimator, defaultAvatarLoader } from '../lib/index.js';
import { useAvatar, useAvatarAnimator } from '../lib/r3f.js';
import { buildFixtureGlb } from './fixture.js';

const loader = defaultAvatarLoader();

afterEach(() => {
  for (const url of ['a', 'b', 'c']) useLoader.clear(loader, url);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shares the suspended load, gives each mount its own rig and releases only the last copy', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const loaded = await loader.parseAsync(buildFixtureGlb(), '');
  const close = vi.fn();
  const bitmap = { width: 1, height: 1, close };
  loaded.scene.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.isMesh) (mesh.material as MeshStandardMaterial).map = new Texture(bitmap as unknown as ImageBitmap);
  });
  const pending = new Map<string, (gltf: GLTF) => void>();
  const load = vi.spyOn(loader, 'load').mockImplementation((url, done) => {
    pending.set(url, done);
  });
  const people = new Map<number, { avatar: Avatar; animator: AvatarAnimator }>();
  function Person({ id, url }: { id: number; url: string }) {
    const avatar = useAvatar(url);
    const animator = useAvatarAnimator(avatar);
    useLayoutEffect(() => {
      if (!avatar || !animator) return;
      people.set(id, { avatar, animator });
      return () => {
        people.delete(id);
      };
    }, [avatar, animator, id]);
    return null;
  }
  const view = (...urls: string[]) =>
    createElement(
      StrictMode,
      null,
      ...urls.map((url, id) =>
        createElement(Suspense, { fallback: null, key: id }, createElement(Person, { id, url })),
      ),
    );
  const renderer = await create(view('a', 'a'));
  expect(people.size).toBe(0);
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => pending.get('a')!(loaded));
  const first = people.get(0)!;
  const second = people.get(1)!;
  expect(first.avatar.disposed).toBe(false);
  expect(first.avatar.scene).not.toBe(loaded.scene);
  expect(first.avatar.skeleton).not.toBe(second.avatar.skeleton);
  const geometry = first.avatar.skinnedMeshes[0]!.geometry;
  expect(second.avatar.skinnedMeshes[0]!.geometry).toBe(geometry);
  const dispose = vi.spyOn(geometry, 'dispose');
  const stop = vi.spyOn(second.animator, 'dispose');
  const update = vi.spyOn(first.animator, 'update');
  await renderer.advanceFrames(1, 0.125);
  expect(update).toHaveBeenCalledWith(0.125);
  await renderer.update(view('a'));
  expect(second.avatar.disposed).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
  expect(dispose).not.toHaveBeenCalled();
  await renderer.update(view('b'));
  await renderer.update(view('c'));
  const current = await loader.parseAsync(buildFixtureGlb(), '');
  await act(async () => pending.get('c')!(current));
  const latest = people.get(0)!;
  expect(first.avatar.disposed).toBe(true);
  expect(dispose).toHaveBeenCalledOnce();
  expect(latest.avatar.skinnedMeshes[0]!.geometry).not.toBe(geometry);
  await act(async () => pending.get('b')!(loaded));
  expect(people.get(0)).toBe(latest);
  await renderer.update(view('a'));
  expect(people.get(0)!.avatar.disposed).toBe(false);
  expect(load).toHaveBeenCalledTimes(3);
  const remaining = people.get(0)!.avatar;
  await renderer.unmount();
  expect(people.size).toBe(0);
  expect(remaining.disposed).toBe(true);
  expect(close).not.toHaveBeenCalled();
  expect(latest.avatar.disposed).toBe(true);
});
