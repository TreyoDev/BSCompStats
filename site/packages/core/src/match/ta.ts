import { z } from 'zod';

/**
 * TournamentAssistant (TA) mode.
 *
 * On match night an organiser loads a map for the players in its lineups, and
 * once they are all in their headsets with it loaded, starts the song for all
 * of them at the same moment. The worker holds the connection to TA (see
 * TaLink): it sees the request, does the TA side, and writes down how it is
 * going - which is what is checked here. That report is shown to everyone
 * watching the match, so it is held to a fixed shape and size.
 *
 * A start goes: waiting (a lineup player is not connected to TA yet) ->
 * loading (their games are fetching the map) -> ready (all loaded; waiting
 * for "Start song") -> playing -> finished. `error` ends it early; a restart
 * begins again.
 */

export const TA_PHASES = ['waiting', 'loading', 'ready', 'playing', 'finished', 'error'] as const;
export type TaPhase = (typeof TA_PHASES)[number];

/**
 * One player in a start: `missing` is not connected to TA, `failed` could not
 * load the map or failed the song, `quit` left the song before it ended.
 */
export const TA_PLAYER_STATES = ['loading', 'ready', 'playing', 'finished', 'failed', 'quit', 'missing'] as const;
export type TaPlayerState = (typeof TA_PLAYER_STATES)[number];

/** A map is played by two lineups; this is generous for any format and still small. */
export const TA_MAX_PLAYERS = 32;
export const TA_MAX_MESSAGE = 500;

const isoDate = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'must be an ISO date, e.g. 2026-10-29T19:30:00Z');

export const taStatusSchema = z
  .object({
    phase: z.enum(TA_PHASES),
    message: z.string().max(TA_MAX_MESSAGE).optional(),
    players: z
      .array(
        z
          .object({
            playerId: z.string().min(1).max(64),
            state: z.enum(TA_PLAYER_STATES),
            score: z.number().int().min(0).max(100_000_000).optional(),
            accuracy: z.number().min(0).max(1).optional(),
          })
          .strict(),
      )
      .max(TA_MAX_PLAYERS)
      .optional(),
    startedAt: isoDate.optional(),
    /**
     * Lineup players (their ids) whose game has already been started on this map on its current TA connection: it
     * would probably drop straight back out of the song. While any are listed, starting the song has to be asked for
     * with `anyway`.
     */
    replaying: z.array(z.string().min(1).max(64)).max(TA_MAX_PLAYERS).optional(),
  })
  .strict();

/** What the bridge reports, as it arrives. */
export type TaStatusInput = z.infer<typeof taStatusSchema>;

/** What is stored and shown: the report, plus when the site received it. */
export interface TaStatus extends TaStatusInput {
  /** Server time the report arrived, ISO. */
  reportedAt: string;
}

/**
 * Check a bridge's report. Answers the status to store, or a message naming
 * the first thing wrong with it - the bridge's author is the one reading it.
 */
export function parseTaStatus(input: unknown, now: Date = new Date()): { status: TaStatus } | { error: string } {
  const parsed = taStatusSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const where = issue.path.length ? `status.${issue.path.join('.')}` : 'status';
    return { error: `${where}: ${issue.message}` };
  }
  const ids = (parsed.data.players ?? []).map((p) => p.playerId);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) return { error: `status.players: ${twice} is listed twice.` };
  return {
    status: {
      ...parsed.data,
      ...(parsed.data.startedAt ? { startedAt: new Date(parsed.data.startedAt).toISOString() } : {}),
      reportedAt: now.toISOString(),
    },
  };
}

/** A stored status read back, or null if it is not one (never written, or written by something else). */
export function readTaStatus(stored: unknown): TaStatus | null {
  if (!stored || typeof stored !== 'object') return null;
  const { reportedAt, ...rest } = stored as Record<string, unknown>;
  const parsed = taStatusSchema.safeParse(rest);
  if (!parsed.success || typeof reportedAt !== 'string') return null;
  return { ...parsed.data, reportedAt };
}

