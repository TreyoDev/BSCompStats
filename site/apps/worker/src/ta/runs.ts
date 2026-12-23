import { TA_KEYS, parseFormat, readTaStatus, taCountedScore, taDroppedStraightOut, taHalvedByNoFail, taLoadFailureMessage, type TaLive, type TaOptions, type TaPhase, type TaPlayerState, type TaStatusInput } from '@bscs/core/match';
import { Prisma, prisma } from '@bscs/db';
import {
  GameplayModifiers_GameOptions,
  PlayerSpecificSettings_ArcVisibilityType,
  PlayerSpecificSettings_NoteJumpDurationTypeSettings,
  PlayerSpecificSettings_PlayerOptions,
  Push_SongFinished_CompletionType,
  Response_ResponseType,
  User_ClientTypes,
  User_DownloadStates,
  User_PlayStates,
  type GameplayParameters,
  type Push_SongFinished,
  type RealtimeScore,
  type User,
} from 'moons-ta-client';
import { getPublisher } from '../bus.js';
import { markPlayed, replayWarning, replaying } from './repeat-map.js';
import { taLiveAccuracy, taLiveReachedEnd, taPatchedBuild } from '@bscs/core/match';
import { dropLeftoverMatches } from './leftover.js';
import { inRoom, leavingMatch, MATCH_GONE_SETTLE_MS, noteMatchGone, settleIn } from './room-entry.js';
import { log } from '../log.js';
import { ctl } from './patched.js';
import { noteTaRun } from '../replays/ta-run.js';
import type { TaSession } from './session.js';

/** Redis channel the web app listens on for "this match changed" (see apps/web/src/lib/redis.ts). */
const MATCH_CHANGE = 'bscs:match';
/** How long players get to download and load a map. */
const LOAD_TIMEOUT_MS = 120_000;
/** After the song should have ended, how long to wait for a player who has not reported. */
const FINISH_GRACE_MS = 20_000;
/** Live numbers go out this often while a song runs. */
const LIVE_MS = 250;
const SCAN_MS = 2_000;
/**
 * How long a song waits for a patched game that dropped off TA before the map is settled without it. The patched
 * build reconnects by itself (seen 2026-12-20: back about 1 s after its connection was cut) and then sends its result.
 */
const REJOIN_WAIT_MS = 20_000;
/** How long after a map was settled a result that had not come is still taken (a game that was stuck, or offline). */
const LATE_RESULT_MS = 180_000;
/**
 * A player whose live feed has had every note of the map has their final score, whether or not a result comes: a game
 * paused in the silence after the last note sends none (production 2026-12-21: two players of four, the map held open
 * for them). Their song's end is given this much longer for the real result, and the feed must have been still that long.
 */
const NOTES_DONE_GRACE_MS = 6_000;
/** A player who started late, or paused, is at most this much longer waited for than the song's own time. */
const LATE_PLAYER_MS = 60_000;
/** A game still in the last song when a map is loaded is asked to leave it this often. */
const LEAVE_SONG_AGAIN_MS = 5_000;
/** After this long in a song of their own the map is sent anyway: the game takes it, or says itself why it does not. */
const OWN_SONG_WAIT_MS = 45_000;
/** A game told to start a song may say it is in it only this much later (it loads first). */
const SONG_LOADS_MS = 60_000;
/** How many finished TA matches are remembered (see `playedOut`). */
const PLAYED_OUT_KEPT = 200;
/** How long a patched game is given to say it is ready for the song after it has the map, and how often it is asked. */
const READY_WAIT_MS = 12_000;
const READY_ASK_MS = 1_500;
/**
 * Starting together. "Play" reaches every game at once, but each then loads the level at its own speed (2026-12-20:
 * one game was 7 s behind another for the whole song, on stream side by side). So the song is started with TA's own
 * stream-sync pause: every game loads, pauses on its first frame ("Please wait") and stays there until it is told
 * to go on, and all are told at once, this long after the last of them said it is in the song. A game that was not
 * paused yet when that came (still loading) pauses after it and would sit there: the word is given again until its
 * song moves, which lets it go late instead of never. TA_SYNC_START=0 switches all of this off.
 */
const SYNC_START = process.env.TA_SYNC_START !== '0';
/**
 * The longest everyone waits for a game that is slow to get into the song. After this and SYNC_SETTLE_MS the others start
 * without it: a game that takes up to 25 s to load still starts with everyone.
 */
const SYNC_SLOWEST_GAME_MS = 15_000;
const SYNC_SETTLE_MS = Number(process.env.TA_SYNC_SETTLE_MS) || 10_000;

export const DIFFICULTY: Record<string, number> = { Easy: 0, Normal: 1, Hard: 2, Expert: 3, ExpertPlus: 4 };

interface Slot {
  teamId: string;
  slot: number;
  playerId: string;
  name: string;
  /** Ids TA may know this player by, most trusted first: the TA id an organiser set, then their BeatLeader id. */
  ids: string[];
  /** Their TA connection, once found. Live numbers and results are kept under it for the whole run. */
  guid: string | null;
  platformId: string;
  /**
   * The connection their game is on now, when that is no longer `guid`: a game that lost TA mid-song and came
   * back is a new connection to TA, with a new id.
   */
  conn: string | null;
  /** Their game runs the patched TA build (see patched.ts): it reconnects by itself and answers the worker. */
  patched: boolean;
  /** Since when their game has been off TA during the song; null while it is there. */
  awaySince: number | null;
}

/** How TA is told to start a song: the map, and the song settings from the TA page. */
export function gameplayParams(options: TaOptions, map: { name: string; hash: string; characteristic: string; difficulty: number }): GameplayParameters {
  return {
    beatmap: {
      name: map.name,
      levelId: `custom_level_${map.hash.toUpperCase()}`,
      characteristic: { serializedName: map.characteristic, difficulties: [] },
      difficulty: map.difficulty,
    },
    // Nothing of the player's own is replaced: not their settings, and not their colours.
    //  - TA's protocol has no colours in it at all. The game plugin starts the song with the player's own colour
    //    scheme when they have "override default colours" on in their in-game settings, the map's otherwise
    //    (TournamentAssistant/PluginClient.cs, the play_song handler). Team colours are for the stream's replay
    //    viewers only; they never go to a player's game.
    //  - `options: NoPlayerOptions` is what keeps the rest of their settings (height, left-handed, HUD, trails,
    //    jump distance): the plugin swaps in the numbers below only when some option here is set. Leave it so.
    playerSettings: {
      playerHeight: 0,
      sfxVolume: 0,
      saberTrailIntensity: 0,
      noteJumpStartBeatOffset: 0,
      noteJumpFixedDuration: 0,
      options: PlayerSpecificSettings_PlayerOptions.NoPlayerOptions,
      noteJumpDurationTypeSettings: PlayerSpecificSettings_NoteJumpDurationTypeSettings.Dynamic,
      arcVisibilityType: PlayerSpecificSettings_ArcVisibilityType.None,
    },
    gameplayModifiers: {
      options: options.modifiers.reduce((bits, name) => bits | (GameplayModifiers_GameOptions[name] ?? 0), GameplayModifiers_GameOptions.None as number),
    },
    attempts: 0,
    showScoreboard: options.showScoreboard,
    disablePause: options.disablePause,
    disableFail: options.disableFail,
    disableScoresaberSubmission: options.disableScoresaberSubmission,
    disableCustomNotesOnStream: options.disableCustomNotesOnStream,
    useSync: false,
    // TA 1.5.0: a countdown in game before the song. None: the site's own two presses are the countdown.
    countdownMs: 0,
    target: 0,
  };
}

/** Whether a song started at `startedAt` (ms) cannot have got to `endTime` (song seconds) yet: a result saying so is an older song's. */
export function notReachedYet(endTime: number, startedAt: number, now = Date.now()): boolean {
  return endTime > (now - startedAt) / 1000 + 5;
}

