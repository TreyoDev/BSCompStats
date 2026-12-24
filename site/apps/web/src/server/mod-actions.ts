'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@bscs/db';
import { approveRequest, claimLink, loadMap, NOT_ALLOWED, requestLink, setManaging, startRun, stopRun, unlinkDevice, type LinkOutcome, type Outcome } from '@bscs/mod';
import { announceMatchChange, getPublisher } from '@/lib/redis';
import { onlineGames, pokeGames as poke } from './mod';
import { can } from './match-helpers';
import { failBack } from './form-errors';
import { currentUser, getActor, realUser, viewingAs } from './session';

/** The One Fifteen mod: tying a game to a player, and running a map in everyone's game. */

const GUESSES = 10;
/**
 * Try a code: ten wrong ones in ten minutes for one account, so nobody types their way to someone else's game. Counted
 * before the try and given back when it was right: many at once get no more than ten either.
 */
async function guess(userId: string, attempt: () => Promise<LinkOutcome>): Promise<LinkOutcome> {
  const key = `bscs:mod:guess:${userId}`;
  let n: number;
  try {
    n = await getPublisher().incr(key);
    if (n === 1) await getPublisher().expire(key, 600);
  } catch {
    return { ok: false, error: 'The code could not be checked just now. Try again in a moment.' };
  }
  if (n > GUESSES) return { ok: false, error: 'Too many wrong codes. Wait ten minutes, then use the code the game shows by then.' };
  const done = await attempt();
  if (done.ok) await getPublisher().decr(key).catch(() => {});
  return done;
}

// ---- a player's own game