/**
 * The map to play next: the first one whose scores are still open, in playing
 * order - every other map by its slot, then the tiebreaker.
 */
export function nextMapToPlay<T extends { order: number; isTiebreaker: boolean; scoresClosed: boolean }>(
  maps: readonly T[],
): T | null {
  const inOrder = [...maps].sort(
    (a, b) => Number(a.isTiebreaker) - Number(b.isTiebreaker) || a.order - b.order,
  );
  return inOrder.find((m) => !m.scoresClosed) ?? null;
}

// ---------------------------------------------------------------------------
//  The TA link: settings, and what the worker sees
// ---------------------------------------------------------------------------

/** TA's public server, the one the game plugin lists by default. */
export const TA_DEFAULT_HOST = 'server.tournamentassistant.net';
export const TA_DEFAULT_PORT = 8676;

/** How songs are started in TA for a tournament. */
export interface TaOptions {
  /** Players cannot fail: the song plays to the end whatever their energy. TA's own "Disable Fail". */
  disableFail: boolean;
  /** Players cannot pause. */
  disablePause: boolean;
  /** Show TA's in-game scoreboard of the other players in the match. */
  showScoreboard: boolean;
  /**
   * A song that ran cleanly closes its own map: every lineup player's score came from TA, so there is nothing for
   * an organiser to check first. Any other ending (someone left the song, or dropped off TA) leaves the map open.
   * An organiser can always reopen a closed map.
   */
  autoClose: boolean;
  /** Beat Saber's own modifiers, applied to every song started from the site (TA's names, see TA_MODIFIERS). */
  modifiers: TaModifier[];
  /** Scores from these songs are not submitted to ScoreSaber. */
  disableScoresaberSubmission: boolean;
  /** Players' custom notes are switched off, so the stream sees the normal ones. */
  disableCustomNotesOnStream: boolean;
}

/** The gameplay modifiers TA can start a song with, as TA names them, in the order its own app lists them. */
export const TA_MODIFIERS = [
  'NoFail', 'GhostNotes', 'DisappearingArrows', 'NoBombs', 'NoObstacles', 'NoArrows', 'FastSong', 'SuperFastSong', 'FastNotes',
  'SlowSong', 'InstaFail', 'FailOnClash', 'BatteryEnergy', 'ProMode', 'ZenMode', 'SmallCubes', 'StrictAngles',
] as const;
export type TaModifier = (typeof TA_MODIFIERS)[number];
export const TA_MODIFIER_LABELS: Record<TaModifier, string> = {
  NoFail: 'No Fail', GhostNotes: 'Ghost Notes', DisappearingArrows: 'Disappearing Arrows', NoBombs: 'No Bombs', NoObstacles: 'No Walls',
  NoArrows: 'No Arrows', FastSong: 'Faster Song', SuperFastSong: 'Super Fast Song', FastNotes: 'Fast Notes', SlowSong: 'Slower Song',
  InstaFail: 'One Life', FailOnClash: 'Fail on Saber Clash', BatteryEnergy: 'Four Lives', ProMode: 'Pro Mode', ZenMode: 'Zen Mode',
  SmallCubes: 'Small Notes', StrictAngles: 'Strict Angles',
};
/** Modifiers that cannot be on together: only the first of each group that is set is kept. */
const TA_MODIFIER_GROUPS: TaModifier[][] = [
  ['FastSong', 'SuperFastSong', 'SlowSong'],
  ['NoFail', 'InstaFail', 'BatteryEnergy'],
  ['GhostNotes', 'DisappearingArrows'],
];
export function cleanTaModifiers(raw: unknown): TaModifier[] {
  const asked = new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
  const kept = TA_MODIFIERS.filter((m) => asked.has(m));
  return kept.filter((m) => {
    const group = TA_MODIFIER_GROUPS.find((g) => g.includes(m));
    return !group || kept.find((k) => group.includes(k)) === m;
  });
}

