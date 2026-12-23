import { Response_ResponseType, type Push_ReplaySubmitted, type ReplayRecording, type TAClient } from 'moons-ta-client';
import { prisma } from '@bscs/db';
import { log } from '../log.js';
import { readReplay } from './formats.js';
import { keepReplay, MAX_REPLAY_BYTES, mayKeep } from './store.js';

/**
 * TournamentAssistant's recordings, kept on the site.
 *
 * With recording on in the TA tournament, each game uploads its replay when
 * the song ends. TA tells us as it arrives; where TA has no storage of its own
 * the file comes with that message, once. TA's list is also read after each
 * song and on every connection, for messages missed while the site was away.
 */

/** Tries for one file: at once, then after these. */
const RETRY_MS = [5_000, 15_000, 45_000, 120_000, 300_000];
/** TA's list is read this long after the last upload, and at least this often. */
const SWEEP_SOON_MS = 120_000;
const SWEEP_EVERY_MS = 30 * 60_000;
const PAGE = 50;

export interface TaSource {
  readonly tournamentId: string;
  readonly slug: string;
  ta: TAClient;
  /** The TA tournament we are in, empty while not in one. */
  taTournament: string;
  readonly ready: boolean;
  /** What TA serves its downloads for. */
  readonly token: string | null;
}

/** Files being fetched, by TA's id: the message and the list can both name one. */
const fetching = new Set<string>();

/** Follow one connection to TA for as long as it is the session's own. */
export function followRecordings(session: TaSource): void {
  const ta = session.ta;
  const current = () => session.ta === ta;
  let soon: NodeJS.Timeout | null = null;
  let sweeping = false;
  let sweptAt = 0;

  const sweep = async () => {
    if (sweeping || !current() || !session.ready) return;
    sweeping = true;
    sweptAt = Date.now();
    try {
      await sweepOnce(session, ta);
    } catch (err) {
      log.warn(`ta[${session.slug}]: could not read TA's list of recorded replays`, err);
    } finally {
      sweeping = false;
    }
  };

  ta.on('replaySubmitted', (push) => {
    if (!current() || (push.tournamentId && push.tournamentId !== session.taTournament)) return;
    void take(session, push).catch((err) => log.error(`ta[${session.slug}]: a replay was not kept`, err));
    if (soon) clearTimeout(soon);
    soon = setTimeout(() => void sweep(), SWEEP_SOON_MS);
  });

  const timer = setInterval(() => {
    if (!current()) {
      clearInterval(timer);
      if (soon) clearTimeout(soon);
      return;
    }
    if (Date.now() - sweptAt >= SWEEP_EVERY_MS) void sweep();
  }, 10_000);
  timer.unref();
}

/** Recordings in TA's list that are of our matches and are not here yet. */
export async function sweepOnce(session: TaSource, ta: TAClient): Promise<void> {
  if (!(await mayKeep(session.tournamentId))) return;
  for (let page = 0; page < 40; page++) {
    const response = await ta.getReplays(session.taTournament, page, PAGE);
    const got = response.details.oneofKind === 'getReplays' ? response.details.getReplays : null;
    if (response.type !== Response_ResponseType.Success || !got) throw new Error('TA refused the list (this sign-in may not be allowed to download replays)');
    const [here, ours] = await Promise.all([
      prisma.replayFile.findMany({ where: { taGuid: { in: got.replays.map((r) => r.guid) } }, select: { taGuid: true } }),
      prisma.taRun.findMany({ where: { taMatchId: { in: got.replays.map((r) => r.matchId) } }, select: { taMatchId: true } }),
    ]);
    const known = new Set(here.map((r) => r.taGuid));
    const runs = new Set(ours.map((r) => r.taMatchId));
    // Only our matches': songs played outside one are kept as they arrive, not dug up from TA's history.
    for (const replay of got.replays) if (!known.has(replay.guid) && runs.has(replay.matchId)) await fetchAndKeep(session, replay);
    if (!got.replays.length || (page + 1) * PAGE >= got.totalCount) return;
  }
}

