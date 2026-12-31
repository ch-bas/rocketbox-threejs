import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Rocketbox avatars: Next.js',
  description: 'A Rocketbox avatar in a Next.js client component, cleaned up on every route change.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <main>
          <h1>Rocketbox avatars: Next.js</h1>
          <nav>
            <Link href="/">Avatar</Link>
            <Link href="/about">Another route</Link>
          </nav>
          {children}
          <p className="back">
            <a href="https://ch-bas.github.io/rocketbox-threejs/">rocketbox-threejs demo</a> ·{' '}
            <a href="https://github.com/ch-bas/rocketbox-threejs/tree/main/examples/nextjs">Source</a>
          </p>
        </main>
      </body>
    </html>
  );
}
