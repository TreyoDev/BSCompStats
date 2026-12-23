import type { TAClient } from 'moons-ta-client';
import { log } from '../log.js';

/**
 * Before a TA match is made for `players`: take down any match that still holds one of them and whose coordinator is
 * no longer connected.
 *
 * A worker that dies (a crash, a kill, the machine going down) cannot delete the TA match it made, and TA keeps it,
 * led by a connection that is gone. Its players are then in two matches at once, and the scores of every later song
 * went nowhere: the site sat on "playing" for the map's full length and ended with "No score came from…" for all of
 * them, until each player reconnected (seen 2026-12-18 with a killed worker, three times of three). A match led by
 * someone who IS connected (a human coordinator in TA's own app) is theirs and is left alone.
 */
export async function dropLeftoverMatches(ta: TAClient, tournament: string, players: readonly string[], slug: string): Promise<number> {
  let removed = 0;
  try {
    const self = ta.stateManager.getSelfGuid();
    const here = new Set((ta.stateManager.getUsers(tournament) ?? []).map((u) => u.guid));
    for (const m of ta.stateManager.getMatches(tournament) ?? []) {
      if (m.leader === self || here.has(m.leader)) continue;
      if (!m.associatedUsers.some((g) => players.includes(g))) continue;
      log.warn(`ta[${slug}]: a TA match left behind by a coordinator that is gone still held these players: removed`);
      await ta.deleteMatch(tournament, m.guid).catch(() => {});
      removed++;
    }
  } catch (err) {
    log.warn(`ta[${slug}]: could not look for left-behind TA matches`, err);
  }
  return removed;
}
