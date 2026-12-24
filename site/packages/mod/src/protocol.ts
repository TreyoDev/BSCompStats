import { z } from 'zod';

/**
 * What the mod and the server say to each other. The words are explained in
 * ../protocol/PROTOCOL.md; ../protocol/examples holds one of each message,
 * which the server, the PC mod and the Quest mod all have to read.
 *
 * The one idea behind it: the server sends the whole current state, every
 * time. Nothing depends on having seen an earlier message.
 */
export const PROTOCOL = 3;
/** The oldest protocol the server still speaks. 1 has no live picture and no replays, 2 nothing to look around in. */
export const OLDEST_PROTOCOL = 1;

const id = z.string().min(1).max(64);
// (the database takes no NUL in a text; numbers have to fit its columns)
const text = (max: number) => z.string().max(max).transform((s) => s.replaceAll('\0', ''));
const count = z.number().int().nonnegative().max(2_147_483_647);

/** Where one player is with a run. The first six are told by the game; "lost" is the server's own conclusion. */
export const PLAYER_STATES = ['waiting', 'downloading', 'loading', 'loaded', 'entering', 'ready', 'playing', 'finished', 'failed', 'left', 'lost'] as const;
export type PlayerState = (typeof PLAYER_STATES)[number];
/** Nothing more is expected of a player in one of these. */
export const FINAL_STATES: readonly PlayerState[] = ['finished', 'left', 'lost'];

export const RUN_PHASES = ['loading', 'entering', 'playing', 'done', 'stopped'] as const;
export type RunPhase = (typeof RUN_PHASES)[number];
export const OPEN_PHASES: RunPhase[] = ['loading', 'entering', 'playing'];

// ---------------------------------------------------------------- the game says

const hello = z.object({
  type: z.literal('hello'),
  protocol: z.number().int(),
  mod: z.object({ version: text(32), platform: z.enum(['pc', 'quest']), gameVersion: text(32) }),
  /** The game's own account, for organisers to see. Never used to match anyone. */
  account: z.object({ id: text(64), name: text(64) }).nullish(),
  /** The first connection since the game was started. Later ones are reconnects. */
  fresh: z.boolean(),
  /** The run the game is in right now: its song is loaded, held or playing. */
  runId: id.nullish(),
  /** Runs whose results are saved and will be sent. */
  unsent: z.array(id).max(50).default([]),
});

const linkNew = z.object({ type: z.literal('link.new') });
const linkResume = z.object({ type: z.literal('link.resume'), linkId: id, secret: text(100) });
/** "Use this game": this one takes over from the player's other game. */
const take = z.object({ type: z.literal('take') });
/** The player pressed "Not you?" and said yes. */
const unlink = z.object({ type: z.literal('unlink') });

const ping = z.object({ type: z.literal('ping'), t: z.number() });

const progress = z.object({
  type: z.literal('progress'),
  runId: id,
  state: z.enum(['downloading', 'loading', 'loaded', 'entering', 'ready', 'playing', 'failed', 'left']),
  /** 0..100, while downloading. */
  percent: z.number().min(0).max(100).nullish(),
  /** One plain sentence, with "failed". */
  error: text(300).nullish(),
});

/** The player's Ready button, while the map is loaded and nobody has started it. `site.can` has "ready" where the server knows it. */
const readyUp = z.object({ type: z.literal('ready'), runId: id, ready: z.boolean() });

const liveNumbers = {
  /** Seconds into the song. */
  songTime: z.number(),
  score: count,
  /** The most that could have been scored so far. */
  maxSoFar: count,
  combo: count,
  misses: count,
  /** 0..1 */
  health: z.number().nullish(),
  failed: z.boolean().default(false),
  paused: z.boolean().default(false),
};
/** Numbers while playing, a few times a second. Losing some does not matter. The picture is in ./play.ts. */
const live = z.object({ type: z.literal('live'), runId: id, ...liveNumbers });

const result = z.object({
  type: z.literal('result'),
  /** Made once by the game when the song ends and saved with it. */
  id: z.string().uuid(),
  runId: id,
  end: z.enum(['clear', 'fail', 'quit', 'stopped']),
  /** The map that was in memory. */
  hash: z.string().regex(/^[0-9a-f]{40}$/),
  /** Before any modifier: what the cuts were worth. */
  score: count,
  maxScore: count.positive(),
  /** What the results screen showed (half, when No Fail caught them). */
  shownScore: count,
  /** Energy ran out at some point, with No Fail on. */
  failed: z.boolean(),
  modifiers: z.array(text(8)).max(20).default([]),
  goodCuts: count,
  badCuts: count,
  misses: count,
  bombs: count.default(0),
  walls: count.default(0),
  maxCombo: count,
  pauses: count.default(0),
  /** Seconds into the song when it ended. */
  songTime: z.number().nonnegative(),
  /** Server time, in milliseconds. */
  startedAt: z.number().int(),
  endedAt: z.number().int(),
});
export type Result = z.infer<typeof result>;

