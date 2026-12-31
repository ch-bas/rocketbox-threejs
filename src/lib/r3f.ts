import { useFrame, useLoader } from '@react-three/fiber';
import { useLayoutEffect, useState } from 'react';
import { AvatarAnimator } from './animator.js';
import { type Avatar, avatarFromGltf, cloneScene, defaultAvatarLoader } from './avatar.js';

/**
 * Suspends while Fiber loads the glTF. Each mounted caller gets its own rig.
 * Returns null until the layout effect has acquired that copy.
 */
export function useAvatar(url: string): Avatar | null {
  const gltf = useLoader(defaultAvatarLoader(), url);
  const [copy, setCopy] = useState<{ source: typeof gltf; avatar: Avatar } | null>(null);
  useLayoutEffect(() => {
    // A render can be abandoned. Retain the shared GPU resources only after
    // commit, and leave the cached scene and its decoded images reusable.
    const avatar = avatarFromGltf({ scene: cloneScene(gltf.scene), animations: gltf.animations });
    setCopy({ source: gltf, avatar });
    return () => avatar.dispose({ keepImages: true });
  }, [gltf]);
  return copy?.source === gltf && !copy.avatar.disposed ? copy.avatar : null;
}

/** One animator per mounted avatar, advanced by Fiber and released with it. */
export function useAvatarAnimator(avatar: Avatar | null): AvatarAnimator | null {
  const [binding, setBinding] = useState<{ avatar: Avatar; animator: AvatarAnimator } | null>(null);
  useLayoutEffect(() => {
    if (!avatar || avatar.disposed) return;
    const animator = new AvatarAnimator(avatar);
    setBinding({ avatar, animator });
    return () => animator.dispose();
  }, [avatar]);
  const current = binding?.avatar === avatar ? binding.animator : null;
  useFrame((_, delta) => current?.update(delta));
  return current;
}
