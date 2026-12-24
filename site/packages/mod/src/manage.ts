import { buildPickBanContext, can, currentStep, parseFormat, type Actor } from '@bscs/core/match';
import { prisma, type Prisma } from '@bscs/db';
import type { Act, Page } from './protocol.js';
import { busyPlayer, loadMap, mapInGame, notReady, startRun, stopRun, whyNotLoad, whyNotStart } from './runs.js';
import type { LoadedMatch, Presence } from './state.js';
import { CHANGED, closeScores, loadForStep, mayClose, pickOrBan, reopenScores, undoLast, whyNotUndo } from './steps.js';

/**
 * Organisers' buttons in the game. PROTOCOL.md, "Organisers".
 *
 * A game has rights only where the owner of its player's account gave them to
 * that one game, on the site. Who linked it does not matter: organisers link
 * games to other people's players. Every press is checked again as it comes.
 */
type Manage = NonNullable<Extract<Page, { page: 'match' }>['manage']>;
type Button = Manage['can'][number];

/** The owner said so, and the player is still theirs. */
export const managed = (device: { managedByUserId: string | null }, player: { userId: string | null }): boolean =>
  device.managedByUserId !== null && device.managedByUserId === player.userId;

/** What an account is in a tournament, for `can`. The site asks the same way for whoever is signed in. */
export async function actorOf(user: { id: string; role: string }, tournamentId: string): Promise<Actor> {
  const [tournament, membership, rosterSpots] = await Promise.all([
    prisma.tournament.findUnique({ where: { id: tournamentId }, select: { isPublic: true } }),
    prisma.tournamentMember.findUnique({
      where: { tournamentId_userId: { tournamentId, userId: user.id } },
      select: { role: true, teamId: true },
    }),
    // Captaincy hangs off the roster, not off a user: an organiser marks a
    // *player* as captain, and whoever has linked that BeatLeader profile
    // inherits the authority - including someone who only signs in later.
    prisma.teamMember.findMany({
      where: {
        player: { userId: user.id },
        team: { division: { tournamentId } },
      },
      select: { teamId: true, role: true },
    }),
  ]);

  // A roster spot is not membership: a private tournament is seen only by
  // the people on its staff and viewers list. Captaincy from a roster still
  // counts where the tournament is public, or for someone on that list.
  const rosterCounts = tournament?.isPublic === true || membership != null;
  const teamIds = new Set(rosterCounts ? rosterSpots.filter((spot) => spot.role === 'CAPTAIN').map((spot) => spot.teamId) : []);
  if (membership?.role === 'CAPTAIN' && membership.teamId) teamIds.add(membership.teamId);
  return {
    userId: user.id,
    globalRole: user.role as Actor['globalRole'],
    captainOfTeamIds: [...teamIds],
    tournamentRole: (membership?.role as Actor['tournamentRole'] | undefined) ?? null,
  };
}

