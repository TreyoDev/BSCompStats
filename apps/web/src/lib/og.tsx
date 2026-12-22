import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CSSProperties, ReactNode } from 'react';
import { prisma } from '@bscs/db';
import { SHIELD } from '@/components/team-logo';
import { onColor } from '@/components/ui';

/**
 * Shared look for link-preview images (Discord, Slack, iMessage...).
 *
 * Rendered by next/og, which lays out with Satori rather than a browser: every
 * element with more than one child must be `display: flex`, and only a subset
 * of CSS exists. Hence inline styles and no Tailwind.
 */

export const OG_SIZE = { width: 1200, height: 630 };

export const OG_COLORS = {
  surface: '#161616',
  panel: '#202020',
  raised: '#2b2b2b',
  edge: '#383838',
  ink: '#f4f4f4',
  muted: '#bdbdbd',
  accent: '#6ea8ff',
  win: '#5fd787',
};

/** The heading face, as on the site. */
export const HEAD: CSSProperties = { fontFamily: 'Dela Gothic One', fontWeight: 400 };

/**
 * Size and the site's own two faces, for every card. The files are the Latin part of each font
 * (Dela Gothic One and M PLUS 1, both OFL), as TTF because Satori reads neither WOFF2 nor variable fonts;
 * a character they lack is fetched by next/og.
 */
let fonts: Promise<{ name: string; data: Buffer; weight: 400 | 500 | 700; style: 'normal' }[]> | undefined;
export async function ogOptions() {
  const file = (name: string) => readFile(join(process.cwd(), 'public/fonts', name));
  fonts ??= Promise.all([file('dela-gothic-one.ttf'), file('m-plus-1-500.ttf'), file('m-plus-1-700.ttf')]).then(([head, body, bold]) => [
    { name: 'Dela Gothic One', data: head!, weight: 400 as const, style: 'normal' as const },
    { name: 'M PLUS 1', data: body!, weight: 500 as const, style: 'normal' as const },
    { name: 'M PLUS 1', data: bold!, weight: 700 as const, style: 'normal' as const },
  ]);
  return { ...OG_SIZE, fonts: await fonts };
}

/** A team's logo ready to draw: an uploaded picture from our own database, the MSU shield, or nothing if none is set. */
export async function ogLogo(logo: string | null): Promise<string | null> {
  if (!logo || logo === 'msu') return logo;
  const id = /^\/api\/img\/([a-z0-9]{10,40})$/.exec(logo)?.[1];
  if (!id) return loadImage(logo);
  const upload = await prisma.upload.findUnique({ where: { id }, select: { mime: true, bytes: true } });
  if (!upload || !['image/png', 'image/jpeg', 'image/svg+xml'].includes(upload.mime)) return null;
  return `data:${upload.mime};base64,${Buffer.from(upload.bytes).toString('base64')}`;
}

/** Draws what `ogLogo` returned. */
export function OgLogo({ logo, size, color }: { logo: string | null; size: number; color: string }) {
  if (!logo) return null;
  if (logo !== 'msu') return <img src={logo} width={size} height={size} style={{ objectFit: 'contain', marginRight: 14 }} />;
  return (
    <svg width={size} height={size} viewBox="-1 -1 466 541" style={{ marginRight: 14 }}>
      <path d={SHIELD} fill={color} fillRule="evenodd" />
    </svg>
  );
}

/** A note, as teams are drawn on the site: solid in the team's colour, its arrow pointing at the other side. */
export function OgNote({ color, arrow, children, style }: { color: string; arrow: 'down' | 'up'; children: ReactNode; style?: CSSProperties }) {
  const on = onColor(color);
  const tip = (
    <svg width={76} height={30} viewBox="0 0 76 30">
      <path d={arrow === 'down' ? 'M8 6 H68 L38 24 Z' : 'M8 24 H68 L38 6 Z'} fill={on} stroke={on} strokeWidth="6" strokeLinejoin="round" />
    </svg>
  );
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        flex: 1,
        padding: '18px 24px',
        borderRadius: 28,
        border: '2px solid rgba(255,255,255,0.18)',
        backgroundColor: color,
        color: on,
        ...style,
      }}
    >
      {/* A gap the size of the arrow opposite it, so both sides' text sits level. */}
      {arrow === 'down' ? tip : <div style={{ display: 'flex', height: 30 }} />}
      {children}
      {arrow === 'up' ? tip : <div style={{ display: 'flex', height: 30 }} />}
    </div>
  );
}

/** Pictures already fetched: map covers never change, and their server can take seconds. */
const loaded = new Map<string, string>();

/**
 * Fetch a remote image as a data URI, or null.
 *
 * Satori fetches <img> sources itself and fails the whole image if one is slow,
 * missing, or a format it cannot decode (WebP, GIF - which avatars often are).
 * A preview without a cover is better than no preview, so images are fetched
 * here, briefly, and simply left out when they do not work.
 */
export async function loadImage(url: string | null | undefined): Promise<string | null> {
  if (!url || !/^https:\/\//i.test(url)) return null;
  // Waits three seconds at most; a slower one carries on loading and is there for the next picture.
  const late = new Promise<null>((resolve) => setTimeout(resolve, 3000, null));
  return loaded.get(url) ?? Promise.race([fetchImage(url), late]);
}

async function fetchImage(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return null;
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (type !== 'image/png' && type !== 'image/jpeg') return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > 1_500_000) return null;
    const image = `data:${type};base64,${bytes.toString('base64')}`;
    if (loaded.size >= 200) loaded.delete(loaded.keys().next().value!);
    loaded.set(url, image);
    return image;
  } catch {
    return null;
  }
}

/** The card every preview shares: the logo and the event's name, then the page's own content. */
export async function OgFrame({ eyebrow, status, children }: { eyebrow?: string; status?: string; children: ReactNode }) {
  const logo = await readFile(join(process.cwd(), 'public/logo.svg'));
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        padding: '36px 48px 40px',
        backgroundColor: OG_COLORS.surface,
        color: OG_COLORS.ink,
        fontFamily: 'M PLUS 1',
        fontWeight: 500,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', fontSize: 28 }}>
        <img src={`data:image/svg+xml;base64,${logo.toString('base64')}`} width={48} height={48} />
        <div style={{ display: 'flex', marginLeft: 16, ...HEAD }}>One Fifteen</div>
        <div style={{ display: 'flex', flex: 1, marginLeft: 22, color: OG_COLORS.muted }}>{eyebrow ?? ''}</div>
        {status ? <div style={{ display: 'flex', fontWeight: 700 }}>{status}</div> : null}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, paddingTop: 26 }}>{children}</div>
    </div>
  );
}

/** A labelled number, for the row of facts along the bottom of a card. */
export function OgStat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', marginRight: 48 }}>
      <div style={{ display: 'flex', fontSize: 44, ...HEAD }}>{value}</div>
      <div style={{ display: 'flex', fontSize: 22, color: OG_COLORS.muted }}>{label}</div>
    </div>
  );
}
