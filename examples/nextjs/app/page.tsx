import { avatarUrl } from 'rocketbox-threejs';
import { Suspense } from 'react';
import { Viewer } from '../components/Viewer';

const AVATAR = 'Female_Adult_01';

// A server component: it imports the package too, and its HTML is made at
// build time. Only the viewer runs in the browser. The Suspense is for its
// useSearchParams, which has no value before the page is in a browser.
export default function Page() {
  return (
    <>
      <p>
        A client component shows <code>{avatarUrl({ id: AVATAR })}</code>, playing <code>idle</code>.
      </p>
      <Suspense>
        <Viewer id={AVATAR} />
      </Suspense>
    </>
  );
}