/** What this account may press in this match now, each of which would work. Null: nothing here is theirs to press, ever. */
export async function manageOf(match: LoadedMatch, account: { id: string; role: string }, presence: Presence, once: <T>(key: string, read: () => Promise<T>) => Promise<T>): Promise<Manage | null> {
  const actor = await once(`actor ${account.id} ${match.tournamentId}`, () => actorOf(account, match.tournamentId));
  const mayRun = can(actor, 'START_MAP');
  const picksFor = [match.teamAId, match.teamBId].filter((teamId) => can(actor, 'MAKE_PICK_BAN', { teamId, taMode: match.taMode, organisersPick: match.organisersPick }));
  const closes = mayClose(actor, match);
  const mayUndo = can(actor, 'UNDO_ACTION');
  if (!mayRun && !picksFor.length && !closes && !mayUndo) return null;

  const songs = new Map(match.pool.maps.map((pm) => [pm.id, pm.leaderboard.map.name]));
  const nameOf = (playerId: string, name: string) => match.aliases.get(playerId)?.nickname || name;
  const buttons: Button[] = [];
  const add = (action: Button['action'], label: string, on: { mapId?: string; runId?: string } = {}, sure: string | null = null) =>
    buttons.push({ action, mapId: on.mapId ?? null, runId: on.runId ?? null, label, sure });

  const open = match.maps.flatMap((m) => m.modRuns.filter((r) => r.phase === 'loading' || r.phase === 'entering' || r.phase === 'playing').map((r) => ({ ...r, map: m })));
  if (mayRun) {
    for (const r of open) {
      const song = songs.get(r.map.poolMapId)!;
      const allowed = match.tournament.modAllowed;
      const hears = (id: string | null) => presence.hears(id);
      const sitting = r.players.filter((p) => !p.waived && !p.readied).map((p) => nameOf(p.playerId, p.player.name));
      // before anyone has pressed Ready nobody may be using it: then there is nothing to ask
      if (!whyNotStart(r, allowed, false, hears)) add('start', 'Start', { runId: r.id }, sitting.length && sitting.length < r.players.length ? `Start now? ${sitting.join(', ')} ${sitting.length > 1 ? 'have' : 'has'} not pressed Ready.` : null);
      const late = notReady(r, true, hears);
      if (late.length && !whyNotStart(r, allowed, true, hears)) add('anyway', 'Start without them', { runId: r.id }, `Start without ${late.map((p) => nameOf(p.playerId, p.player.name)).join(', ')}? They do not play this time.`);
      add('stop', 'Stop', { runId: r.id }, r.phase === 'loading'
        ? `Stop ${song}? It has to be loaded again.`
        : `Stop ${song} for everyone? ${r.map.scoresClosedAt ? 'Its scores are final and stay.' : 'Nothing from this start counts.'}`);
    }
  }

  for (const m of match.maps) {
    const at = { mapId: m.poolMapId }, song = songs.get(m.poolMapId)!;
    if (mayRun) {
      const load = !whyNotLoad(m, match, false);
      if ((load || !whyNotLoad(m, match, true)) && !(await once(`busy ${m.id}`, () => busyPlayer(prisma, m.lineups.flatMap((l) => l.slots.map((s) => s.playerId)), m.id, match.id)))) {
        if (load) add('load', 'Load map', at);
        else add('restart', 'Restart', at, `Play ${song} again from the beginning?${open.some((r) => r.map === m && r.phase !== 'loading') ? ' Whoever is in the song leaves it.' : ''} Every score of this go is taken back.`);
      }
    }
    if (m.scoresClosedAt) {
      if (mayUndo && match.state !== 'COMPLETE') add('reopen', 'Open scores', at);
    } else if (closes && (closes === 'any' || m.attempts.length) && !open.some((r) => r.map === m)) {
      const all = m.lineups.flatMap((l) => l.slots.map((s) => m.attempts.some((a) => a.teamId === l.teamId && a.playerId === s.playerId)));
      add('close', 'Close scores', at, all.length && all.every(Boolean) ? null : `Not everyone has a score for ${song}. Close it anyway?`);
    }
  }

  const step = currentStep(buildPickBanContext(match, parseFormat(match.format ?? match.tournament.defaultFormat)));
  if (step && !step.waitingForPoolMapId && picksFor.includes(step.teamId)) {
    for (const mapId of step.availableMapIds) add(step.type === 'PICK' ? 'pick' : 'ban', step.type === 'PICK' ? 'Pick' : 'Ban', { mapId });
  }
  const last = match.actions.at(-1);
  if (mayUndo && !whyNotUndo({ state: match.state, last, maps: match.maps.map((m) => ({ ...m, scores: m.attempts.length, inGame: open.some((r) => r.map === m) })) })) {
    add('undo', last!.type === 'PICK' ? 'Undo last pick' : 'Undo last ban', {}, last!.type === 'PICK' ? 'Take back the last pick? Its lineups go with it.' : 'Take back the last ban?');
  }
  return { after: match.actions.length, can: buttons.slice(0, 200) };
}

/** A game as it matters for whether it speaks for its player. */
export const speaker = { linkedById: true, managedByUserId: true, linkedBy: { select: { id: true, role: true } }, player: { select: { id: true, userId: true } } } as const satisfies Prisma.ModDeviceSelect;
type Speaker = Prisma.ModDeviceGetPayload<{ select: typeof speaker }>;
type Sides = { tournamentId: string; teamAId: string; teamBId: string; taMode: boolean; organisersPick: boolean };

/**
 * The captain whose game this is, as far as picks and bans of this match go. Null: it is none, or only organisers pick here.
 *
 * Nothing has to be allowed on the site first, for it is their own team and the match is on their screen. But the game has to be
 * theirs: linked by their own account, or by somebody who picks for either team here anyway. An organiser of another tournament
 * could have linked a game of their own to this player.
 */
export async function captainOf(match: Sides, device: Speaker): Promise<{ actor: Actor; operatorId: string } | null> {
  if (match.taMode || match.organisersPick) return null;
  const { id: playerId, userId } = device.player;
  const teams = [match.teamAId, match.teamBId];
  const [spots, member] = await Promise.all([
    prisma.teamMember.findMany({ where: { playerId, role: 'CAPTAIN', teamId: { in: teams } }, select: { teamId: true } }),
    userId ? prisma.tournamentMember.findUnique({ where: { tournamentId_userId: { tournamentId: match.tournamentId, userId } }, select: { role: true, teamId: true } }) : null,
  ]);
  const captainOfTeamIds = spots.map((s) => s.teamId);
  if (member?.role === 'CAPTAIN' && member.teamId && teams.includes(member.teamId)) captainOfTeamIds.push(member.teamId);
  if (!captainOfTeamIds.length) return null;
  const own = managed(device, device.player) || (userId !== null && device.linkedById === userId);
  if (!own && !(device.linkedBy && can(await actorOf(device.linkedBy, match.tournamentId), 'ACT_FOR_OTHERS'))) return null;
  // (a player without an account: whoever linked their game stands for them in the match's history)
  const operatorId = userId ?? device.linkedById!;
  // a captain and nothing more, whatever else the account is
  return { actor: { userId: operatorId, globalRole: 'USER', tournamentRole: null, captainOfTeamIds }, operatorId };
}

