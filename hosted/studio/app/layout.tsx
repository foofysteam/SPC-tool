import type { ReactNode } from 'react';
import './studio.css';

export const metadata = {
  title: 'SpaceCrafter Studio · Halo lightbox',
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="sc-app">{children}</body>
    </html>
  );
}
