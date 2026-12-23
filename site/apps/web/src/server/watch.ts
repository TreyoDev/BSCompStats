import { open } from 'node:fs/promises';
import { readReplayRun, type ReplayRun } from '@bscs/core/beatleader';
import { replayPath } from '@bscs/core/match';
import { replayHref, saberSettings, type Sabers } from '@/lib/replay-viewer';
import type { MatchScore, MatchView } from './matches';

const MOST_BYTES = 40 * 1024 * 1024;

/** BeatLeader's file of the run, where the site has none of its own. */
const linkedFile = (score: MatchScore) => {
  if (score.replay || !score.replayUrl) return null;
  const file = new URL(score.replayUrl).searchParams.get('link') ?? '';
  return /^https:\/\/([a-z0-9-]+\.)*beatleader\.(com|xyz|net)\//.test(file) ? file : null;
};

/** Whether there is anything to watch of a map. */
export const watchable = (planned: MatchView['plannedMaps'][number]) => Object.values(planned.goes).some((goes) => goes.some((g) => g.runs.some((r) => r.replayUrl)));

async function bytesOf(score: MatchScore): Promise<Uint8Array | null> {
  if (score.replay) {
    const dir = process.env.REPLAY_DIR?.trim();
    // TournamentAssistant's own recordings play, but their notes are not read here
    if (!dir || score.replay.source === 'TA') return null;
    const file = await open(replayPath(dir, score.replay.id, score.replay.source), 'r');
    try {
      return await file.readFile();
    } finally {
      await file.close();
    }
  }
  const url = linkedFile(score);
  if (!url) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: 'no-store' });
  if (!res.ok || Number(res.headers.get('content-length') ?? 0) > MOST_BYTES) return null;
  return new Uint8Array(await res.arrayBuffer());
}

/** Read once, however many people watch: a replay never changes. The newest few hundred stay. */
const read = new Map<string, Promise<ReplayRun | null>>();
export function runOf(score: MatchScore): Promise<ReplayRun | null> {
  const key = score.replay?.id ?? linkedFile(score);
  if (!key) return Promise.resolve(null);
  let run = read.get(key);
  if (!run) {
    run = bytesOf(score).then((b) => b && readReplayRun(b));
    read.set(key, run);
    // one that could not be fetched is tried again by whoever comes next
    run.then((r) => r ?? read.delete(key), () => read.delete(key));
    if (read.size > 300) read.delete(read.keys().next().value!);
  }
  return run.catch((err) => {
    console.warn(`[watch] could not read the replay ${key}`, err);
    return null;
  });
}

/** What a viewer needs to play a run: a page that opens with it, and what to tell a viewer already open. */
export interface ViewerFrame {
  /** Waits to be told when. */
  page: string;
  /** Null: this one cannot be handed over, the page has to be opened. */
  load: { replayUrl: string; mapHash: string } | null;
  settings: Record<string, unknown>;
}

/**
 * Each viewer gets an address of its own where the site has several (REPLAY_VIEWER_FRAMES, with {n} in it): a browser
 * then runs them side by side instead of one after the other.
 */
export function viewerFrame(score: MatchScore, sabers: Sabers | null, n: number, mapHash: string): ViewerFrame | null {
  const kept = score.replay?.download ?? linkedFile(score);
  const tarf = score.replay?.source === 'TA';
  // (told to play another replay, the viewer takes only an address that ends like one)
  const file = kept && !tarf && !/\.bsor$/i.test(kept) ? `${kept}${kept.includes('?') ? '&' : '?'}as=.bsor` : kept;
  const pattern = process.env.REPLAY_VIEWER_FRAMES?.trim();
  const base = pattern && /^https?:\/\//.test(pattern) ? pattern.replace('{n}', String((n % 5) + 1)).replace(/\/+$/, '') : undefined;
  const href = replayHref({ file, tarf }, { sabers, ...(base ? { base } : {}) });
  // BeatLeader's own viewer cannot be framed, nor told what to do
  if (!file || !href || href.startsWith('https://replay.beatleader.com/')) return null;
  const settings = {
    ...(saberSettings(sabers) ?? { customColors: false, preferReplayColors: true }),
    masterVolume: 0, graphicsQuality: 'low', fog: false, showSaberTrails: false, preferReplayEnvironment: false,
  };
  const url = new URL(href);
  url.searchParams.set('hideUI', 'true');
  url.searchParams.set('settings', JSON.stringify(settings));
  url.searchParams.set('mapHash', mapHash);
  return { page: url.toString(), load: !tarf && file.startsWith('https://') ? { replayUrl: file, mapHash } : null, settings };
}
