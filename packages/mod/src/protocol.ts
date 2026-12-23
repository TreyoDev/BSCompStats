import { z } from 'zod';

/**
 * What the mod and the server say to each other. The words are explained in
 * ../protocol/PROTOCOL.md; ../protocol/examples holds one of each message,
 * which the server, the PC mod and the Quest mod all have to read.
 *
 * The one idea behind it: the server sends the whole current state, every
 * time. Nothing depends on having seen an earlier message.
 */
export const PROTOCOL = 2;
/** The oldest protocol the server still speaks. 1 has no live picture and no replays. */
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

export const fromGame = z.discriminatedUnion('type', [hello, linkNew, linkResume, take, unlink, ping, progress, live, result]);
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
    }),
  ),
  /** What everyone is waiting for, ready to show: "Waiting for Will to load the map". Null when nothing. */
  waitingFor: z.string().nullable(),
});

const state = z.object({
  type: z.literal('state'),
  /** Goes up with every state sent on a connection. */
  rev: z.number().int(),
  you: z.object({ id, name: z.string(), avatar: z.string().nullable(), teamId: z.string().nullable(), teamName: z.string().nullable(), teamColor: z.string().nullable() }),
  /** False: another of the player's games is the one in use. */
  active: z.boolean(),
  event: z.object({ id, name: z.string() }).nullable(),
  match: z
    .object({
      id,
      name: z.string(),
      state: z.enum(['SETUP', 'PICKBAN', 'PLAYING', 'COMPLETE']),
      /** Milliseconds, or null where no time is set. */
      scheduledAt: z.number().nullable(),
      teams: z.array(team).length(2),
      winnerId: z.string().nullable(),
      turn: z.object({ teamId: id, action: z.enum(['PICK', 'BAN']), waitingForMapId: z.string().nullable() }).nullable(),
      maps: z.array(matchMap),
    })
    .nullable(),
  run: run.nullable(),
  /** Runs an organiser stopped lately. A game still in one of these leaves the song. */
  stopped: z.array(id),
});
export type State = z.infer<typeof state>;
export type StateRun = z.infer<typeof run>;

export const fromServer = z.discriminatedUnion('type', [
  z.object({ type: z.literal('welcome'), protocol: z.number().int(), linked: z.boolean(), time: z.number().int() }),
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