/** What the player has open besides their own match. The server sends it as `page`, whole, and again when it changes. Null: nothing. */
const look = z.object({
  type: z.literal('look'),
  at: z.discriminatedUnion('page', [
    z.object({ page: z.literal('home') }),
    z.object({ page: z.literal('tournament'), id }),
    z.object({ page: z.literal('match'), id }),
  ]).nullable(),
});

/**
 * An organiser pressed something. Every one names what it saw when it was pressed, so one that comes late or twice does
 * nothing: a run, or how many picks and bans there were. Never sent again by itself after a lost connection.
 */
const act = z.object({ type: z.literal('act'), id: z.string().uuid(), matchId: id });
const doIt = z.discriminatedUnion('action', [
  /** Get a map into everyone's game; `restart` also when it was played. `mapId` is the pool map. */
  act.extend({ action: z.enum(['load', 'restart']), mapId: id }),
  /** `anyway`: without those who are not ready. */
  act.extend({ action: z.enum(['start', 'anyway', 'stop']), runId: id }),
  act.extend({ action: z.enum(['close', 'reopen']), mapId: id }),
  act.extend({ action: z.enum(['pick', 'ban']), mapId: id, after: count }),
  act.extend({ action: z.literal('undo'), after: count }),
]);
export type Act = z.infer<typeof doIt>;

const simple = z.discriminatedUnion('type', [hello, linkNew, linkResume, take, unlink, ping, progress, readyUp, live, result, look]);
export const fromGame = z.union([simple, doIt]);
/** Every kind there is, for the tests. */
export const GAME_TYPES = [...simple.options.map((o) => o.shape.type.value), 'act'] as const;
export type FromGame = z.infer<typeof fromGame>;
export type Hello = z.infer<typeof hello>;
export type Live = z.infer<typeof live>;
export type Progress = z.infer<typeof progress>;

// ---------------------------------------------------------------- the server says

/** A small square picture: GET /mod/pictures/<this>. Another picture has another id. Null: there is none. Not sent by older servers. */
const picture = z.string().regex(/^[0-9a-f]{32}$/).nullish();

const player = z.object({ id, name: z.string(), avatar: z.string().nullable(), picture });
const team = z.object({
  id,
  name: z.string(),
  /** "#rrggbb" */
  color: z.string(),
  color2: z.string(),
  /** A path on the site, or null. Games use `picture`. */
  logo: z.string().nullable(),
  picture,
  wins: z.number().int(),
  players: z.array(player),
});

const matchMap = z.object({
  /** The pool map's id: the same for the whole match. */
  id,
  hash: z.string(),
  /** "ExpertPlus", "Standard": the game's own names. */
  difficulty: z.string(),
  mode: z.string(),
  name: z.string(),
  artist: z.string().nullable(),
  mapper: z.string().nullable(),
  /** "Safe Bet (Expert+)" */
  label: z.string(),
  /** "Tech", "Speed"... as the organisers typed it. */
  category: z.string().nullable(),
  bpm: z.number(),
  /** Seconds. */
  duration: z.number(),
  status: z.enum(['open', 'picked', 'banned', 'tiebreaker']),
  /** Who picked or banned it. */
  teamId: z.string().nullable(),
  /** Its place in the match: 1 is played first. Null until it is to be played. */
  order: z.number().int().nullable(),
  /** Its scores are final, or it is a tie as they stand. */
  played: z.boolean(),
  winnerId: z.string().nullable(),
  /** team id -> player ids. A side that is not to be seen yet is left out. */
  lineups: z.record(z.array(z.string())),
  /** Counted scores so far. */
  scores: z.array(z.object({ playerId: id, teamId: id, accuracy: z.number() })),
  /** What counts as a perfect score on it, 0 to 1. Only where the match goes by points and there is one. Not sent by older servers. */
  perfectAcc: z.number().positive().optional(),
});