/** What staff are told about players whose game dropped straight out of the song; null when there are none. */
export function droppedOutMessage(names: readonly string[]): string | null {
  if (!names.length) return null;
  const one = names.length === 1;
  return `${names.join(', ')}: ${one ? 'their game' : 'their games'} dropped straight out of the song as it started. TournamentAssistant does this when a game is started on a map it already played since TournamentAssistant was opened. Have ${one ? 'them' : 'each of them'} close and reopen TournamentAssistant in game, then restart the map. No score was entered for them.`;
}

/** One map being started for its lineups: from the request to the scores. */
interface Run {
  /** Names the request: a restart is a new request, and a new run. */
  key: string;
  matchId: string;
  matchMapId: string;
  matchName: string;
  mapName: string;
  requestedAt: Date;
  slots: Slot[];
  phase: TaPhase;
  message: string | null;
  params: GameplayParameters;
  /** Which run of the map this is: 1, or more once replays have been called. */
  attempt: number;
  maxScore: number;
  duration: number;
  taMatch: string | null;
  /** A step is in flight (loading takes as long as the slowest download). */
  busy: boolean;
  /** Player ids whose game already played this map on its TA connection, as last told to staff (ready only). */
  replaying: string[];
  loaded: Set<string>;
  loadFailed: Set<string>;
  scores: Map<string, RealtimeScore>;
  /** When each of those came (ms). */
  scoredAt: Map<string, number>;
  /** Players the No Fail modifier caught this run: they died and the game halved their score from there on. */
  died: Set<string>;
  /** Players whose game left the song the moment it started (see `taDroppedStraightOut`): the repeat-map problem. */
  droppedOut: Set<string>;
  /** Players whose game never sent its result: theirs was taken from the last live numbers (see `taLiveReachedEnd`). */
  fromLive: Set<string>;
  /** Those of them whose live numbers had every note of the map: as good as a result. */
  notesDone: Set<string>;
  /** The song settings this run was started with. */
  options: Pick<TaOptions, 'disableFail' | 'modifiers'>;
  /** The match counts a fail doubled back. */
  doubleFails: boolean;
  finished: Map<string, Push_SongFinished>;
  startedAt: number;
  /** The paused games have been let go (see SYNC_START): `startedAt` is the song's own start from then on. */
  released: boolean;
  /** Since when its load waits for players who are in a song (ms). */
  inSongSince: number | null;
  lastStatus: string;
  lastLive: number;
  /** Late results being entered, one after the other. */
  settling?: Promise<void>;
  /** The TA match the song was started in (`taMatch` is cleared when the map is settled). */
  playedMatch?: string | null;
}

const requestRows = (tournamentId: string) =>
  prisma.matchMap.findMany({
    where: {
      startRequestedAt: { not: null },
      scoresClosedAt: null,
      match: { tournamentId, taMode: true, state: { not: 'COMPLETE' } },
    },
    select: {
      id: true,
      startRequestedAt: true,
      playRequestedAt: true,
      taStatus: true,
      replayCalledByTeamIds: true,
      match: { select: { id: true, name: true, doubleFailedRuns: true, teamAId: true, teamBId: true, format: true, tournament: { select: { defaultFormat: true } } } },
      poolMap: {
        select: {
          leaderboard: {
            select: { maxScore: true, difficultyName: true, modeName: true, duration: true, map: { select: { hash: true, name: true, duration: true } } },
          },
        },
      },
      lineups: {
        select: {
          teamId: true,
          slots: { orderBy: { slot: 'asc' }, select: { slot: true, player: { select: { id: true, name: true, beatLeaderId: true, taPlatformId: true } } } },
        },
      },
    },
  });
type RequestRow = Awaited<ReturnType<typeof requestRows>>[number];

/**
 * Starts maps in TA for one tournament's TA-mode matches.
 *
 * The site records what an organiser asked for on the map itself (load it,
 * start it, cancel). This watches for those requests and carries them out:
 *
 *   waiting   a lineup player is not connected to TA yet; carries on by itself when they are
 *   loading   a TA match is made with the players, and their games fetch the map
 *   ready     everyone has it; nothing happens until an organiser presses "Start song"
 *   playing   the song runs for all of them at once; live numbers go out to overlays
 *   finished  their scores are on the match as TA scores, for the referee to close
 *
 * Several matches can run at once, each with its own TA match.
 */
export class MapRuns {
  private runs = new Map<string, Run>();
  /** TA matches a song was started in and that are deleted since: a result under one can be an older song's. */
  private playedOut = new Set<string>();
  /** Connections this worker started a song for that they have not been seen leaving: when, and when last told to leave. */
  private inOurSong = new Map<string, { since: number; told: number }>();
  private scanning = false;
  private again = false;
  private timer: NodeJS.Timeout;
  private liveTimer: NodeJS.Timeout;
  private settleTimer: NodeJS.Timeout | undefined;

  constructor(private readonly session: TaSession) {
    this.timer = setInterval(() => this.poke(), SCAN_MS);
    this.liveTimer = setInterval(() => void this.tickLive(), LIVE_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    clearInterval(this.liveTimer);
    clearTimeout(this.settleTimer);
  }

  /** Look for requests now (also runs every couple of seconds). */
  poke(): void {
    if (this.scanning) {
      this.again = true;
      return;
    }
    this.scanning = true;
    void this.scan()
      .catch((err) => log.error(`ta[${this.session.slug}]: scan failed`, err))
      .finally(() => {
        this.scanning = false;
        if (this.again) {
          this.again = false;
          this.poke();
        }
      });
  }

  // -------------------------------------------------------------------------
  //  Following the requests
  // -------------------------------------------------------------------------

  private async scan(): Promise<void> {
    if (!this.session.ready) return;
    this.forgetSongs();
    const rows = await requestRows(this.session.tournamentId);
    const wanted = new Map(rows.map((row) => [row.id, row]));

    // Runs whose request is gone (cancelled, the lineup changed, the map closed) or was made again.
    for (const run of [...this.runs.values()]) {
      const row = wanted.get(run.matchMapId);
      if (row && this.keyOf(row) === run.key) continue;
      this.runs.delete(run.matchMapId);
      if (run.phase !== 'finished' && run.phase !== 'error') {
        log.info(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName} cancelled`);
        await this.release(run, true);
        void this.live(run, 'over');
      }
    }

    for (const row of rows) {
      let run = this.runs.get(row.id);
      if (!run) {
        const stored = readTaStatus(row.taStatus);
        if (stored && stored.phase !== 'waiting') {
          // A start from before this worker started. Finished and failed ones are history; one that was
          // under way has lost its TA match with the old connection.
          if (stored.phase !== 'finished' && stored.phase !== 'error') {
            await this.orphan(row, 'The site restarted while this map was being started or played. Restart the map, or type the scores in.');
          }
          continue;
        }
        run = this.begin(row) ?? undefined;
        if (!run) continue;
        this.runs.set(row.id, run);
        log.info(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName} requested`);
      }
      await this.advance(run, row);
    }
  }

  private keyOf(row: RequestRow): string {
    return `${row.id}@${row.startRequestedAt!.getTime()}`;
  }

