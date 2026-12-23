'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@bscs/db';
import { findScoreSaber } from '@bscs/core/scoresaber';
import { signIn, signOut } from '@/lib/auth';
import { hasBeatLeaderAuth, hasDiscordAuth, hasScoreSaberAuth } from '@/lib/env';
import { requestRefresh } from '@/lib/redis';
import { failBack } from './form-errors';
import { beatLeader, scoreSaber } from './pools';
import { currentUser, viewingAs, VIEW_AS_COOKIE } from './session';

const back = '/account';

export async function signOutHere(): Promise<void> {
  (await cookies()).delete(VIEW_AS_COOKIE);
  await signOut({ redirectTo: '/' });
}

/** Another sign-in for the account in use. Never while an admin looks at the site as someone else: it would go to the admin's own. */
export async function linkSignIn(formData: FormData): Promise<void> {
  if (!(await currentUser())) redirect('/signin');
  if (await viewingAs()) failBack(back, 'You are viewing the site as someone else. Only they can link a sign-in.');
  const provider = String(formData.get('provider'));
  const on: Record<string, boolean> = { beatleader: hasBeatLeaderAuth, discord: hasDiscordAuth, scoresaber: hasScoreSaberAuth };
  if (on[provider]) await signIn(provider, { redirectTo: back });
  redirect(back);
}

/** Signing in with BeatLeader proved who they are there, and BeatLeader knows their Steam or Meta account, which is what ScoreSaber goes by. */
export async function findMyScoreSaber(formData: FormData): Promise<void> {
  const user = await currentUser();
  if (!user) redirect('/signin');
  const player = await prisma.player.findFirst({ where: { id: String(formData.get('playerId')), userId: user.id }, select: { id: true, beatLeaderId: true, scoreSaberId: true } });
  if (!player) failBack(back, 'That is not your player.');
  if (player.scoreSaberId) redirect(back);

  let found;
  try {
    const profile = await beatLeader.getPlayer(player.beatLeaderId);
    found = await findScoreSaber(player.beatLeaderId, profile?.linkedIds, (id) => scoreSaber.getPlayer(id));
  } catch {
    failBack(back, 'BeatLeader or ScoreSaber did not answer. Try again in a moment.');
  }
  if (!found) failBack(back, 'No ScoreSaber profile goes with your BeatLeader. If you have one, ask an organiser to link it on the Teams page.');
  const taken = 'Your ScoreSaber is on another player here. Ask an organiser to move it on the Teams page.';
  if (await prisma.player.findUnique({ where: { scoreSaberId: found.id }, select: { id: true } })) failBack(back, taken);
  try {
    await prisma.player.update({
      where: { id: player.id },
      data: { scoreSaberId: found.id, ssPp: found.pp ?? 0, ssRank: found.rank ?? 0, ssCountryRank: found.countryRank ?? 0, ssOptOut: false, ssSyncedAt: null, ssBackfilledAt: null },
    });
  } catch {
    failBack(back, taken); // linked elsewhere in the moment between
  }
  await requestRefresh(undefined, user.id);
  revalidatePath('/t', 'layout');
  redirect(`${back}?done=scoresaber`);
}
