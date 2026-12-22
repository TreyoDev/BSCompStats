import type { Metadata, Viewport } from 'next';
import { Dela_Gothic_One, M_PLUS_1 } from 'next/font/google';
import { env } from '@/lib/env';
import './globals.css';
import { SiteHeader } from '@/components/site-header';
import { SiteFooter } from '@/components/site-footer';
import { ViewAsBanner } from '@/components/view-as-banner';

// Served from this site, not from Google: next/font copies them in at build time.
const display = Dela_Gothic_One({ weight: '400', subsets: ['latin'], variable: '--font-display' });
const text = M_PLUS_1({ subsets: ['latin'], variable: '--font-body' });

const DESCRIPTION =
  'Beat Saber tournaments: map pools with live scores, team rosters, pick and ban, and matches scored straight from BeatLeader.';

export const metadata: Metadata = {
  // Makes the og:image URLs each page generates absolute, which crawlers need.
  metadataBase: new URL(env.APP_URL),
  title: { default: 'One Fifteen', template: '%s · One Fifteen' },
  description: DESCRIPTION,
  openGraph: { siteName: 'One Fifteen', type: 'website', title: 'One Fifteen', description: DESCRIPTION },
  // The large card, so the generated image is shown full width rather than as a thumbnail.
  twitter: { card: 'summary_large_image' },
  // One logo, in public/: rounded for the browser tab, the PNG where an SVG is
  // not accepted (iOS home screen).
  icons: {
    icon: [{ url: '/favicon.svg', type: 'image/svg+xml' }],
    apple: [{ url: '/logo-512.png', sizes: '512x512', type: 'image/png' }],
  },
};

/** The colour of the bar down the side of a Discord embed. */
export const viewport: Viewport = {
  themeColor: '#d91a2a',
  width: 'device-width',
  initialScale: 1,
  // Lets the page run under the notch; the header and main pad themselves back in.
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${text.variable}`}>
      <body className="flex min-h-screen flex-col">
        <SiteHeader />
        <ViewAsBanner />
        <main className="mx-auto w-full flex-1 max-w-7xl px-3 has-[>[data-wide]]:max-w-[100rem] pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4 sm:px-4 sm:pt-6">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