  private begin(row: RequestRow): Run | null {
    const format = parseFormat(row.match.format ?? row.match.tournament.defaultFormat);
    const slots: Slot[] = [];
    for (const teamId of [row.match.teamAId, row.match.teamBId]) {
      const lineup = row.lineups.find((l) => l.teamId === teamId);
      for (const s of (lineup?.slots ?? []).slice(0, format.playersPerMap)) {
        slots.push({
          teamId,
          slot: s.slot,
          playerId: s.player.id,
          name: s.player.name,
          ids: [s.player.taPlatformId, s.player.beatLeaderId].filter((id): id is string => !!id),
          guid: null,
          platformId: s.player.taPlatformId ?? s.player.beatLeaderId,
          conn: null,
          patched: false,
          awaySince: null,
        });
      }
    }
    if (!slots.length) return null;
    const lb = row.poolMap.leaderboard;
    const options = this.session.options;
    return {
      key: this.keyOf(row),
      matchId: row.match.id,
      matchMapId: row.id,
      matchName: row.match.name,
      mapName: lb.map.name,
      requestedAt: row.startRequestedAt!,
      slots,
      phase: 'waiting',
      message: null,
      attempt: 1 + row.replayCalledByTeamIds.length,
      maxScore: lb.maxScore,
      duration: lb.duration || lb.map.duration || 180,
      taMatch: null,
      busy: false,
      replaying: [],
      loaded: new Set(),
      loadFailed: new Set(),
      scores: new Map(),
      scoredAt: new Map(),
      died: new Set(),
      droppedOut: new Set(),
      fromLive: new Set(),
      notesDone: new Set(),
      options: { disableFail: options.disableFail, modifiers: options.modifiers },
      doubleFails: row.match.doubleFailedRuns,
      finished: new Map(),
      startedAt: 0,
      released: false,
      inSongSince: null,
      lastStatus: '',
      lastLive: 0,
      params: gameplayParams(options, { name: lb.map.name, hash: lb.map.hash, characteristic: lb.modeName || 'Standard', difficulty: DIFFICULTY[lb.difficultyName] ?? 4 }),
    };
  }

  /** Who in TA is each lineup player: by TA id, then BeatLeader id (a Steam player's Steam id), then the same name. */
  private resolve(run: Run): void {
    const players = this.session.users().filter((u) => u.clientType === User_ClientTypes.Player);
    for (const slot of run.slots) {
      const user: User | undefined =
        slot.ids.map((id) => players.find((u) => u.platformId === id)).find((u) => u) ??
        players.find((u) => u.name.trim().toLowerCase() === slot.name.trim().toLowerCase());
      slot.guid = user?.guid ?? null;
      slot.conn = null;
      slot.awaySince = null;
      slot.patched = !!taPatchedBuild(user?.modList);
      if (user?.platformId) slot.platformId = user.platformId;
    }
  }

  /** The connection a slot's game is on now. */
  private at(slot: Slot): string | null {
    return slot.conn ?? slot.guid;
  }

  /** Whether a slot's game is connected to TA: on the connection it started with, or one it came back on. */
  private present(slot: Slot, here: Set<string>): boolean {
    return (!!slot.guid && here.has(slot.guid)) || (!!slot.conn && here.has(slot.conn));
  }

  /**
   * A game that dropped off TA mid-song and is back is a new connection: find it, and put it in the TA match so
   * the game knows its match again. A patched game is taken whatever it says it is doing (its song may have ended
   * while it was away: it then sends the result from the menu); any other only while it says it is in a song, which
   * a game that was restarted is not.
   */
  private async follow(run: Run): Promise<void> {
    const users = this.session.users();
    const here = new Set(users.map((u) => u.guid));
    const now = Date.now();
    for (const slot of run.slots) {
      if (!slot.guid || run.finished.has(slot.guid)) continue;
      if (this.present(slot, here)) {
        slot.awaySince = null;
        continue;
      }
      slot.awaySince ??= now;
      const taken = new Set(run.slots.flatMap((s) => [s.guid, s.conn]));
      const back = users.find((u) => u.clientType === User_ClientTypes.Player && !taken.has(u.guid) && !!u.platformId && (slot.ids.includes(u.platformId) || u.platformId === slot.platformId)
        && (!!taPatchedBuild(u.modList) || u.playState === User_PlayStates.InGame));
      if (!back) continue;
      slot.conn = back.guid;
      slot.awaySince = null;
      slot.patched = !!taPatchedBuild(back.modList);
      log.info(`ta[${this.session.slug}]: ${run.matchName}: ${slot.name} is back on TA mid-song (a new connection), carrying on with them`);
      if (run.taMatch) await this.ta.addUserToMatch(this.session.taTournament, run.taMatch, back.guid).catch((err) => log.warn(`ta[${this.session.slug}]: could not put ${slot.name} back in the TA match`, err));
    }
  }

  private async advance(run: Run, row: RequestRow): Promise<void> {
    if (run.busy) return;
    if (run.phase === 'waiting') {
      this.resolve(run);
      const missing = run.slots.filter((s) => !s.guid);
      if (missing.length) {
        run.message = `Not connected to TournamentAssistant: ${missing.map((s) => s.name).join(', ')}. The map loads by itself once they join.`;
        await this.report(run);
        return;
      }
      const inSong = this.stillInSong(run);
      if (inSong) {
        run.message = inSong;
        await this.report(run);
        return;
      }
      // Everyone has joined the TA tournament, but a game that joined a moment ago has not opened its tournament room
      // yet, and a match made before it has is never noticed by that game: it plays the song and reports nothing
      // (room-entry.ts). Wait for its room: the game says when, and the userUpdated that brings it pokes us.
      const users = new Map(this.session.users().map((u) => [u.guid, u]));
      const entering = run.slots.map((s) => ({ slot: s, user: users.get(s.guid!) })).filter((x) => x.user && !inRoom(x.user));
      if (entering.length) {
        // (the same wait after a load that was started over: a game just taken out of a match loses a new one)
        const joining = entering.filter((x) => !leavingMatch(x.user!.guid));
        run.message = joining.length
          ? `Just joined TournamentAssistant: ${joining.map((x) => x.slot.name).join(', ')}. The map loads as soon as their game has the tournament room open.`
          : null;
        await this.report(run);
        clearTimeout(this.settleTimer);
        this.settleTimer = setTimeout(() => this.poke(), Math.max(100, settleIn(entering.map((x) => x.user!))));
        return;
      }
      run.message = null;
      run.busy = true;
      void this.load(run).finally(() => {
        run.busy = false;
        this.poke();
      });
      return;
    }
    if (run.phase === 'loading' || run.phase === 'ready') {
      // Someone dropped out of TA: their game no longer has the map. Start over when they are back.
      const here = new Set(this.session.users().map((u) => u.guid));
      const gone = run.slots.filter((s) => s.guid && !here.has(s.guid));
      if (gone.length) {
        log.info(`ta[${this.session.slug}]: ${run.matchName}: ${gone.map((s) => s.name).join(', ')} left TA before the start`);
        await this.release(run, false);
        run.phase = 'waiting';
        run.replaying = [];
        run.loaded.clear();
        run.loadFailed.clear();
        // "Start song" was for the players who were ready then; it has to be pressed again.
        await prisma.matchMap.updateMany({ where: { id: run.matchMapId, startRequestedAt: run.requestedAt }, data: { playRequestedAt: null } });
        this.poke();
        return;
      }
    }
    if (run.phase === 'ready') {
      // Who would be started on this map a second time on the same TA connection. Looked at every time: another match,
      // or the free room, may have played it for one of them since this one loaded.
      const again = replaying(run.slots, run.params.beatmap!.levelId);
      const ids = again.map((s) => s.playerId);
      if (ids.join() !== run.replaying.join()) {
        const more = ids.some((id) => !run.replaying.includes(id));
        run.replaying = ids;
        run.message = replayWarning(again.map((s) => s.name));
        if (run.message) log.warn(`ta[${this.session.slug}]: ${run.matchName}: ${run.message}`);
        // A start asked for before staff could see this warning is not a "start anyway": it has to be pressed again.
        // The warning is written first, then exactly that request is taken back: a start pressed after the warning
        // is on the site (it can only be "start anyway" by then) is a later request, and stands.
        if (more && row.playRequestedAt) {
          await this.report(run);
          await prisma.matchMap.updateMany({ where: { id: run.matchMapId, startRequestedAt: run.requestedAt, playRequestedAt: row.playRequestedAt }, data: { playRequestedAt: null } });
          this.poke();
          return;
        }
      }
      // (again every time: a write that failed is tried again, and nothing starts on a warning the site never got)
      const told = await this.report(run);
      if (row.playRequestedAt && (told || !run.replaying.length)) await this.play(run);
      return;
    }
    if (run.phase === 'playing') {
      // Over when everyone has reported, or the song (and a little longer) has passed. A player whose game
      // dropped off TA mid-song will never report: once the others have, there is nothing to wait for.
      await this.follow(run);
      if (run.phase !== 'playing') return; // (its last result came in meanwhile)
      const here = new Set(this.session.users().map((u) => u.guid));
      const waitingOn = run.slots.filter((s) => s.guid && !run.finished.has(s.guid) && this.present(s, here));
      const away = run.slots.filter((s) => s.guid && !run.finished.has(s.guid) && !this.present(s, here));
      // A patched game comes back by itself and brings its result: give it a moment before settling without it.
      const comingBack = away.some((s) => s.patched && Date.now() - (s.awaySince ?? Date.now()) < REJOIN_WAIT_MS);
      // (a player who has had every note and whose song is over is not waited for either: see NOTES_DONE_GRACE_MS)
      const playing = waitingOn.filter((s) => !this.notesDone(run, s) || Date.now() < this.songEnd(run, s) + NOTES_DONE_GRACE_MS);
      const nobodyLeft = (away.length > 0 || waitingOn.length > 0) && !playing.length && !comingBack;
      if (run.released && (nobodyLeft || Date.now() > Math.max(this.songEnd(run), ...waitingOn.map((s) => this.songEnd(run, s))) + FINISH_GRACE_MS)) {
        await this.finish(run);
      }
    }
  }