/** What Beat Saber's score-changing modifiers multiply a score by, No Fail's own halving left out. */
const TA_MODIFIER_WEIGHTS: Partial<Record<TaModifier, number>> = {
  NoBombs: -0.1, NoObstacles: -0.05, NoArrows: -0.3, SlowSong: -0.3, GhostNotes: 0.11, DisappearingArrows: 0.07, FastSong: 0.08, SuperFastSong: 0.1,
};
export function taModifierMultiplier(modifiers: readonly TaModifier[]): number {
  return Math.max(0, modifiers.reduce((total, m) => total + (TA_MODIFIER_WEIGHTS[m] ?? 0), 1));
}

/**
 * The No Fail modifier is really on in the game: asked for, and not replaced by TA's own "cannot fail" (which
 * keeps a dead player playing at their whole score and reports them as failed at the end).
 */
export function taNoFailModifier(options: Pick<TaOptions, 'disableFail' | 'modifiers'>): boolean {
  return !options.disableFail && options.modifiers.includes('NoFail');
}

/**
 * No Fail has kicked in: the score with modifiers sits at half of what the modifiers alone make of the plain one.
 * `plain` is the score before modifiers (TA's live feed carries both).
 */
export function taHalvedByNoFail(options: Pick<TaOptions, 'disableFail' | 'modifiers'>, withModifiers: number, plain: number): boolean {
  if (!taNoFailModifier(options) || plain <= 0) return false;
  return withModifiers < plain * taModifierMultiplier(options.modifiers) * 0.75;
}

/**
 * A live accuracy as the run will count. TA's live accuracy is the score against the most it could be so far, and
 * the game halves BOTH once the No Fail modifier has kicked in: a player who died still reads 55 % live, and their
 * run then counts 27.5 % (seen 2026-12-19: the overlay had the other side winning a map the site gave to this one).
 * `withModifiers`/`plain`: the feed's two scores. `full`: the match counts a death in full (and the site knows of
 * the death), so nothing is taken off.
 */
export function taLiveAccuracy(input: { accuracy: number; withModifiers: number; plain: number; modifiers: readonly TaModifier[]; full: boolean }): number {
  const acc = Math.min(1, Math.max(0, input.accuracy));
  if (input.full || !input.modifiers.includes('NoFail') || input.plain <= 0) return acc;
  return input.withModifiers < input.plain * taModifierMultiplier(input.modifiers) * 0.75 ? acc / 2 : acc;
}

/**
 * What a result from TA is recorded as. TA sends the score the results screen shows: halved once the No Fail
 * modifier has kicked in, whole when TA's "cannot fail" carried a dead player to the end. Either way a death is
 * stored like every other source stores one: at the whole score, flagged as a fail, for the match's scoring to
 * count in full or halved.
 */
export function taCountedScore(input: { shown: number; halved: boolean; reportedFailed: boolean; maxScore: number }): { score: number; failed: boolean } {
  const shown = Math.max(0, Math.round(input.shown));
  if (!input.halved) return { score: shown, failed: input.reportedFailed };
  return { score: input.maxScore > 0 ? Math.min(input.maxScore, shown * 2) : shown * 2, failed: true };
}

/**
 * A game that played the song to its end but never sent its result (seen 2026-12-19 on TA 1.5.0: both players sat
 * stuck in the finished map and no result came, so the site entered nothing). The live feed's last numbers are then
 * the player's score. The feed stops at the map's last note, which can be well before the end of the audio (Bad
 * Apple!!, 2026-12-19: last update at 288.6 of 298 s, and the first rule here, "within 8 s of the end", entered
 * nothing). So:
 *  - a player still connected to TA when the wait ran out, who sent no result at all: their game was in the song to
 *    the end (one that leaves a song early says so, as a quit). The feed counts from `LIVE_STUCK_SHARE` of the map on.
 *  - a player gone from TA: only a feed from the last `LIVE_END_SECONDS` (their game may have died mid-song).
 * `songPosition`: song seconds of the last live update.
 */