/** The picks or bans a captain may press in their own match, while it is their team's turn. Null: none. */
export async function turnOf(match: LoadedMatch, deviceId: string): Promise<Manage | null> {
  if (match.taMode || match.organisersPick || match.state === 'SETUP' || match.state === 'COMPLETE') return null;
  const step = currentStep(buildPickBanContext(match, parseFormat(match.format ?? match.tournament.defaultFormat)));
  if (!step || step.waitingForPoolMapId) return null;
  const device = await prisma.modDevice.findUnique({ where: { id: deviceId }, select: speaker });
  const captain = device && (await captainOf(match, device));
  if (!captain || !can(captain.actor, 'MAKE_PICK_BAN', { teamId: step.teamId })) return null;
  const pick = step.type === 'PICK';
  const songs = new Map(match.pool.maps.map((pm) => [pm.id, pm.leaderboard.map.name]));
  // (a captain cannot take it back themselves, so it is always asked about)
  return { after: match.actions.length, can: step.availableMapIds.slice(0, 200).map((mapId) => ({ action: pick ? 'pick' : 'ban', mapId, runId: null, label: pick ? 'Pick' : 'Ban', sure: `${pick ? 'Pick' : 'Ban'} ${songs.get(mapId)}?` })) };
}

export type Done = { ok: true; userId: string } | { ok: false; error: string };
const no = (error: string): Done => ({ ok: false, error });
const NOT_ALLOWED = 'This game may not run matches. Allow it on the site, under Your game.';
const NOT_THEIRS = 'This account may not do that in this tournament.';

/** An organiser, or a captain whose turn it is, pressed something in their game: do it, if it may be done and is still what they saw. */
export async function press(deviceId: string, act: Act, hears: (deviceId: string | null) => boolean): Promise<Done> {
  const device = await prisma.modDevice.findUnique({ where: { id: deviceId }, select: { ...speaker, unlinkedAt: true, player: { select: { id: true, userId: true, user: { select: { id: true, role: true } } } } } });
  const runs = !!device && managed(device, device.player);
  const picks = act.action === 'pick' || act.action === 'ban';
  if (!device || device.unlinkedAt || (!runs && !picks)) return no(NOT_ALLOWED);
  const match = await loadForStep(act.matchId);
  if (!match) return no(runs ? 'There is no such match.' : NOT_ALLOWED);
  const captain = picks ? await captainOf(match, device) : null;
  if (!runs && !captain) return no(NOT_ALLOWED);
  const actor = runs ? await actorOf(device.player.user!, match.tournamentId) : captain!.actor;
  const user = { id: runs ? device.player.user!.id : captain!.operatorId };
  const said = (o: { ok: true } | { ok: false; error: string }): Done => (o.ok ? { ok: true, userId: user.id } : no(o.error));

  switch (act.action) {
    case 'pick':
    case 'ban': {
      if (act.after !== match.actions.length) return no(CHANGED);
      const type = act.action === 'pick' ? 'PICK' : 'BAN';
      const step = currentStep(buildPickBanContext(match, parseFormat(match.format ?? match.tournament.defaultFormat)));
      // (over, or every step taken: the refusal says which, and is the same for either team)
      const teamId = step?.teamId ?? match.teamAId;
      const by = [actor, captain?.actor].find((a) => a && can(a, 'MAKE_PICK_BAN', { teamId, taMode: match.taMode, organisersPick: match.organisersPick }));
      if (!by) return no(runs ? NOT_THEIRS : "It is the other team's turn.");
      return said(await pickOrBan(match, { teamId, poolMapId: act.mapId, saw: { after: act.after, type } }, { actor: by, operatorId: user.id }));
    }
    case 'undo':
      return can(actor, 'UNDO_ACTION') ? said(await undoLast(match, act.after)) : no(NOT_THEIRS);
    case 'start':
    case 'anyway':
    case 'stop': {
      if (!can(actor, 'START_MAP')) return no(NOT_THEIRS);
      const run = await prisma.modRun.findFirst({ where: { id: act.runId, matchMap: { matchId: match.id } }, select: { id: true } });
      if (!run) return no('That start is gone.');
      return said(act.action === 'stop' ? await stopRun(run.id) : await startRun(run.id, act.action === 'anyway', hears));
    }
    default: {
      const map = await prisma.matchMap.findFirst({ where: { matchId: match.id, poolMapId: act.mapId }, select: { id: true } });
      const may = act.action === 'close' ? mayClose(actor, match) : can(actor, act.action === 'reopen' ? 'UNDO_ACTION' : 'START_MAP');
      if (!may) return no(NOT_THEIRS);
      if (!map) return no('That map is not part of this match.');
      if (act.action === 'reopen') return said(await reopenScores(match, map.id));
      if (act.action !== 'close') return said(await loadMap(map.id, user.id, act.action === 'restart'));
      if (await mapInGame(map.id)) return no("That map is loaded in the players' games. Stop it there first.");
      return said(await closeScores(match.id, map.id, may as 'any' | 'scored'));
    }
  }
}
