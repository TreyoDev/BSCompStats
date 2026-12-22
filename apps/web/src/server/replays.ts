import { createHmac, timingSafeEqual } from 'node:crypto';
import { replayExt } from '@bscs/core/match';
import { env } from '@/lib/env';
import { replayHref, viewerBase, type Sabers } from '@/lib/replay-viewer';

/** Replays the site keeps itself (ReplayFile): their addresses. The files are written by the worker (its replays/store.ts). */

export interface KeptReplayLinks {
  id: string;
  /** TA's own recording, BeatLeader's of the same play, or our own mod's. */
  source: 'TA' | 'BL' | 'MOD';
  /** Plays it in a viewer; null where the site's viewer cannot open this kind of file. */
  watch: string | null;
  download: string;
}

/** Links to a private tournament's replays work this long. */
const KEY_SECONDS = 12 * 3600;

const sign = (id: string, until: number) => createHmac('sha256', env.AUTH_SECRET).update(`replay:${id}:${until}`).digest('base64url');

/** Lets a link open one replay for a while: the viewer is another site, so it cannot show who is asking. */
export function replayKey(id: string, now = Date.now()): string {
  const until = Math.floor(now / 1000) + KEY_SECONDS;
  return `${until}.${sign(id, until)}`;
}

export function replayKeyOpens(key: string | null, id: string, now = Date.now()): boolean {
  const [until, mac] = (key ?? '').split('.');
  if (!until || !mac || !/^\d+$/.test(until) || Number(until) * 1000 < now) return false;
  const wanted = Buffer.from(sign(id, Number(until)));
  const given = Buffer.from(mac);
  return wanted.length === given.length && timingSafeEqual(wanted, given);
}

/**
 * Where a kept replay is watched and downloaded. For someone who may see the
 * match: in a private tournament the address itself carries that.
 */
export function keptReplayLinks(file: { id: string; source: string }, options: { isPublic: boolean; sabers?: Sabers | null }): KeptReplayLinks {
  const source = file.source === 'BL' || file.source === 'MOD' ? file.source : 'TA';
  const download = `${env.APP_URL.replace(/\/+$/, '')}/api/replays/${file.id}${options.isPublic ? '' : `?k=${replayKey(file.id)}`}`;
  // TA's recordings (.tarf) open only in a ChroViewer that knows them; the site is told when its viewer does.
  const plays = replayExt(source) === 'bsor' || (viewerBase() !== null && process.env.REPLAY_VIEWER_TARF === 'true');
  return {
    id: file.id,
    source,
    watch: plays ? replayHref({ file: download, tarf: source === 'TA' }, { sabers: options.sabers }) : null,
    download,
  };
}