export const LIVE_END_SECONDS = 30;
export const LIVE_STUCK_SHARE = 0.6;
export function taLiveReachedEnd(input: { songPosition: number; duration: number; stillConnected?: boolean }): boolean {
  if (!(input.duration > 0) || !Number.isFinite(input.songPosition)) return false;
  if (input.songPosition >= input.duration - LIVE_END_SECONDS) return true;
  return input.stillConnected === true && input.songPosition >= input.duration * LIVE_STUCK_SHARE;
}

/**
 * A game that left the song the moment it started: the result came in within a few seconds of the start and from
 * (almost) the very beginning of the song, and is not a pass. That is how a game started again on a map it already
 * played since it opened TournamentAssistant behaves (Treyo inbox #15: "played a song in a match, then played it
 * again in another match, TA crashes"; seen 2026-11-13 on Quest): it goes into the song and straight back out. It is
 * not a player choosing to quit, and the cure is on their side: close and reopen TournamentAssistant, then restart.
 *
 * `passed`: TA said the song was cleared. `endTime`: song seconds the run ended at. `startedAt`/`at`: when the song
 * was started and when the result arrived (ms). A run with no known start is never called a drop-out.
 */
export const TA_DROP_OUT_SONG_S = 2;
export const TA_DROP_OUT_WALL_MS = 15_000;
export function taDroppedStraightOut(input: { passed: boolean; endTime: number; startedAt: number | null | undefined; at: number }): boolean {
  if (input.passed || !input.startedAt) return false;
  if (!(input.at >= input.startedAt) || input.at - input.startedAt > TA_DROP_OUT_WALL_MS) return false;
  return Number.isFinite(input.endTime) && input.endTime < TA_DROP_OUT_SONG_S;
}

export const DEFAULT_TA_OPTIONS: TaOptions = { disableFail: true, disablePause: false, showScoreboard: false, autoClose: true, modifiers: [], disableScoresaberSubmission: false, disableCustomNotesOnStream: false };

/** Stored options read back; anything missing or odd falls to the default. */
export function parseTaOptions(stored: unknown): TaOptions {
  const o = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  type Flag = 'disableFail' | 'disablePause' | 'showScoreboard' | 'autoClose' | 'disableScoresaberSubmission' | 'disableCustomNotesOnStream';
  const flag = (key: Flag) => (typeof o[key] === 'boolean' ? (o[key] as boolean) : DEFAULT_TA_OPTIONS[key]);
  return {
    disableFail: flag('disableFail'), disablePause: flag('disablePause'), showScoreboard: flag('showScoreboard'), autoClose: flag('autoClose'),
    modifiers: cleanTaModifiers(o.modifiers),
    disableScoresaberSubmission: flag('disableScoresaberSubmission'), disableCustomNotesOnStream: flag('disableCustomNotesOnStream'),
  };
}

/** Where the worker's connection to TA stands. */
export const TA_LINK_PHASES = [
  /** Switched off, or no worker is running. */
  'off',
  'connecting',
  /** Connected, but TA wants a sign-in: `authUrl` is where to do it. */
  'signIn',
  /** Signed in; no TA tournament chosen yet. */
  'noTournament',
  /** Signed in and in the tournament: maps can be started. */
  'ready',
  'error',
] as const;
export type TaLinkPhase = (typeof TA_LINK_PHASES)[number];

/**
 * The patched TournamentAssistant build a game runs, from its mod list: the patched plugin and mod add
 * "TA-MSU/<build>" to it. Null for the stock plugin (and for builds from before the label).
 */
export const TA_PATCHED_MOD_PREFIX = 'TA-MSU/';
export function taPatchedBuild(mods: readonly string[] | null | undefined): string | null {
  const mod = mods?.find((m) => m.startsWith(TA_PATCHED_MOD_PREFIX));
  return mod ? mod.slice(TA_PATCHED_MOD_PREFIX.length).trim() || null : null;
}

