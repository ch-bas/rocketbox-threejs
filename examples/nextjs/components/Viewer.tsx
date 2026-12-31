'use client';

import { useSearchParams } from 'next/navigation';
import { AvatarViewer } from './AvatarViewer';

/** `folder` with animations/ added, before the query string if there is one. */
function animationsFolder(folder: string) {
  const suffix = folder.search(/[?#]/);
  const path = suffix < 0 ? folder : folder.slice(0, suffix);
  return `${path.replace(/\/$/, '')}/animations/${folder.slice(path.length)}`;
}

/**
 * AvatarViewer for this example's page. The avatar files come from, in order:
 * ?base=<url>, NEXT_PUBLIC_AVATAR_BASE, /avatars/ (public/avatars/). The clip
 * sets are in animations/ beside them.
 */
export function Viewer({ id }: { id: string }) {
  const baseUrl = useSearchParams().get('base') || process.env.NEXT_PUBLIC_AVATAR_BASE || '/avatars/';
  return (
    <AvatarViewer
      id={id}
      baseUrl={baseUrl}
      clipsUrl={animationsFolder(baseUrl)}
      fallback={
        <p>
          If the avatar files are missing, run <code>node ../fetch-avatars.mjs nextjs</code>, or add{' '}
          <code>?base=https://ch-bas.github.io/rocketbox-threejs/</code> to the page URL.
        </p>
      }
    />
  );
}
