export * from './protocol.js';
export * from './play.js';
export * from './secrets.js';
export * from './links.js';
export * from './runs.js';
export * from './state.js';
export * from './steps.js';
export * from './next.js';
export * from './browse.js';
export * from './manage.js';
export * from './pictures.js';
export * from './replays.js';
export * from './plays.js';
export * from './logs.js';

/** Redis: something about the mod changed on the site, so the server should look again. */
export const MOD_CHANNEL = 'bscs:mod';
/** Redis: live numbers while a map is played in the mod; from the server. */
export const MOD_LIVE_CHANNEL = 'bscs:mod:live';
/** Redis: a hash of the devices connected right now, device id -> when it was last heard (ms). */
export const MOD_ONLINE_KEY = 'bscs:mod:online';