/** Someone connected to the TA tournament. */
export interface TaUser {
  guid: string;
  name: string;
  /** Steam, Oculus or Quest id; empty for coordinators and overlays. */
  platformId: string;
  kind: 'player' | 'coordinator';
  /** What TA says they are doing. */
  playState: 'menu' | 'waiting' | 'inGame';
  downloadState: 'none' | 'downloading' | 'downloaded' | 'error';
  /** The mods their game reports, where TA collects them. */
  mods: string[];
  /** The patched TournamentAssistant build their game runs (see `taPatchedBuild`); absent on the stock plugin. */
  build?: string;
  /** The roster player this is, where one matches (TA id, else BeatLeader id, else name). */
  playerId: string | null;
  isMock: boolean;
  /**
   * The maps (level ids, lower case) this game has been started on since the player opened TournamentAssistant:
   * started on one of them again it would probably drop straight out of the song, until the player closes and
   * reopens TournamentAssistant in game (which makes them a new connection, with nothing played).
   */
  played?: string[];
}

export interface TaTournamentSummary {
  guid: string;
  name: string;
  /** How many people are connected to it right now. */
  users: number;
}

/**
 * Everything the worker knows about a tournament's TA link right now. Kept in
 * Redis and replaced whole on every change; gone when the worker is.
 */
export interface TaLinkState {
  tournamentId: string;
  phase: TaLinkPhase;
  /** Plain words for `error`, or a note for the other phases. */
  message: string | null;
  host: string;
  port: number;
  /** Who the worker is signed in as, where it is. */
  signedInAs: string | null;
  /** Discord sign-in address while `phase` is signIn (TA's own OAuth page). */
  authUrl: string | null;
  /** The TA tournaments this sign-in can see, to choose from. */
  tournaments: TaTournamentSummary[];
  /** The chosen TA tournament, once joined. */
  tournament: (TaTournamentSummary & {
    replayStreaming: boolean;
    allowMockClients: boolean;
    /**
     * Only people with a role in the TA tournament see it in game (TA's "allow unauthorized view" switched off).
     * The site then keeps the roster in TA as players, by the id TA knows each of them by.
     */
    playersOnly: boolean;
    /** The rest of TA's own tournament settings, as its coordinator app shows them. */
    showTournamentButton: boolean;
    showQualifierButton: boolean;
    enableTeams: boolean;
    enablePools: boolean;
    replayRecording: boolean;
    /** How long TA keeps recorded replays: '30d' | '90d' | '1y' | '3y'. */
    replayRetention: TaReplayRetention;
    /** Mods players may not have installed, by name. */
    bannedMods: string[];
    scoreUpdateFrequency: number;
    /** Permissions this sign-in holds in it, as TA names them. */
    permissions: string[];
    /** Where the picture shown beside it in the game's tournament list is served; null when it has none. */
    image: string | null;
  }) | null;
  users: TaUser[];
  /** The free room: a song loaded for any connected players, outside the site's matches. Null when there is none. */
  room: TaRoom | null;
  /** Unix ms the worker wrote this. */
  at: number;
}

/** Redis names shared by the web app and the worker. */
export const TA_KEYS = {
  /** GET: a TaLinkState as JSON. Expires by itself if the worker stops. */
  state: (tournamentId: string) => `bscs:ta:state:${tournamentId}`,
  /** PUBLISH: a TaCommand as JSON, from the web app to the worker. */
  commands: 'bscs:ta:cmd',
  /** GET: the worker's answer to command `id`, a TaReply as JSON. Short-lived. */
  reply: (id: string) => `bscs:ta:reply:${id}`,
  /** PUBLISH: a TaLive as JSON, while a map is being played. */
  live: 'bscs:ta:live',
} as const;

/** How long a link state stays readable without the worker refreshing it. */
export const TA_STATE_TTL_SECONDS = 45;

