import type { Object3D } from 'three';

/** A scene or a handle to one, including handles from another package copy. */
export type AvatarTarget = Object3D | { readonly scene: Object3D };

export function isObject3D(target: unknown): target is Object3D {
  return (target as Object3D | null | undefined)?.isObject3D === true;
}

/** Human-readable description of a wrong argument value for TypeError messages. */
export function describeValue(value: unknown): string {
  return typeof value === 'string' ? `the string "${value}"` : value === null ? 'null' : typeof value;
}

/** The scene of a target. `where` names the caller in the error for anything else. */
export function avatarScene(target: AvatarTarget, where = ''): Object3D {
  const scene = isObject3D(target) ? target : (target as { scene?: unknown } | null | undefined)?.scene;
  if (isObject3D(scene)) return scene;
  throw new TypeError(
    `rocketbox-threejs: ${where && where + ' '}expected an Avatar or an Object3D, got ${describeValue(target)}`,
  );
}