export async function take(session: TaSource, push: Push_ReplaySubmitted): Promise<void> {
  if (!push.replay || !(await mayKeep(session.tournamentId))) return;
  const { replay } = push;
  if (push.data.length) return keep(session, replay, push.data);
  if (!push.stored) {
    log.error(`ta[${session.slug}]: the replay of ${replay.playerName} is lost to the site: TA has no storage and the file (${Math.round(Number(replay.size) / 1048576)} MB) was too large for its message. It is still on the player's own device`);
    return;
  }
  await fetchAndKeep(session, replay);
}

async function fetchAndKeep(session: TaSource, replay: ReplayRecording): Promise<void> {
  if (!replay.guid || !replay.downloadUrl || fetching.has(replay.guid)) return;
  fetching.add(replay.guid);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await keep(session, replay, await download(replay.downloadUrl, session.token));
        return;
      } catch (err) {
        const wait = RETRY_MS[attempt];
        if (wait === undefined) {
          log.error(`ta[${session.slug}]: could not keep the replay of ${replay.playerName}; it is tried again with TA's list`, err);
          return;
        }
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  } finally {
    fetching.delete(replay.guid);
  }
}

async function download(url: string, token: string | null): Promise<Uint8Array> {
  const res = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`TA answered ${res.status} for the file`);
  return readBody(res);
}

/** The body, refusing to take in more than a replay can be. */
export async function readBody(res: Response, limit = MAX_REPLAY_BYTES): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length')) > limit) throw new Error('the file is too large');
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > limit) throw new Error('the file is too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function keep(session: TaSource, replay: ReplayRecording, bytes: Uint8Array): Promise<void> {
  const facts = readReplay(bytes);
  if (facts.ext !== 'tarf') throw new Error('TA sent something other than a .tarf');
  const run = replay.matchId ? await runOf(session.tournamentId, replay.matchId, replay.platformId, facts) : null;
  const id = await keepReplay({
    tournamentId: session.tournamentId,
    source: 'TA',
    bytes,
    // TA knows who sent it; the file only says who it claims to be.
    facts: { ...facts, playerName: replay.playerName || facts.playerName },
    run,
    taMatchId: replay.matchId,
    taGuid: replay.guid,
  });
  if (id) log.info(`ta[${session.slug}]: kept ${replay.playerName}'s replay of ${facts.mapName} (${(bytes.length / 1048576).toFixed(1)} MB, ${run ? `${run.matchName}, run ${run.attempt}` : 'not of a match'})`);
}

/** The match run a recording is of: the TA match says which map, and the player and the song must be that map's. */
export async function runOf(tournamentId: string, taMatchId: string, platformId: string, file: { hash: string; difficulty: string; mode: string }) {
  const taRun = await prisma.taRun.findUnique({
    where: { taMatchId },
    select: {
      attempt: true,
      matchMap: {
        select: {
          id: true,
          match: { select: { id: true, name: true, tournamentId: true } },
          poolMap: { select: { leaderboard: { select: { difficultyName: true, modeName: true, map: { select: { hash: true, name: true } } } } } },
          lineups: { select: { slots: { select: { player: { select: { id: true, name: true, beatLeaderId: true, taPlatformId: true } } } } } },
        },
      },
    },
  });
  if (!taRun || taRun.matchMap.match.tournamentId !== tournamentId) return null;
  const { matchMap } = taRun;
  const lb = matchMap.poolMap.leaderboard;
  if (lb.map.hash.toUpperCase() !== file.hash.toUpperCase() || lb.difficultyName !== file.difficulty || lb.modeName !== file.mode) return null;
  const player = matchMap.lineups.flatMap((l) => l.slots.map((s) => s.player)).find((p) => platformId !== '' && [p.taPlatformId, p.beatLeaderId].includes(platformId));
  if (!player) return null;
  return { matchMapId: matchMap.id, attempt: taRun.attempt, playerId: player.id, playerName: player.name, matchId: matchMap.match.id, matchName: matchMap.match.name, mapName: lb.map.name };
}