const run = z.object({
  id,
  /** The pool map. */
  mapId: id,
  hash: z.string(),
  difficulty: z.string(),
  mode: z.string(),
  attempt: z.number().int(),
  phase: z.enum(RUN_PHASES),
  /** Whether this player plays it. If not it is only there to look at. */
  mine: z.boolean(),
  /** The player's game should go into the song now, and hold it before the first note. */
  enter: z.boolean(),
  /** Server time in milliseconds when the song begins. Null: hold. Never changes once set. */
  startAt: z.number().int().nullable(),
  noFail: z.boolean(),
  players: z.array(
    z.object({
      id,
      name: z.string(),
      teamId: id,
      state: z.enum(PLAYER_STATES),
      online: z.boolean(),
      percent: z.number().nullable(),
      error: z.string().nullable(),
      /** An organiser started without them: nobody waits for this player any more. Not sent by older servers. */
      waived: z.boolean().optional(),
      /** They pressed Ready. Not sent by older servers. */
      readied: z.boolean().optional(),
    }),
  ),
  /** It starts by itself once everyone has pressed Ready. Not sent by older servers. */
  autoStart: z.boolean().optional(),
  /** What everyone is waiting for, ready to show: "Waiting for Will to load the map". Null when nothing. */
  waitingFor: z.string().nullable(),
});

export const ACTIONS = ['load', 'restart', 'start', 'anyway', 'stop', 'close', 'reopen', 'pick', 'ban', 'undo'] as const;

const matchShape = z.object({
  id,
  name: z.string(),
  state: z.enum(['SETUP', 'PICKBAN', 'PLAYING', 'COMPLETE']),
  /** Milliseconds, or null where no time is set. */
  scheduledAt: z.number().nullable(),
  teams: z.array(team).length(2),
  winnerId: z.string().nullable(),
  turn: z.object({ teamId: id, action: z.enum(['PICK', 'BAN']), waitingForMapId: z.string().nullable() }).nullable(),
  maps: z.array(matchMap),
  /**
   * What a map is decided on, to say who leads while it is played: PROTOCOL.md, "Who leads". Not sent by older servers: then scores are
   * added up, and a failed one is halved.
   */
  scoring: z.object({
    mode: z.enum(['ACCURACY', 'MATCH_POINTS']),
    /** A failed run counts as though it had not failed; else half. */
    doubleFails: z.boolean(),
    /** The match points curve. */
    padding: z.number(),
    slope: z.number(),
    perfectPoints: z.number(),
  }).optional(),
});

/** What can be pressed now: PROTOCOL.md, "Organisers" and "Captains". */
const manage = z.object({
  /** Picks and bans so far: goes back as `after`. */
  after: z.number().int(),
  can: z.array(z.object({ action: z.enum(ACTIONS), mapId: id.nullable(), runId: id.nullable(), label: z.string(), /** Ask first: a song would end, or a result go. */ sure: z.string().nullable() })).max(200),
});

const state = z.object({
  type: z.literal('state'),
  /** Goes up with every state sent on a connection. */
  rev: z.number().int(),
  you: z.object({ id, name: z.string(), avatar: z.string().nullable(), teamId: z.string().nullable(), teamName: z.string().nullable(), teamColor: z.string().nullable() }),
  /** False: another of the player's games is the one in use. */
  active: z.boolean(),
  event: z.object({ id, name: z.string() }).nullable(),
  match: matchShape.nullable(),
  run: run.nullable(),
  /** Runs an organiser stopped lately. A game still in one of these leaves the song. */
  stopped: z.array(id),
  /** The player is their team's captain and it is their turn: the picks or bans they may press. Left out else. */
  manage: manage.optional(),
});
export type State = z.infer<typeof state>;
export type StateRun = z.infer<typeof run>;

/** A match in a list. */
const card = z.object({
  id,
  name: z.string(),
  state: z.enum(['SETUP', 'PICKBAN', 'PLAYING', 'COMPLETE']),
  scheduledAt: z.number().nullable(),
  teams: z.array(team.pick({ id: true, name: true, color: true, color2: true, picture: true, wins: true })).length(2),
  winnerId: z.string().nullable(),
  /** A map of it is being played in the mod right now: there is something to watch. */
  live: z.boolean(),
  /** The player is on one of its teams. */
  mine: z.boolean(),
});
const tournament = z.object({
  id,
  name: z.string(),
  picture,
  /** Matches under way. */
  live: z.number().int(),
  matches: z.number().int(),
  /** The player is on a team in it. */
  mine: z.boolean(),
  /** This game may run its matches. */
  manage: z.boolean(),
  /** Its matches can be played with the mod. */
  playable: z.boolean(),
});
const page = z.discriminatedUnion('page', [
  /** `live`: matches being played now, anywhere the player may look. Theirs first in both. */
  z.object({ page: z.literal('home'), tournaments: z.array(tournament).max(100), live: z.array(card).max(20) }),
  /** Under way first, then to come, then over. */
  z.object({ page: z.literal('tournament'), tournament, matches: z.array(card).max(200) }),
  z.object({
    page: z.literal('match'),
    tournament: z.object({ id, name: z.string() }),
    match: matchShape.extend({
      maps: z.array(matchMap.extend({
        /** Whose play of it can be watched from beginning to end: GET /mod/plays/<matchMapId>/<player id>. Both left out when nobody's. */
        plays: z.array(id).min(1).optional(),
        /** The map as this match has it (`id` is the pool's). Only beside `plays`. */
        matchMapId: id.optional(),
      })),
    }),
    /** Its newest run that was not stopped, as in `state`; `mine` and `enter` are always false here. */
    run: run.nullable(),
    /** What this game may press now. Null: nothing, ever. `label` is ready to show. */
    manage: manage.nullable(),
  }),
  /** There is no such thing, or this game may not see it. */
  z.object({ page: z.literal('gone') }),
]);
export type Page = z.infer<typeof page>;
export type Card = z.infer<typeof card>;

