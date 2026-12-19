/**
 * Which maps each connected game has been started on, by its TA connection (a user's guid: new every time the player
 * opens TA in game). Shared by match starts (runs.ts) and the free room (room.ts).
 *
 * A game that is started on a map it has already played on the same TA connection goes into the song and straight
 * back out (seen 2026-11-13, a Quest player on TA 1.4.0, twice in a row). Closing and reopening TA in game clears it,
 * and gives the player a new guid, so what is kept here goes stale exactly when the problem does.
 *
 * The site holds such a start back (the Start button asks staff to have the player reconnect, and offers "Start
 * anyway"): the fault is in the game's TA plugin, which is not ours to fix, and has been seen once, so staff keep the
 * last word. What is kept survives a worker restart (index.ts gives it a store): the games stay connected to TA
 * through one, with the same guids.
 */
const playedOn = new Map<string, Set<string>>();

/** Where the marks are kept besides memory, so a restarted worker still knows them. Failures only lose that. */
export interface PlayedStore {
  load(): Promise<[guid: string, levelIds: string[]][]>;
  add(guid: string, levelId: string): Promise<void>;
}
let store: PlayedStore | null = null;
/** Read what an earlier worker kept, and keep writing there. */
export async function restorePlayed(from: PlayedStore): Promise<number> {
  store = from;
  let n = 0;
  for (const [guid, levelIds] of await from.load()) for (const id of levelIds) { mark(guid, id); n++; }
  return n;
}
function mark(guid: string, levelId: string): boolean {
  const set = playedOn.get(guid) ?? new Set<string>();
  if (set.has(levelId)) return false;
  set.add(levelId);
  playedOn.set(guid, set);
  return true;
}
// one level id whatever the case of its hash: TA's are upper case, a pasted hash may not be
const norm = (levelId: string) => levelId.toLowerCase();

export function markPlayed(guids: readonly string[], levelId: string): void {
  for (const guid of guids) {
    if (guid && mark(guid, norm(levelId)) && store) void store.add(guid, norm(levelId)).catch(() => {});
  }
}
/** The level ids (lower case) a connection has been started on: published with the connected players. */
export const playedBy = (guid: string): string[] => [...(playedOn.get(guid) ?? [])].sort();
export const playedBefore = (guid: string | null, levelId: string): boolean => !!guid && !!playedOn.get(guid)?.has(norm(levelId));
/** The players (of those given) whose game would be started on a map it has already played on this connection. */
export function replaying<T extends { guid: string | null }>(players: readonly T[], levelId: string): T[] {
  return players.filter((p) => playedBefore(p.guid, levelId));
}
/** What staff are told about players who would be started on a map again; null when there are none. */
export function replayWarning(names: readonly string[]): string | null {
  if (!names.length) return null;
  const one = names.length === 1;
  return `${names.join(', ')} already played this map since opening TournamentAssistant: ${one ? 'that game' : 'those games'} will probably drop straight back out of the song. Have ${one ? 'them' : 'each of them'} close and reopen TournamentAssistant in game first; the map loads again by itself once ${one ? 'they are' : 'they are all'} back. "Start anyway" starts the song as things are.`;
}
/** Forget everything (tests). */
export function forgetPlayed(): void {
  playedOn.clear();
  store = null;
}
