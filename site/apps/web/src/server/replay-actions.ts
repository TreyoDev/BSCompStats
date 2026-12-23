'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@bscs/db';
import { stopWaiting } from '@bscs/mod';
import { pokeGames } from './mod';
import { currentUser } from './session';

/**
 * What only a site admin decides about a tournament: whether the One Fifteen
 * mod works in it, and whether its replays are kept.
 *
 * Kept replays, for site admins only: they fill the site's own disk, so
 * neither a tournament's owner nor its staff may switch keeping on or delete
 * one. The site has no role above ADMIN, so that is who the site's owner is here.
 */
async function siteAdmin() {
  const admin = await currentUser();
  if (admin?.role !== 'ADMIN') throw new Error('Site admins only.');
  return admin;
}

/** Allow or stop keeping the replays of a tournament. Those already kept stay. */
export async function setStoreReplays(formData: FormData): Promise<void> {
  const admin = await siteAdmin();
  const id = String(formData.get('tournamentId') ?? '');
  const on = formData.get('on') === 'true';
  const { count } = await prisma.tournament.updateMany({ where: { id }, data: { storeReplays: on } });
  if (count) console.info(`[replays] ${admin.id} ${on ? 'allowed' : 'stopped'} keeping replays for tournament ${id}`);
  revalidatePath('/admin/replays');
  redirect('/admin/replays');
}

/** Allow the mod in a tournament, or not any more: what is loaded or held is stopped, a song being played goes on. */
export async function setModAllowed(formData: FormData): Promise<void> {
  const admin = await siteAdmin();
  const id = String(formData.get('tournamentId') ?? '');
  const on = formData.get('on') === 'true';
  const { count } = await prisma.tournament.updateMany({ where: { id }, data: { modAllowed: on } });
  if (count) console.info(`[mod] ${admin.id} ${on ? 'allowed' : 'stopped'} the mod for tournament ${id}`);
  if (!on) await stopWaiting({ tournamentId: id });
  await pokeGames();
  revalidatePath('/', 'layout');
  redirect('/admin/replays');
}

/**
 * Delete one kept replay for good. It is gone from the site at once; the
 * worker, which owns the files, removes its file within a minute.
 */
export async function deleteReplay(formData: FormData): Promise<void> {
  const admin = await siteAdmin();
  const id = String(formData.get('replayId') ?? '');
  const { count } = await prisma.replayFile.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });
  if (count) console.info(`[replays] ${admin.id} deleted replay ${id}`);
  revalidatePath('/', 'layout');
}
