/**
 * When a game that has joined the TA tournament can be put in a TA match.
 *
 * Joining the tournament and having the tournament room open are two moments in the PC plugin, a few tenths of a
 * second apart: it joins, then opens its room screen, and only that screen listens for "a match was made with you in
 * it". A match made in between is never noticed by that game. It still loads the map and plays the song when told to
 * (those go to the player directly), but it believes it is in no match: it sends no live scores and no result. Seen
 * 2026-12-20 with a real game (plugin 1.5.0): a map waiting for one missing player loaded 130 ms after that player
 * joined, 130 ms before their room opened, and their full, cleared run never reached the site.
 *
 * The room screen reports itself: on opening, the plugin subscribes to matches and then sets the player's play state
 * to "waiting for coordinator" (the Quest client sets the same state as soon as it has joined, and reads its match
 * from the tournament's state, so it has no such gap). So a player is ready for a match when their game says it is
 * waiting for a coordinator. A game that never says so (between songs the Quest client reports "in menu") is ready
 * once it has been in the tournament for ROOM_SETTLE_MS: by then any room screen has opened.
 */
import { User_PlayStates } from 'moons-ta-client';

/** Longer than the plugin needs to open its room after joining (0.3 s measured), short enough not to be noticed. */
export const ROOM_SETTLE_MS = 4_000;

/** When each connection (a user's guid) was seen joining. Connections that were already there when we connected are not in it. */
const joinedAt = new Map<string, number>();

export function noteJoined(guid: string, at = Date.now()): void {
  if (guid && !joinedAt.has(guid)) joinedAt.set(guid, at);
}
export function noteLeft(guid: string): void {
  joinedAt.delete(guid);
  matchGoneAt.delete(guid);
}
export function forgetJoins(): void {
  joinedAt.clear();
  matchGoneAt.clear();
}

/**
 * How long a game needs after a match it was in is deleted before it can take a new one.
 *
 * The plugin handles the deletion in two steps: it drops the match at once, and queues "back to waiting" on its
 * main thread, which sets its match to none again. A match made in between is taken and then wiped by that
 * queued step: the game plays the song with no match and reports nothing (seen 2026-12-20: Restart on a ready
 * map, 12 of 12 games; the map then only resolved on the live feed's last numbers, 12 s late).
 */
export const MATCH_GONE_SETTLE_MS = 2_500;
const matchGoneAt = new Map<string, number>();

/** A TA match these connections were in was just deleted. */
export function noteMatchGone(guids: readonly string[], at = Date.now()): void {
  for (const guid of guids) if (guid) matchGoneAt.set(guid, at);
}
/** Whether this game was taken out of a match so recently that it would lose a new one. */
export function leavingMatch(guid: string, now = Date.now()): boolean {
  const at = matchGoneAt.get(guid);
  if (at === undefined) return false;
  if (now - at >= MATCH_GONE_SETTLE_MS) {
    matchGoneAt.delete(guid);
    return false;
  }
  return true;
}

/** Whether this player's game is ready to notice a match made with it. */
export function inRoom(user: { guid: string; playState: number }, now = Date.now()): boolean {
  if (leavingMatch(user.guid, now)) return false;
  if (user.playState === User_PlayStates.WaitingForCoordinator) return true;
  const at = joinedAt.get(user.guid);
  return at === undefined || now - at >= ROOM_SETTLE_MS;
}

/** How long until the last of these is ready by time alone (0 when all are). */
export function settleIn(users: { guid: string; playState: number }[], now = Date.now()): number {
  let wait = 0;
  for (const u of users) {
    if (inRoom(u, now)) continue;
    wait = Math.max(wait, (joinedAt.get(u.guid) ?? 0) + ROOM_SETTLE_MS - now, (matchGoneAt.get(u.guid) ?? 0) + MATCH_GONE_SETTLE_MS - now);
  }
  return wait;
}