/** What the web app can ask the worker to do. Each carries the tournament it is about. */
export type TaCommand = { id: string; tournamentId: string } & (
  /** Settings or a match changed: look again now rather than at the next tick. */
  | { type: 'poke' }
  /** Drop the connection and sign in afresh (after the address or token changed). */
  | { type: 'reconnect' }
  /** A person signed in through TA's Discord page; trade their short-lived token for a bot token of our own. */
  | { type: 'adoptToken'; token: string }
  /** Join this TA tournament, giving our bot the rights it needs if the signed-in person can. */
  | { type: 'chooseTournament'; guid: string }
  | { type: 'createTournament'; name: string }
  | { type: 'setReplayStreaming'; on: boolean }
  | { type: 'setAllowMockClients'; on: boolean }
  /** Hide the TA tournament from everyone but its players and staff (and give TA the roster), or open it again. */
  | { type: 'setPlayersOnly'; on: boolean }
  /** Bring TA's list of players in step with the roster now. Answers with { added, removed, players }. */
  | { type: 'syncPlayers' }
  | { type: 'setScoreUpdateFrequency'; frames: number }
  /** One of TA's own tournament settings. */
  | { type: 'setTournamentSetting'; setting: TaTournamentSetting }
  /** Delete the TA tournament from TA for good (TA's "End Tournament"). */
  | { type: 'deleteTournament' }
  /** A change to these players' games right now (TA users, by guid): swap colours or hands, or hide one colour's notes. */
  | { type: 'playerCommand'; command: TaPlayerCommand; guids: string[] }
  /** Send these TA users (by guid) back to the menu. */
  | { type: 'returnToMenu'; guids: string[] }
  | { type: 'listAuthorizedUsers' }
  | { type: 'addAuthorizedUser'; discordId: string; role: 'admin' | 'coordinator' | 'player' | 'view_only' }
  | { type: 'removeAuthorizedUser'; discordId: string }
  /** The TA tournament's picture: a stored upload of this tournament (PNG, JPEG or GIF), or null to take it off. */
  | { type: 'setImage'; uploadId: string | null }
  /** Free room: load a BeatSaver map (key or hash) for these connected players. */
  | { type: 'roomLoad'; guids: string[]; song: string; difficulty: TaDifficulty; characteristic: string }
  /** `anyway`: also when a player has already played the map on this TA connection. */
  | { type: 'roomPlay'; anyway?: boolean }
  /** Free room: pull the players out and close it. */
  | { type: 'roomEnd' }
  /** Replays TA recorded for the tournament, newest first; answers with a TaReplayPage. */
  | { type: 'listReplays'; page: number }
  /** Where one recorded replay downloads from; answers with { url, fileName }. */
  | { type: 'replayFile'; guid: string }
  | { type: 'deleteReplay'; guid: string }
);

export const TA_DIFFICULTIES = ['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus'] as const;
export type TaDifficulty = (typeof TA_DIFFICULTIES)[number];
export const TA_DIFFICULTY_LABELS: Record<TaDifficulty, string> = { Easy: 'Easy', Normal: 'Normal', Hard: 'Hard', Expert: 'Expert', ExpertPlus: 'Expert+' };

/** A BeatSaver map as typed: its key ("2f4a1", "!bsr 2f4a1", a beatsaver.com link) or its 40-character hash. */
export function parseSongRef(raw: string): { key: string } | { hash: string } | null {
  const text = raw.trim();
  const hash = /^(?:custom_level_)?([0-9a-f]{40})$/i.exec(text);
  if (hash) return { hash: hash[1]!.toUpperCase() };
  const key = /^(?:!bsr\s+|(?:https?:\/\/)?(?:www\.)?(?:beatsaver\.com\/maps\/|bsaber\.com\/songs\/))?([0-9a-f]{1,8})\/?$/i.exec(text);
  return key ? { key: key[1]!.toLowerCase() } : null;
}

export const TA_ROOM_PHASES = ['loading', 'ready', 'playing', 'finished', 'error'] as const;
export interface TaRoomPlayer {
  guid: string;
  name: string;
  state: TaPlayerState;
  score: number;
  /** 0 to 1, of the whole map once finished, of the notes reached while playing. */
  accuracy: number;
  misses: number;
  /** They died: the score is the whole one (doubled back if the No Fail modifier halved it). */
  failed: boolean;
}
export interface TaRoom {
  phase: (typeof TA_ROOM_PHASES)[number];
  message: string | null;
  song: { key: string | null; hash: string; name: string; mapper: string; difficulty: TaDifficulty; characteristic: string; duration: number };
  players: TaRoomPlayer[];
  /** Names of the players whose game already played this map on its TA connection: starting needs `anyway`. */
  replaying?: string[];
  /** When the song was started, ms; 0 before. */
  startedAt: number;
}

