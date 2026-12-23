'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@bscs/db';
import { idsOf, mergePlayers } from '@/lib/merge-players';
import { mergeUsers } from '@/lib/merge-users';
import { failBack } from './form-errors';
import { beatLeader } from './pools';
import { realUser } from './session';

const load = async (id: string) => {
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, accounts: { select: { provider: true } }, players: { select: { id: true, beatLeaderId: true } } } });
  if (user) return { id, user, players: user.players };
  const player = await prisma.player.findUnique({ where: { id }, select: { id: true, beatLeaderId: true } });
  return player && { id, user: null, players: [player] };
};

/** Two entries of the Users page that are one person become one. `keep` and `gone` are each a user, or a player who never signed in. */
export async function mergePeople(formData: FormData): Promise<void> {
  const admin = await realUser();
  if (admin?.role !== 'ADMIN') throw new Error('Site admins only.');
  const back = '/admin/users';
  let [keep, gone] = await Promise.all([load(String(formData.get('keep'))), load(String(formData.get('gone')))]);
  if (!keep || !gone || keep.id === gone.id) return failBack(back, 'One of the two is gone. Look again.');
  // an account is never what goes when the other is only a player
  if (gone.user && !keep.user) [keep, gone] = [gone, keep];
  const at = `${back}/${keep.id}`;

  if (gone.user) {
    if (gone.user.accounts.some((a) => keep.user!.accounts.some((b) => b.provider === a.provider))) failBack(at, 'Both accounts have the same kind of sign-in, so they cannot become one.');
    if (gone.user.id === admin.id) failBack(at, 'That is your own account. Open it, and merge this one into it.');
    if (!(await mergeUsers(gone.user.id, keep.user!.id, gone.user.accounts[0]?.provider ?? ''))) failBack(at, 'They could not be merged. Look again.');
  } else {
    const [other] = gone.players;
    if (keep.players.length === 0) {
      const { count } = await prisma.player.updateMany({ where: { id: other!.id, userId: null }, data: { userId: keep.id } });
      if (!count) failBack(at, 'Another account is that player already.');
    } else {
      // which of its ids the profile is under now, where both are one profile
      const profiles = await Promise.all([other!, ...keep.players].map((p) => beatLeader.getPlayer(p.beatLeaderId).catch(() => null)));
      const profile = profiles[0];
      const same = profile ? keep.players.find((p, i) => String(profiles[i + 1]?.id) === String(profile.id) || idsOf(profile).includes(p.beatLeaderId)) : undefined;
      if (!same && keep.players.length > 1) failBack(at, 'This account has more than one player, and BeatLeader does not say which of them it is.');
      const problem = await mergePlayers(other!.id, (same ?? keep.players[0]!).id, same ? String(profile!.id) : null);
      if (problem) failBack(at, problem);
    }
  }
  console.info(`[admin] ${admin.id} merged ${gone.id} into ${keep.id}`);
  revalidatePath('/', 'layout');
  redirect(`${at}?done=merged`);
}
