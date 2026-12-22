'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@bscs/db';
import { approveRequest, claimLink, loadMap, requestLink, startRun, stopRun, unlinkDevice, MOD_CHANNEL, type LinkOutcome, type Outcome } from '@bscs/mod';
import { announceMatchChange, getPublisher } from '@/lib/redis';
import { can } from './match-helpers';
import { failBack } from './form-errors';
import { currentUser, getActor } from './session';

/** The One Fifteen mod: tying a game to a player, and running a map in everyone's game. */

/** Tell the game server something changed, so games hear of it now rather than at its next look. */
const poke = () => getPublisher().publish(MOD_CHANNEL, '{}').catch(() => {});

const GUESSES = 10;
/** Ten tries in ten minutes for one account: nobody types their way to someone else's game. */
async function mayGuess(userId: string): Promise<boolean> {
  try {
    const key = `bscs:mod:guess:${userId}`;
    const n = await getPublisher().incr(key);
    if (n === 1) await getPublisher().expire(key, 600);
    return n <= GUESSES;
  } catch {
    return false;
  }
}
const TOO_MANY = 'Too many tries. Wait ten minutes, then use the code the game shows by then.';

// ---- a player's own game

export async function linkMyGame(formData: FormData): Promise<void> {
  const back = '/account/game';
  const user = await currentUser();
  if (!user) redirect('/signin');
  if (!(await mayGuess(user.id))) failBack(back, TOO_MANY);
  const code = String(formData.get('code') ?? '');
  const mine = await prisma.player.findMany({ where: { userId: user.id }, select: { id: true } });
  // no player here, or several: an organiser says which. Nothing is worked out from names or ids.
  const done = mine.length === 1 ? await claimLink(code, mine[0]!.id, user.id) : await requestLink(code, user.id);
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

// ---- an organiser, for a player on a team of their tournament

async function forPlayer(formData: FormData) {
  const teamId = String(formData.get('teamId'));
  const playerId = String(formData.get('playerId'));
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { members: { where: { playerId }, select: { id: true } }, division: { select: { tournament: { select: { id: true, slug: true } } } } },
  });
  if (!team) throw new Error('That team is gone.');
  const { id, slug } = team.division.tournament;
  const actor = await getActor(id);
  if (!actor || !can(actor, 'MANAGE_TEAMS')) throw new Error('Only organisers can link a game to a player.');
  const back = `/t/${slug}/teams?team=${teamId}`;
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
  if (!(await mayGuess(actor.userId))) failBack(back, TOO_MANY);
  await linked(await claimLink(String(formData.get('code') ?? ''), playerId, actor.userId), back);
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

// ---- running a map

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
    : what === 'anyway' ? await startRun(runId, true)
    : what === 'stop' ? await stopRun(runId)
    : { ok: false, error: 'Nothing to do.' };
  if (!done.ok) failBack(back, done.error);
  await poke();
  await announceMatchChange(match.id);
  revalidatePath(`/t/${match.tournament.slug}/match/${match.id}`);
}