  /** When the song ends (ms): by its own time, or for a player whose live feed runs behind that, by theirs. */
  private songEnd(run: Run, slot?: Slot): number {
    const start = run.startedAt;
    const rt = slot?.guid ? run.scores.get(slot.guid) : undefined;
    const theirs = rt && rt.songPosition > 0 ? run.scoredAt.get(slot!.guid!)! - rt.songPosition * 1000 : start;
    return Math.min(Math.max(start, theirs), start + LATE_PLAYER_MS) + run.duration * 1000;
  }

  /** Whether this player's live feed has had every note of the map and has stopped changing: their score is final. */
  private notesDone(run: Run, slot: Slot): boolean {
    const rt = slot.guid ? run.scores.get(slot.guid) : undefined;
    // (the most the notes so far could have scored, against the most the whole map can; a map whose two figures do
    // not agree is never called done, and waits as before)
    return !!rt && run.maxScore > 0 && rt.maxScore >= run.maxScore && Date.now() - run.scoredAt.get(slot.guid!)! >= NOTES_DONE_GRACE_MS;
  }

  /** A song was started for these connections (here, or in the free room). */
  startedSong(guids: readonly string[]): void {
    for (const guid of guids) this.inOurSong.set(guid, { since: Date.now(), told: 0 });
  }

  /** Forget the songs whose players have left them since, so that a song of their own later is not taken for ours. */
  private forgetSongs(): void {
    const users = new Map(this.session.users().map((u) => [u.guid, u]));
    for (const [guid, { since }] of this.inOurSong) {
      const user = users.get(guid);
      if (!user || (user.playState !== User_PlayStates.InGame && Date.now() - since > SONG_LOADS_MS)) this.inOurSong.delete(guid);
    }
  }

  /**
   * Players still in a song, who cannot be given a map (the game refuses it). One left in a song this worker started is
   * sent back to the menu; one in another match's song, or a song of their own, is waited for. Null when nobody is.
   */
  private stillInSong(run: Run): string | null {
    const users = new Map(this.session.users().map((u) => [u.guid, u]));
    const said: string[] = [];
    const leave: string[] = [];
    const inSong = run.slots.filter((s) => users.get(s.guid!)?.playState === User_PlayStates.InGame);
    if (!inSong.length) {
      run.inSongSince = null;
      return null;
    }
    run.inSongSince ??= Date.now();
    const longEnough = Date.now() - run.inSongSince > OWN_SONG_WAIT_MS;
    for (const slot of inSong) {
      const guid = slot.guid!;
      const other = [...this.runs.values()].find((r) => r !== run && r.phase === 'playing' && r.slots.some((s) => this.at(s) === guid));
      const ours = this.inOurSong.get(guid);
      if (other) said.push(`${slot.name} is still playing ${other.mapName} in ${other.matchName}.`);
      else if (this.session.room.playing(guid)) said.push(`${slot.name} is still playing in the free room.`);
      else if (longEnough) continue;
      else if (!ours) said.push(`${slot.name} is in a song of their own: ask them to leave it, or press "Back to the menu" on the TA page.`);
      else {
        said.push(`${slot.name} is still in the last song and is being sent back to the menu.`);
        if (Date.now() - ours.told >= LEAVE_SONG_AGAIN_MS) {
          ours.told = Date.now();
          leave.push(guid);
        }
      }
    }
    if (leave.length) {
      log.info(`ta[${this.session.slug}]: ${run.matchName}: ${leave.length} player(s) still in the last song, sent back to the menu before the load`);
      this.ta.returnToMenu(this.session.taTournament, leave);
    }
    return said.length ? `${said.join(' ')} The map loads by itself after that.` : null;
  }

  // -------------------------------------------------------------------------
  //  The steps
  // -------------------------------------------------------------------------

  private get ta() {
    return this.session.ta;
  }

  /** Whether `run` is still the one being carried out (not cancelled or restarted meanwhile). */
  private current(run: Run): boolean {
    return this.runs.get(run.matchMapId) === run;
  }

