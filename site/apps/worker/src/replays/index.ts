import { config } from '../config.js';
import { log } from '../log.js';
import { fillFromBeatLeader } from './beatleader.js';
import { removeDeleted } from './store.js';

/** Upkeep of the kept replays: files a site admin deleted, and runs TournamentAssistant left without one. */
const EVERY_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let running = false;

export function startReplays(): void {
  if (!config.REPLAY_DIR) {
    log.info('replays: REPLAY_DIR is not set, so none are kept');
    return;
  }
  log.info(`replays: kept in ${config.REPLAY_DIR}, for the tournaments a site admin allowed it for`);
  timer = setInterval(() => void upkeep(), EVERY_MS);
  void upkeep();
}

export function stopReplays(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

async function upkeep(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const removed = await removeDeleted();
    if (removed) log.info(`replays: removed ${removed} deleted file(s)`);
    if (config.ENABLE_SCORE_SYNC) await fillFromBeatLeader();
  } catch (err) {
    log.error('replays: upkeep failed', err);
  } finally {
    running = false;
  }
}