export const fromServer = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'), protocol: z.number().int(), linked: z.boolean(), time: z.number().int(),
    /** Since 3. What the site calls itself, and what it has beyond playing: a mod shows only that. Left out: nothing. */
    site: z.object({ name: z.string().max(40), can: z.array(z.enum(['look', 'watch', 'manage', 'logs', 'beside', 'ready'])) }).optional(),
  }),
  /** The answer to `look`, now and at every change. */
  z.object({ type: z.literal('page'), at: look.shape.at.unwrap(), page }),
  /** The answer to `act`. `error` is ready to show. */
  z.object({ type: z.literal('done'), id: z.string().uuid(), ok: z.boolean(), error: z.string().nullable() }),
  z.object({ type: z.literal('update'), message: z.string() }),
  z.object({ type: z.literal('link.code'), linkId: id, secret: z.string(), code: z.string(), expiresAt: z.number().int() }),
  /** Somebody typed the code, but has no player: an organiser has to say who they are. */
  z.object({ type: z.literal('link.asked'), linkId: id, by: z.string() }),
  z.object({ type: z.literal('link.expired'), linkId: id }),
  z.object({ type: z.literal('linked'), key: z.string(), player: z.string() }),
  z.object({ type: z.literal('unlinked') }),
  z.object({ type: z.literal('pong'), t: z.number(), time: z.number() }),
  state,
  z.object({ type: z.literal('ack'), id: z.string().uuid(), counted: z.boolean(), reason: z.string().nullable() }),
  /** The live picture of this run: send it from batch `next` on. Null: it is not wanted. */
  z.object({ type: z.literal('live.send'), runId: id, next: z.number().int().nonnegative().nullable() }),
  /** Every batch before `next` has arrived. Nothing to send again. */
  z.object({ type: z.literal('live.have'), runId: id, next: z.number().int().nonnegative() }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type FromServer = z.infer<typeof fromServer>;

// ---------------------------------------------------------------- replays, over HTTP

export const MAX_REPLAY_BYTES = 32 * 1024 * 1024;

/** The answer to GET and PUT /mod/replays/<runId>. Only "kept" and "not-kept" are final. */
export const replayAnswer = z.discriminatedUnion('status', [
  /** GET only: send it. */
  z.object({ status: z.literal('wanted') }),
  /** The one the server has. */
  z.object({ status: z.literal('kept'), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ status: z.literal('not-kept'), reason: z.string() }),
  z.object({ status: z.literal('again'), reason: z.string() }),
]);
export type ReplayAnswer = z.infer<typeof replayAnswer>;

// ---------------------------------------------------------------- viewers: /mod/watch

export const fromViewer = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('watch'),
    matchId: id,
    /** What the viewer has already: `next` is the first batch it lacks. Left out: from the beginning. */
    have: z.array(z.object({ runId: id, playerId: id, next: z.number().int().nonnegative() })).max(50).default([]),
    /** False: only `watching` and `numbers`, no batches. Since 3. */
    picture: z.boolean().optional(),
  }),
  ping,
]);
export type FromViewer = z.infer<typeof fromViewer>;

export const toViewer = z.discriminatedUnion('type', [
  /** Which run to show. Sent at once and whenever any of it changes. */
  z.object({
    type: z.literal('watching'),
    matchId: id,
    run: run.pick({ id: true, mapId: true, hash: true, difficulty: true, mode: true, attempt: true, phase: true, startAt: true }).extend({
      players: z.array(z.object({ id, name: z.string(), teamId: id, state: z.enum(PLAYER_STATES), online: z.boolean() })),
    }).nullable(),
  }),
  /** Each player's newest `live`, about four times a second. */
  z.object({ type: z.literal('numbers'), at: z.number().int(), runId: id, players: z.array(z.object({ playerId: id, ...liveNumbers })) }),
  z.object({ type: z.literal('pong'), t: z.number(), time: z.number() }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type ToViewer = z.infer<typeof toViewer>;