export async function linkMyGame(formData: FormData): Promise<void> {
  // from the page of their account, or a tournament's Mod page
  const from = String(formData.get('back') ?? '');
  const back = /^\/t\/[\w-]+\/mod$/.test(from) ? from : '/account/game';
  const user = await currentUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(back)}`);
  const code = String(formData.get('code') ?? '');
  const mine = await prisma.player.findMany({ where: { userId: user.id }, select: { id: true } });
  // no player here, or several: an organiser says which. Nothing is worked out from names or ids.
  const done = await guess(user.id, () => (mine.length === 1 ? claimLink(code, mine[0]!.id, user.id) : requestLink(code, user.id)));
  if (!done.ok) failBack(back, done.error);
  await poke();
  redirect(`${back}?done=${mine.length === 1 ? 'linked' : 'asked'}`);
}

export async function unlinkMyGame(formData: FormData): Promise<void> {
  const user = await currentUser();
  if (!user) redirect('/signin');
  const device = await prisma.modDevice.findFirst({ where: { id: String(formData.get('deviceId')), player: { userId: user.id } }, select: { id: true } });
  if (device) await unlinkDevice(device.id);
  await poke();
  revalidatePath('/account/game');
}

/**
 * Let one of your own games run matches with your rights, or stop that. Only the person signed in can: neither an organiser
 * who linked the game nor a site admin looking at the site as someone else.
 */
export async function setGameManages(formData: FormData): Promise<void> {
  const back = '/account/game';
  const user = await currentUser();
  if (!user) redirect('/signin');
  if (await viewingAs()) failBack(back, 'Only they can change this, not someone viewing the site as them.');
  if (!(await setManaging(String(formData.get('deviceId')), user.id, formData.get('on') === 'true'))) failBack(back, 'That game is not linked to you any more.');
  await poke();
  revalidatePath(back);
}

// ---- an organiser, for a player on a team of their tournament
// A game is its player's everywhere, and anyone can make a tournament with any player in it: so only where a site admin
// has allowed the mod.

async function forPlayer(formData: FormData) {
  const teamId = String(formData.get('teamId'));
  const playerId = String(formData.get('playerId'));
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { members: { where: { playerId }, select: { id: true } }, division: { select: { tournament: { select: { id: true, slug: true, modAllowed: true } } } } },
  });
  if (!team) throw new Error('That team is gone.');
  const { id, slug, modAllowed } = team.division.tournament;
  const actor = await getActor(id);
  if (!actor || !can(actor, 'MANAGE_TEAMS')) throw new Error('Only organisers can link a game to a player.');
  const back = `/t/${slug}/teams?team=${teamId}`;
  if (!modAllowed) failBack(back, NOT_ALLOWED);
  if (!team.members.length) failBack(back, 'Choose a player of this team.');
  return { actor, playerId, back };
}

async function linked(outcome: LinkOutcome, back: string): Promise<never> {
  if (!outcome.ok) failBack(back, outcome.error);
  await poke();
  revalidatePath(back);
  redirect(back);
}

export async function linkPlayerGame(formData: FormData): Promise<void> {
  const { actor, playerId, back } = await forPlayer(formData);
  await linked(await guess(actor.userId, () => claimLink(String(formData.get('code') ?? ''), playerId, actor.userId)), back);
}

export async function approveGame(formData: FormData): Promise<void> {
  const { actor, playerId, back } = await forPlayer(formData);
  await linked(await approveRequest(String(formData.get('linkId')), playerId, actor.userId), back);
}

export async function unlinkPlayerGame(formData: FormData): Promise<void> {
  const { playerId, back } = await forPlayer(formData);
  const device = await prisma.modDevice.findFirst({ where: { id: String(formData.get('deviceId')), playerId }, select: { id: true } });
  if (device) await unlinkDevice(device.id);
  await poke();
  revalidatePath(back);
}

/** Whether only organisers pick and ban in new matches, and whether their maps start by themselves, unless whoever sets one up says otherwise. */
export async function setMatchDefaults(formData: FormData): Promise<void> {
  const id = String(formData.get('tournamentId'));
  const actor = await getActor(id);
  if (!actor || !can(actor, 'MANAGE_TOURNAMENT')) throw new Error('Only organisers can change this.');
  const tournament = await prisma.tournament.findUniqueOrThrow({ where: { id }, select: { slug: true, modAllowed: true } });
  // the Mod page is not there without the mod; Settings can say why
  if (!tournament.modAllowed) failBack(`/t/${tournament.slug}/settings`, NOT_ALLOWED);
  await prisma.tournament.update({ where: { id }, data: { organisersPickDefault: formData.get('organisersPickDefault') === 'on', autoStartDefault: formData.get('autoStartDefault') === 'on' } });
  revalidatePath('/t', 'layout');
  redirect(`/t/${tournament.slug}/mod?saved=matches`);
}

/** Whether a match's loaded maps start by themselves once everyone has pressed Ready. */
export async function setAutoStart(formData: FormData): Promise<void> {
  const match = await prisma.match.findUnique({ where: { id: String(formData.get('matchId')) }, select: { id: true, tournamentId: true, tournament: { select: { slug: true } } } });
  if (!match) throw new Error('That match is gone.');
  const actor = await getActor(match.tournamentId);
  if (!actor || !can(actor, 'START_MAP')) throw new Error('Only organisers can change this.');
  await prisma.match.update({ where: { id: match.id }, data: { autoStart: formData.get('on') === 'true' } });
  await poke();
  await announceMatchChange(match.id);
  revalidatePath(`/t/${match.tournament.slug}/match/${match.id}`);
}

// ---- a site admin, for anyone (the Users page)

async function forAnyone(formData: FormData) {
  const admin = await realUser();
  if (admin?.role !== 'ADMIN') throw new Error('Site admins only.');
  return { admin, playerId: String(formData.get('playerId')), back: `/admin/users/${String(formData.get('back'))}` };
}

export async function adminLinkGame(formData: FormData): Promise<void> {
  const { admin, playerId, back } = await forAnyone(formData);
  const done = await guess(admin.id, () => claimLink(String(formData.get('code') ?? ''), playerId, admin.id));
  if (!done.ok) failBack(back, done.error);
  await poke();
  revalidatePath(back);
  redirect(`${back}?done=game`);
}

export async function adminUnlinkGame(formData: FormData): Promise<void> {
  const { playerId, back } = await forAnyone(formData);
  const device = await prisma.modDevice.findFirst({ where: { id: String(formData.get('deviceId')), playerId }, select: { id: true } });
  if (device) await unlinkDevice(device.id);
  await poke();
  revalidatePath(back);
}

// ---- running a map

async function startAnyway(runId: string): Promise<Outcome> {
  const online = await onlineGames();
  return startRun(runId, true, (id) => id !== null && online.has(id));
}

/** `do` is load, restart, start, anyway or stop. Who may, and whether it is possible right now, is checked here and in packages/mod. */
export async function runMap(formData: FormData): Promise<void> {
  const matchMap = await prisma.matchMap.findUnique({
    where: { id: String(formData.get('matchMapId')) },
    select: { id: true, poolMapId: true, match: { select: { id: true, tournamentId: true, tournament: { select: { slug: true } } } } },
  });
  if (!matchMap) throw new Error('That map is gone.');
  const { match } = matchMap;
  const actor = await getActor(match.tournamentId);
  if (!actor || !can(actor, 'START_MAP')) throw new Error('Only organisers can run a map.');
  const back = `/t/${match.tournament.slug}/match/${match.id}?view=detailed`;

  const what = String(formData.get('do'));
  const runId = String(formData.get('runId') ?? '');
  if (what !== 'load' && what !== 'restart' && !(await prisma.modRun.findFirst({ where: { id: runId, matchMapId: matchMap.id }, select: { id: true } }))) {
    failBack(back, 'That start is gone.');
  }
  const done: Outcome =
    what === 'load' ? await loadMap(matchMap.id, actor.userId)
    : what === 'restart' ? await loadMap(matchMap.id, actor.userId, true)
    : what === 'start' ? await startRun(runId)
    : what === 'anyway' ? await startAnyway(runId)
    : what === 'stop' ? await stopRun(runId)
    : { ok: false, error: 'Nothing to do.' };
  if (!done.ok) failBack(back, done.error);
  await poke();
  await announceMatchChange(match.id);
  revalidatePath(`/t/${match.tournament.slug}/match/${match.id}`);
}