  private async load(run: Run): Promise<void> {
    const tournament = this.session.taTournament;
    const guids = run.slots.map((s) => s.guid!);
    try {
      const self = this.ta.stateManager.getSelfGuid();
      if (await dropLeftoverMatches(this.ta, tournament, guids, this.session.slug)) {
        await new Promise((r) => setTimeout(r, MATCH_GONE_SETTLE_MS));
        if (!this.current(run)) return;
      }
      // We are in the match ourselves: TA sends live scores only to its non-players.
      const made = await this.ta.createMatch(tournament, { guid: crypto.randomUUID(), leader: self, associatedUsers: [self, ...guids], selectedMap: undefined });
      const match = made.details.oneofKind === 'createMatch' ? made.details.createMatch.match : undefined;
      if (made.type !== Response_ResponseType.Success || !match) throw new Error('TournamentAssistant would not make a match for these players.');
      run.taMatch = match.guid;
      void noteTaRun(match.guid, run.matchMapId, run.attempt);
      await this.ta.setMatchMap(tournament, match.guid, { guid: crypto.randomUUID(), gameplayParameters: run.params });
      if (!this.current(run)) return void (await this.superseded(run));

      run.phase = 'loading';
      await this.report(run);
      const answers = await this.ta.loadSong(tournament, run.params.beatmap!.levelId, guids, LOAD_TIMEOUT_MS);
      if (!this.current(run)) return void (await this.superseded(run));
      const why = new Map<string, string>();
      for (const a of answers) if (a.response.type !== Response_ResponseType.Success && a.response.details.oneofKind === 'loadSong') why.set(a.userId, a.response.details.loadSong.message);
      for (const a of answers) (a.response.type === Response_ResponseType.Success ? run.loaded : run.loadFailed).add(a.userId);

      const failed = run.slots.filter((s) => !run.loaded.has(s.guid!));
      if (failed.length) {
        run.phase = 'error';
        run.message = taLoadFailureMessage(
          failed.filter((s) => run.loadFailed.has(s.guid!)).map((s) => ({ name: s.name, why: why.get(s.guid!) })),
          failed.filter((s) => !run.loadFailed.has(s.guid!)).map((s) => s.name),
        );
        log.warn(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName}: ${run.message}`);
        await this.release(run, false);
      } else {
        const unsure = await this.readyCheck(run);
        if (!this.current(run)) return void (await this.superseded(run));
        run.phase = 'ready';
        const again = replaying(run.slots, run.params.beatmap!.levelId);
        run.replaying = again.map((s) => s.playerId);
        run.message = [replayWarning(again.map((s) => s.name)), unsure].filter(Boolean).join(' ') || null;
        if (run.message) log.warn(`ta[${this.session.slug}]: ${run.matchName}: ${run.message}`);
        log.info(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName} loaded for ${run.slots.map((s) => s.name).join(', ')}`);
      }
      await this.report(run);
    } catch (err) {
      if (!this.current(run)) return;
      run.phase = 'error';
      run.message = `TournamentAssistant could not load the map: ${err instanceof Error ? err.message : String(err)}. Press Restart to try again.`;
      log.warn(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName}: ${run.message}`);
      await this.release(run, false);
      await this.report(run);
    }
  }

  /**
   * "Has the map" is not "can start": a patched game is asked whether a song started now would start at once (its
   * tournament room open, back in the menu, the map loaded). Asked until every one says yes, for a few seconds;
   * the map stays on "loading" meanwhile, so Start cannot be pressed into a game that is not there yet. A stock
   * game cannot be asked and counts as ready, as before. Returns what staff should know if someone never said yes.
   */
  private async readyCheck(run: Run): Promise<string | null> {
    const asked = run.slots.filter((s) => s.patched && s.guid);
    if (!asked.length) return null;
    const level = run.params.beatmap!.levelId;
    const until = Date.now() + READY_WAIT_MS;
    let waiting: { slot: Slot; why: string }[] = [];
    for (;;) {
      const answers = await ctl(this.ta, this.session.taTournament, asked.map((s) => s.guid!), `ready? ${level}`, 3_000);
      if (!this.current(run)) return null;
      waiting = asked.flatMap((slot) => {
        const a = answers.get(slot.guid!);
        return a === 'ready' ? [] : [{ slot, why: a?.startsWith('wait:') ? a.slice(5) : 'no answer' }];
      });
      if (!waiting.length || Date.now() >= until) break;
      run.message = `Has the map, getting ready: ${waiting.map((w) => `${w.slot.name} (${w.why})`).join(', ')}.`;
      await this.report(run);
      await new Promise((r) => setTimeout(r, READY_ASK_MS));
    }
    if (!waiting.length) return null;
    log.warn(`ta[${this.session.slug}]: ${run.matchName}: not confirmed ready for ${run.mapName}: ${waiting.map((w) => `${w.slot.name} (${w.why})`).join(', ')}`);
    return `${waiting.map((w) => `${w.slot.name} (${w.why})`).join(', ')}: their game has the map but did not confirm it is ready, so it may start the song late.`;
  }

  /** Lets the paused games go, all at once (see SYNC_START). */
  private async releaseTogether(run: Run): Promise<void> {
    const tournament = this.session.taTournament;
    const guids = run.slots.map((s) => s.guid!);
    const still = () => this.current(run) && run.phase === 'playing' && this.ta.isConnected;
    const began = Date.now();
    // until every game says it is in the song (or is gone), for so long at most
    while (still() && Date.now() - began < SYNC_SLOWEST_GAME_MS) {
      const users = new Map(this.session.users().map((u) => [u.guid, u]));
      if (guids.every((g) => !users.has(g) || users.get(g)!.playState === User_PlayStates.InGame)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, SYNC_SETTLE_MS));
    if (!still()) {
      run.released = true; // (nothing left to wait for: timed from "play", as without the pause)
      return;
    }
    this.ta.delayTestFinished(tournament, guids);
    // the song starts now: what is timed from its start is timed from here
    run.startedAt = Date.now();
    run.released = true;
    log.info(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName} released for everyone together, ${((Date.now() - began) / 1000).toFixed(1)} s after "play"`);
    void this.report(run);
    // how far apart they really are, from their games' own song clocks (the overlay lines the pictures up anyway)
    setTimeout(() => {
      if (!this.current(run) || run.phase !== 'playing') return;
      const at = run.slots.map((s) => ({ name: s.name, pos: run.scores.get(s.guid!)?.songPosition }));
      const known = at.filter((p): p is { name: string; pos: number } => typeof p.pos === 'number');
      const top = known.length ? Math.max(...known.map((p) => p.pos)) : 0;
      log.info(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName} 6 s after release: ${at.map((p) => `${p.name} ${typeof p.pos === 'number' ? `${p.pos.toFixed(2)} s (${(top - p.pos).toFixed(2)} behind)` : 'no live numbers'}`).join(', ')}`);
    }, 6000);
    // a game that was still loading pauses after that word and would sit there: said again until its song moves
    for (;;) {
      await new Promise((r) => setTimeout(r, 1_000));
      if (!still()) return;
      const waiting = run.slots.filter((s) => !run.finished.has(s.guid!) && !((run.scores.get(s.guid!)?.songPosition ?? 0) > 0));
      if (!waiting.length) return;
      this.ta.delayTestFinished(tournament, waiting.map((s) => this.at(s)!).filter(Boolean));
    }
  }

  /**
   * A load that was cancelled or restarted while a step of it was still waiting. Its players were sent back to the
   * menu when it was cancelled; all that is left is a TA match it may have made since. It must not send them to
   * the menu again: by now they may be in the song of the start that replaced it. (2026-12-20: a load one game
   * never answered was cancelled and started again; two minutes on its wait ran out and pulled three players out
   * of the new start's song, a minute in.)
   */
  private async superseded(run: Run): Promise<void> {
    const tournament = this.session.taTournament;
    if (run.taMatch && tournament && this.ta.isConnected) {
      await this.ta.deleteMatch(tournament, run.taMatch).catch(() => {});
      noteMatchGone(run.slots.flatMap((s) => (this.at(s) ? [this.at(s)!] : [])));
    }
    run.taMatch = null;
  }

  private async play(run: Run): Promise<void> {
    // This run of the map is being played (again): whatever was recorded for it before is void, so a player who
    // drops out this time is not left with their score from the last one beside everyone else's new ones.
    await prisma.matchMapAttempt.deleteMany({ where: { matchMapId: run.matchMapId, attempt: run.attempt, matchMap: { startRequestedAt: run.requestedAt } } });
    // One command to everyone, so they start together.
    this.ta.playSong(this.session.taTournament, SYNC_START ? { ...run.params, useSync: true } : run.params, run.slots.map((s) => s.guid!));
    this.startedSong(run.slots.map((s) => s.guid!));
    markPlayed(run.slots.map((s) => s.guid!), run.params.beatmap!.levelId);
    void this.session.publish(); // who has played what is part of the published state
    run.startedAt = Date.now();
    run.playedMatch = run.taMatch;
    run.phase = 'playing';
    run.scores.clear();
    run.scoredAt.clear();
    run.released = !SYNC_START;
    run.died.clear();
    run.droppedOut.clear();
    run.fromLive.clear();
    run.notesDone.clear();
    run.finished.clear();
    // (after the phase: it only waits for the games while the run is playing)
    if (SYNC_START) void this.releaseTogether(run).catch((err) => {
      run.released = true;
      log.error(`ta[${this.session.slug}]: releasing ${run.mapName} failed`, err);
    });
    await this.report(run);
    await this.live(run, 'playing');
    log.info(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName} started for ${run.slots.map((s) => s.name).join(', ')}`);
  }