export interface TaReplay {
  guid: string;
  playerName: string;
  platformId: string;
  mapHash: string;
  characteristic: string;
  difficulty: number;
  /** ms since 1970 */
  recordedAt: number;
  expiresAt: number;
  size: number;
  fileName: string;
}
export interface TaReplayPage {
  replays: TaReplay[];
  total: number;
  page: number;
  pageSize: number;
  /** False when the TA server keeps no replays (it has no replay storage set up). */
  storage: boolean;
}
export const TA_REPLAY_RETENTIONS = ['30d', '90d', '1y', '3y'] as const;
export type TaReplayRetention = (typeof TA_REPLAY_RETENTIONS)[number];
export type TaTournamentSetting =
  | { key: 'name'; value: string }
  | { key: 'bannedMods'; value: string[] }
  | { key: 'showTournamentButton' | 'showQualifierButton' | 'enableTeams' | 'enablePools' | 'replayRecording'; value: boolean }
  | { key: 'replayRetention'; value: TaReplayRetention };
export const TA_PLAYER_COMMANDS = ['flipColors', 'flipHands', 'disableBlueNotes', 'disableRedNotes'] as const;
export type TaPlayerCommand = (typeof TA_PLAYER_COMMANDS)[number];

/** A TaCommand without the fields the sender fills in for every command. */
export type TaCommandBody = TaCommand extends infer C ? (C extends unknown ? Omit<C, 'id' | 'tournamentId'> : never) : never;

export type TaReply = { ok: true; data?: unknown } | { ok: false; error: string };

/** Someone allowed into a TA tournament without being a player: an admin, a coordinator, a bot. */
export interface TaAuthorizedUser {
  discordId: string;
  name: string;
  avatar: string | null;
  roles: string[];
}

/** One player's numbers while a song runs. */
export interface TaLivePlayer {
  playerId: string;
  teamId: string;
  /** Position in the team's lineup, 0-based. */
  slot: number;
  /** The id TA streams their live replay under. */
  platformId: string;
  score: number;
  /** 0..1, of the notes so far. */
  accuracy: number;
  combo: number;
  misses: number;
  /** Seconds into the song. */
  songPosition: number;
  finished: boolean;
}

/** A song being played, a few times a second. `phase: 'over'` once: it has stopped (finished or cancelled). */
export interface TaLive {
  matchId: string;
  matchMapId: string;
  phase: 'playing' | 'over';
  /** Unix ms the song was started for everyone. */
  startedAt: number;
  players: TaLivePlayer[];
  at: number;
}

/**
 * Why a map did not load for everyone: the players whose game answered that it could not get the map (a failed
 * download, said at once) apart from the ones whose game never answered before the load timed out.
 */
export function taLoadFailureMessage(failed: readonly (string | { name: string; why?: string | undefined })[], silent: readonly string[]): string {
  const all = failed.map((f) => (typeof f === 'string' ? { name: f, why: undefined } : f));
  const names = (of: readonly { name: string }[]) => of.map((f) => f.name).join(', ');
  // The PC plugin refuses a map while its player is in a song ("You cannot have a player download a map while they're playing").
  const inSong = all.filter((f) => /while .*playing/i.test(f.why ?? ''));
  const other = all.filter((f) => !inSong.includes(f));
  const parts = [
    inSong.length ? `${names(inSong)}: still in a song, and a game cannot take a map until it is back in the menu.` : '',
    other.length ? `${names(other)}: their game could not download it.` : '',
    silent.length ? `${silent.join(', ')}: their game did not fetch it in time.` : '',
  ].filter(Boolean);
  return `Could not load the map. ${parts.join(' ')} Press Restart to try again.`;
}