  /** Everyone is done, or the wait for a straggler ran out: TA's scores go on the match. */
  private async finish(run: Run): Promise<void> {
    if (run.phase !== 'playing') return;
    run.phase = 'finished';
    // A game that played to the end but never sent its result (it sat stuck in the finished map: seen 2026-12-19,
    // TA 1.5.0, both players): the last live numbers are its score. It is also sent back to the menu, which is where
    // a game that had reported would be by now.
    const here = new Set(this.session.users().map((u) => u.guid));
    const stuck: string[] = [];
    for (const slot of run.slots) {
      if (!slot.guid || run.finished.has(slot.guid)) continue;
      const rt = run.scores.get(slot.guid);
      const at = rt ? `${rt.songPosition.toFixed(1)} of ${run.duration} s, score ${rt.scoreWithModifiers || rt.score}` : 'no live numbers';
      const there = this.present(slot, here);
      log.warn(`ta[${this.session.slug}]: ${run.matchName}: no result from ${slot.name} for ${run.mapName} (${there ? 'still in TA' : 'gone from TA'}; live feed last at ${at}, ${rt?.maxScore ?? 0} of ${run.maxScore} possible)`);
      if (there) stuck.push(this.at(slot)!);
      if (rt && this.notesDone(run, slot)) run.notesDone.add(slot.guid);
      else if (!rt || !taLiveReachedEnd({ songPosition: rt.songPosition, duration: run.duration, stillConnected: there })) continue;
      run.fromLive.add(slot.guid);
      run.finished.set(slot.guid, {
        player: { guid: slot.guid }, matchId: run.taMatch ?? '', beatmap: run.params.beatmap,
        // (a death under No Fail is known from the feed itself: see `counted`)
        type: !run.options.disableFail && rt.playerHealth <= 0 ? Push_SongFinished_CompletionType.Failed : Push_SongFinished_CompletionType.Passed,
        score: rt.scoreWithModifiers || rt.score, misses: rt.notesMissed, badCuts: rt.badCuts, goodCuts: 0, endTime: rt.songPosition,
        tournamentId: this.session.taTournament, maxScore: rt.maxScoreWithModifiers || rt.maxScore, accuracy: rt.accuracy,
      } as unknown as Push_SongFinished);
    }
    if (stuck.length && this.session.taTournament && this.ta.isConnected) {
      try { this.ta.returnToMenu(this.session.taTournament, stuck); } catch (err) { log.warn(`ta[${this.session.slug}]: could not send the stuck players back to the menu`, err); }
    }
    await this.settle(run, true);
  }

  /**
   * Puts the run's results on the match and says how it went. Once when the song is over, and again for a result
   * that comes in after that (`first` false: see `late`).
   */
  private async settle(run: Run, first: boolean): Promise<void> {
    const writes = [];
    for (const slot of run.slots) {
      const f = slot.guid ? run.finished.get(slot.guid) : undefined;
      // A player who quit has no score worth recording; the referee decides what happens.
      if (!f || f.type === Push_SongFinished_CompletionType.Quit) continue;
      // Not a run: the game left the song at its start. A 0 would count against the team as a real fail.
      if (run.droppedOut.has(slot.guid!)) continue;
      const { score, failed, halved } = this.counted(run, slot.guid!, f);
      const data = {
        score,
        // Of the whole map, like every other score on the site (TA's own figure is of the notes reached).
        accuracy: run.maxScore > 0 ? Math.min(1, score / run.maxScore) : Math.min(1, Math.max(0, f.accuracy * (halved ? 2 : 1))),
        // A death is stored the way every other source stores one: at the full score, flagged, and the match's
        // scoring decides whether it counts in full or halved.
        failed,
        misses: f.misses + f.badCuts,
        source: 'TA',
        beatLeaderScoreId: null,
        beatLeaderAttemptId: null,
        endType: f.type === Push_SongFinished_CompletionType.Passed ? 'CLEAR' : 'FAIL',
        timeset: Math.floor(Date.now() / 1000),
        replayUrl: null,
      };
      writes.push(
        prisma.matchMapAttempt.upsert({
          where: { matchMapId_teamId_playerId_attempt: { matchMapId: run.matchMapId, teamId: slot.teamId, playerId: slot.playerId, attempt: run.attempt } },
          create: { matchMapId: run.matchMapId, teamId: slot.teamId, playerId: slot.playerId, attempt: run.attempt, ...data },
          update: data,
        }),
      );
    }
    const unreported = run.slots.filter((s) => !(s.guid && run.finished.has(s.guid)));
    const dropped = run.slots.filter((s) => s.guid && run.droppedOut.has(s.guid));
    const quit = run.slots.filter((s) => s.guid && !run.droppedOut.has(s.guid) && run.finished.get(s.guid)?.type === Push_SongFinished_CompletionType.Quit);
    const failed = run.slots.filter((s) => s.guid && !run.droppedOut.has(s.guid) && run.finished.has(s.guid) && this.counted(run, s.guid, run.finished.get(s.guid)!).failed);
    const live = run.slots.filter((s) => s.guid && run.fromLive.has(s.guid) && !run.notesDone.has(s.guid));
    const notesDone = run.slots.filter((s) => s.guid && run.fromLive.has(s.guid) && run.notesDone.has(s.guid));
    run.message =
      [
        live.length ? `${live.map((s) => s.name).join(', ')}: ${live.length === 1 ? 'their game' : 'their games'} never sent a result (stuck at the end of the song?), so the score entered is the last one the live feed showed (${live.map((s) => `${s.name} at ${Math.round(run.scores.get(s.guid!)?.songPosition ?? 0)} of ${Math.round(run.duration)} s`).join(', ')}). Check it, then close the map. They were sent back to the menu.` : '',
        notesDone.length ? `${notesDone.map((s) => s.name).join(', ')} played every note but their game sent no result (paused at the end?): their score is their last live one, which is final.` : '',
        unreported.length ? `No score came from ${unreported.map((s) => s.name).join(', ')} (their game dropped off TournamentAssistant, or never answered): type theirs in, or play the map again.` : '',
        dropped.length ? droppedOutMessage(dropped.map((s) => s.name)) : '',
        quit.length ? `${quit.map((s) => s.name).join(', ')} left the song before it ended, so no score was entered for them.` : '',
        failed.length ? `${failed.map((s) => s.name).join(', ')} ran out of health: entered as a failed run, which ${run.doubleFails ? 'counts in full (this tournament counts a failed run double)' : 'counts halved (this tournament does not count a failed run double)'}.` : '',
      ]
        .filter(Boolean)
        .join(' ') || null;
    let closed = false, saved = false;
    // The database can be away for a moment just as a song ends (a restart, a stall): the scores are tried again for
    // half a minute before the referee is asked to type them in.
    for (let attempt = 1; !saved; attempt++) try {
      // Only while this is still the request: a map closed or restarted a moment ago keeps what it has.
      const still = await prisma.matchMap.count({ where: { id: run.matchMapId, startRequestedAt: run.requestedAt, scoresClosedAt: null } });
      // A clean run closes its own map: a score from every lineup player. Anything else is the referee's call.
      const clean = writes.length === run.slots.length && !unreported.length && !quit.length && !dropped.length && !live.length;
      closed = !!still && clean && this.session.options.autoClose;
      if (still) {
        await prisma.$transaction([
          ...writes,
          ...(closed ? [prisma.matchMap.updateMany({ where: { id: run.matchMapId, startRequestedAt: run.requestedAt, scoresClosedAt: null }, data: { scoresClosedAt: new Date() } })] : []),
        ]);
      }
      saved = true;
    } catch (err) {
      closed = false;
      log.error(`ta[${this.session.slug}]: could not enter scores for ${run.mapName} (try ${attempt})`, err);
      if (attempt >= 6) {
        const got = run.slots.flatMap((s) => { const f = s.guid ? run.finished.get(s.guid) : undefined; return f ? [`${s.name} ${this.counted(run, s.guid!, f).score}`] : []; });
        run.message = `The scores could not be saved (the database did not answer). Type them in${got.length ? `: ${got.join(', ')}` : ''}.`;
        break;
      }
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
    let told = await this.report(run);
    if (first) {
      await this.live(run, 'over');
      await this.release(run, false);
    }
    log.info(`ta[${this.session.slug}]: ${run.matchName}: ${run.mapName} ${first ? 'finished' : 'settled again with a late result'}, ${saved ? `${writes.length}/${run.slots.length} scores entered from TA` : `its scores NOT saved (${run.message ?? ''})`}${closed ? ', map closed' : ''}`);
    // The database was away for the report too: the map must not stay on "playing" with nothing said. Tried again
    // until it is written (the message carries the scores to type in), for ten minutes.
    for (let i = 0; !told && i < 120; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      told = await this.report(run);
    }
  }

  /** Take the TA match down; `toMenu` also pulls the players out of the song or the loaded map. */
  private async release(run: Run, toMenu: boolean): Promise<void> {
    const tournament = this.session.taTournament;
    if (!tournament || !this.ta.isConnected) return;
    const guids = run.slots.flatMap((s) => (this.at(s) ? [this.at(s)!] : []));
    if (toMenu && guids.length && (run.phase === 'loading' || run.phase === 'ready' || run.phase === 'playing')) {
      this.ta.returnToMenu(tournament, guids);
      // (told now: the next load does not say it again at once, which ends the level twice in the game)
      for (const guid of guids) {
        const song = this.inOurSong.get(guid);
        if (song) song.told = Date.now();
      }
    }
    if (run.taMatch) {
      await this.ta.deleteMatch(tournament, run.taMatch).catch(() => {});
      noteMatchGone(guids);
      if (run.playedMatch) this.playedOut.add(run.playedMatch);
      if (this.playedOut.size > PLAYED_OUT_KEPT) this.playedOut.delete(this.playedOut.values().next().value!);
    }
    run.taMatch = null;
  }

  /** The connection is going away: whatever was under way cannot be finished. */
  async abandon(reason: string): Promise<void> {
    const runs = [...this.runs.values()];
    this.runs.clear();
    for (const run of runs) {
      if (run.phase === 'finished' || run.phase === 'error') continue;
      await this.release(run, true).catch(() => {});
      if (run.phase !== 'waiting') {
        run.phase = 'error';
        run.message = reason;
        await this.report(run);
      }
      void this.live(run, 'over');
    }
  }

  private async orphan(row: RequestRow, message: string): Promise<void> {
    await prisma.matchMap.updateMany({
      where: { id: row.id, startRequestedAt: row.startRequestedAt },
      data: { taStatus: { phase: 'error', message, reportedAt: new Date().toISOString() } },
    });
    await getPublisher().publish(MATCH_CHANGE, JSON.stringify({ matchId: row.match.id, at: Date.now() })).catch(() => {});
  }

  // -------------------------------------------------------------------------
  //  What TA tells us
  // -------------------------------------------------------------------------

  /** A site match has this player loading, ready or in a song. */
  holds(guid: string): boolean {
    const run = this.runOf(guid);
    return !!run && (run.phase === 'loading' || run.phase === 'ready' || run.phase === 'playing');
  }

  private runOf(guid: string): Run | undefined {
    return this.slotOf(guid)?.run;
  }

  /** The run and lineup slot a connection belongs to: the one the song started on, or one the game came back on. */
  private slotOf(guid: string): { run: Run; slot: Slot } | undefined {
    const found: { run: Run; slot: Slot }[] = [];
    for (const run of this.runs.values()) {
      const slot = run.slots.find((s) => s.guid === guid || s.conn === guid);
      if (slot) found.push({ run, slot });
    }
    // (a map settled a moment ago can still be open beside the one being played now)
    return found.find((f) => f.run.phase === 'playing') ?? found[0];
  }

  onScore(score: RealtimeScore): void {
    const found = this.slotOf(score.userGuid);
    if (!found || found.run.phase !== 'playing') return;
    const { run, slot } = found;
    const guid = slot.guid!;
    run.scores.set(guid, score);
    run.scoredAt.set(guid, Date.now());
    if (taHalvedByNoFail(run.options, score.scoreWithModifiers, score.score)) run.died.add(guid);
  }

  /**
   * What a finished player's result is recorded as: see `taCountedScore`. The death is known from the live feed,
   * or failing that from the final score against the last plain score the feed gave.
   */
  private counted(run: Run, guid: string, f: Push_SongFinished): { score: number; failed: boolean; halved: boolean } {
    const last = run.scores.get(guid);
    const halved = run.died.has(guid) || (!!last && taHalvedByNoFail(run.options, f.score, last.score));
    return { ...taCountedScore({ shown: f.score, halved, reportedFailed: f.type === Push_SongFinished_CompletionType.Failed, maxScore: run.maxScore }), halved };
  }

  /**
   * A game's result. True: recorded (or already had); false: for one of our maps, but not taken; null: not ours.
   * The patched build sends a result again until told it arrived (session.ts confirms on true and null).
   */
  onFinished(finished: Push_SongFinished): boolean | null {
    const sent = finished.player?.guid;
    const found = sent ? this.slotOf(sent) : undefined;
    if (!found) return null;
    const { run, slot } = found;
    const guid = slot.guid!;
    const level = (finished.beatmap?.levelId ?? '').toLowerCase();
    if (level && level !== (run.params.beatmap?.levelId ?? '').toLowerCase()) return null;
    const had = run.finished.get(guid);
    // (the same result again: the patched build repeats it until it is confirmed)
    if (had && had.score === finished.score && had.type === finished.type && !run.fromLive.has(guid)) return true;
    if (run.phase === 'finished') return this.late(run, slot, finished);
    // No song is running for them: an older song's result (Restart mid-song). Not ours any more: confirmed, so that
    // a patched game stops sending it before the next song starts.
    if (run.phase !== 'playing') return null;
    // The same one arriving after the next song has started: a quit from, or an end this song cannot have reached yet
    // in, a match that was already played and deleted.
    if (finished.matchId && this.playedOut.has(finished.matchId)
      && (finished.type === Push_SongFinished_CompletionType.Quit || notReachedYet(finished.endTime, run.startedAt))) return null;
    // TA sends everyone's results to everyone: only take one for the match we made.
    // One under a match TA no longer has is ours all the same: a game can go on naming a match that was deleted
    // (a load cancelled at "ready", seen 2026-12-18: the next map's results came under the old id, were dropped
    // here, and the site sat on "playing" for the map's whole length before reporting no scores).
    if (finished.matchId && run.taMatch && finished.matchId !== run.taMatch
      && this.ta.stateManager.getMatch(this.session.taTournament, finished.matchId)) return null;
    run.finished.set(guid, finished);
    {
      const name = run.slots.find((s) => s.guid === guid)?.name ?? guid;
      const how = finished.type === Push_SongFinished_CompletionType.Passed ? 'passed' : finished.type === Push_SongFinished_CompletionType.Failed ? 'failed' : 'left the song';
      log.info(`ta[${this.session.slug}]: ${run.matchName}: ${name} ${how} at ${finished.endTime.toFixed(1)} of ${run.duration} s of ${run.mapName}, ${((Date.now() - run.startedAt) / 1000).toFixed(1)} s after the start (score ${finished.score}; live feed had ${run.scores.get(guid)?.maxScore ?? 0} of ${run.maxScore} possible)`);
    }
    if (taDroppedStraightOut({ passed: finished.type === Push_SongFinished_CompletionType.Passed, endTime: finished.endTime, startedAt: run.startedAt, at: Date.now() })) {
      // Said at once, while the others still play: staff can get the player to reopen TA before the song is over.
      run.droppedOut.add(guid);
      run.message = droppedOutMessage(run.slots.filter((s) => s.guid && run.droppedOut.has(s.guid)).map((s) => s.name));
      const name = run.slots.find((s) => s.guid === guid)?.name ?? guid;
      log.warn(`ta[${this.session.slug}]: ${run.matchName}: ${name}'s game dropped straight out of ${run.mapName} (ended at ${finished.endTime.toFixed(2)} s)`);
    }
    void this.live(run, 'playing');
    if (run.slots.every((s) => s.guid && run.finished.has(s.guid))) {
      void this.finish(run).catch((err) => log.error(`ta[${this.session.slug}]: finishing ${run.mapName} failed`, err));
    } else {
      void this.report(run);
    }
    return true;
  }

  /**
   * A result for a map that was already settled without it: the game was stuck or offline when the wait ran out, and
   * has sent it now. It replaces "no score" or the live feed's last numbers, while the map is still open and it is
   * not long ago; a map the referee has closed keeps what it has.
   */
  private late(run: Run, slot: Slot, finished: Push_SongFinished): boolean {
    const guid = slot.guid!;
    const had = run.finished.get(guid);
    if (had && !run.fromLive.has(guid)) return true; // it has a result from the game already: that one stands
    if (finished.type === Push_SongFinished_CompletionType.Quit) return false;
    if (Date.now() > run.startedAt + run.duration * 1000 + LATE_RESULT_MS) return false;
    // Only this song's: the same map played somewhere else since (the free room) is under another TA match.
    if (finished.matchId && run.playedMatch && finished.matchId !== run.playedMatch) return false;
    run.finished.set(guid, finished);
    run.fromLive.delete(guid);
    log.info(`ta[${this.session.slug}]: ${run.matchName}: ${slot.name}'s result for ${run.mapName} came after the map was settled (score ${finished.score}): entered`);
    run.settling = (run.settling ?? Promise.resolve())
      .then(() => this.settle(run, false))
      .catch((err) => log.error(`ta[${this.session.slug}]: entering a late result for ${run.mapName} failed`, err));
    return true;
  }

  /** A player's download state changed: show it while a map loads. */
  userChanged(): void {
    let waiting = false;
    for (const run of this.runs.values()) {
      if (run.phase === 'loading') void this.report(run);
      if (run.phase === 'waiting') waiting = true;
    }
    // a game that has just opened its tournament room is what a waiting map is held for; one that has just said
    // it is in a song may be a player back mid-song (see `follow`)
    if (waiting || [...this.runs.values()].some((run) => run.phase === 'playing' && run.slots.some((s) => s.awaySince !== null))) this.poke();
  }

  // -------------------------------------------------------------------------
  //  Telling the site
  // -------------------------------------------------------------------------

  private playerState(run: Run, slot: Slot): TaPlayerState {
    if (!slot.guid) return 'missing';
    const f = run.finished.get(slot.guid);
    switch (run.phase) {
      case 'waiting':
        return 'ready';
      case 'loading': {
        if (run.loaded.has(slot.guid)) return 'ready';
        if (run.loadFailed.has(slot.guid)) return 'failed';
        const user = this.session.users().find((u) => u.guid === slot.guid);
        return user?.downloadState === User_DownloadStates.Downloaded ? 'ready' : user?.downloadState === User_DownloadStates.DownloadError ? 'failed' : 'loading';
      }
      case 'ready':
        return 'ready';
      case 'error':
        return run.loadFailed.has(slot.guid) || (run.loaded.size > 0 && !run.loaded.has(slot.guid)) ? 'failed' : 'ready';
      case 'playing':
      case 'finished':
        if (!f) return run.phase === 'playing' ? 'playing' : 'quit';
        return f.type === Push_SongFinished_CompletionType.Passed ? 'finished' : f.type === Push_SongFinished_CompletionType.Failed ? 'failed' : 'quit';
    }
  }

  /** Write how the start stands on the map, if that changed, and tell open match pages. */
  /** Writes the run's status where it changed. False: the write failed (it is tried again at the next call). */
  private async report(run: Run): Promise<boolean> {
    const status: TaStatusInput = {
      phase: run.phase,
      ...(run.message ? { message: run.message.slice(0, 500) } : {}),
      players: run.slots.map((slot) => {
        const f = slot.guid ? run.finished.get(slot.guid) : undefined;
        const reported = f && f.type !== Push_SongFinished_CompletionType.Quit;
        return {
          playerId: slot.playerId,
          state: this.playerState(run, slot),
          ...(reported ? { score: Math.max(0, Math.round(f.score)), accuracy: Math.min(1, Math.max(0, run.maxScore > 0 ? f.score / run.maxScore : f.accuracy)) } : {}),
        };
      }),
      ...(run.startedAt ? { startedAt: new Date(run.startedAt).toISOString() } : {}),
      ...(run.phase === 'ready' && run.replaying.length ? { replaying: run.replaying } : {}),
    };
    const body = JSON.stringify(status);
    if (body === run.lastStatus) return true;
    run.lastStatus = body;
    try {
      const updated = await prisma.matchMap.updateMany({
        where: { id: run.matchMapId, startRequestedAt: run.requestedAt },
        data: { taStatus: { ...status, reportedAt: new Date().toISOString() } as unknown as Prisma.InputJsonValue },
      });
      if (updated.count) await getPublisher().publish(MATCH_CHANGE, JSON.stringify({ matchId: run.matchId, at: Date.now() })).catch(() => {});
      return true;
    } catch (err) {
      run.lastStatus = '';      // not written: the next report must not take it for said
      log.warn(`ta[${this.session.slug}]: could not write status`, err);
      return false;
    }
  }

  private async tickLive(): Promise<void> {
    for (const run of this.runs.values()) if (run.phase === 'playing') await this.live(run, 'playing');
  }

  /** Live numbers for overlays: every player's score, accuracy, combo and misses, a few times a second. */
  private async live(run: Run, phase: TaLive['phase']): Promise<void> {
    if (!run.startedAt) return;
    const elapsed = Math.min(run.duration, (Date.now() - run.startedAt) / 1000);
    const back = (guid: string | null) => run.doubleFails && !!guid && run.died.has(guid);
    const message: TaLive = {
      matchId: run.matchId,
      matchMapId: run.matchMapId,
      phase,
      startedAt: run.startedAt,
      at: Date.now(),
      players: run.slots.map((slot) => {
        const rt = slot.guid ? run.scores.get(slot.guid) : undefined;
        const f = slot.guid ? run.finished.get(slot.guid) : undefined;
        return {
          playerId: slot.playerId,
          teamId: slot.teamId,
          slot: slot.slot,
          platformId: slot.platformId,
          // A player No Fail has halved is shown at what the run will count for.
          score: Math.round((f?.score ?? rt?.scoreWithModifiers ?? rt?.score ?? 0) * (back(slot.guid) ? 2 : 1)),
          // (the accuracy as the run counts: a finished run's is its score of the whole map, as the site stores it;
          // a live one's is halved once No Fail has caught the player, which TA's own live accuracy never shows)
          accuracy: f
            ? (() => {
                const c = this.counted(run, slot.guid!, f);
                const whole = run.maxScore > 0 ? Math.min(1, c.score / run.maxScore) : Math.min(1, Math.max(0, f.accuracy));
                return c.failed && !run.doubleFails ? whole / 2 : whole;
              })()
            : rt
              ? taLiveAccuracy({ accuracy: rt.accuracy, withModifiers: rt.scoreWithModifiers, plain: rt.score, modifiers: run.options.modifiers, full: back(slot.guid) })
              : 0,
          combo: f ? 0 : (rt?.combo ?? 0),
          misses: f ? f.misses + f.badCuts : (rt?.notesMissed ?? 0) + (rt?.badCuts ?? 0),
          songPosition: f?.endTime ?? rt?.songPosition ?? elapsed,
          finished: !!f,
        };
      }),
    };
    await getPublisher().publish(TA_KEYS.live, JSON.stringify(message)).catch(() => {});
  }
}
