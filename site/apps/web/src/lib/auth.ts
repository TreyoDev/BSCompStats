import NextAuth, { type NextAuthConfig } from 'next-auth';
import { PrismaAdapter } from '@auth/prisma-adapter';
import Discord from 'next-auth/providers/discord';
import type { OAuthConfig } from 'next-auth/providers';
import { prisma } from '@bscs/db';
import { cookies } from 'next/headers';
import { playerOfProfile, type ProfileIds } from './merge-players';
import { env, bootstrapAdmins, hasBeatLeaderAuth, hasDiscordAuth, hasScoreSaberAuth } from './env';
import { linkScoreSaberPlayer } from './link-scoresaber';
import { mergeUsers } from './merge-users';

/**
 * BeatLeader as an OAuth provider.
 *
 * This is the one that matters for this app: signing in with BeatLeader proves
 * a person owns the profile their scores come from, so their Player record can
 * be linked without an organiser pasting IDs around and hoping.
 */
interface BeatLeaderProfile {
  id: string;
  name?: string;
  avatar?: string;
  country?: string;
}

const BeatLeader: OAuthConfig<BeatLeaderProfile> = {
  id: 'beatleader',
  name: 'BeatLeader',
  type: 'oauth',
  // BeatLeader advertises authorization_response_iss_parameter_supported, so
  // the callback carries `iss=https://api.beatleader.com/`. Auth.js checks that
  // against this value, and with none configured it compares against its
  // placeholder and rejects every sign-in. The trailing slash is part of it.
  issuer: `${env.BEATLEADER_API_URL.replace(/\/+$/, '')}/`,
  authorization: {
    url: `${env.BEATLEADER_API_URL}/oauth2/authorize`,
    params: { scope: 'profile', response_type: 'code' },
  },
  token: `${env.BEATLEADER_API_URL}/oauth2/token`,
  userinfo: `${env.BEATLEADER_API_URL}/oauth2/identity`,
  clientId: env.BEATLEADER_CLIENT_ID,
  clientSecret: env.BEATLEADER_CLIENT_SECRET,
  // BeatLeader documents the secret travelling in the form body.
  client: { token_endpoint_auth_method: 'client_secret_post' },
  // No PKCE. Anyone not already logged in to BeatLeader is bounced through
  // beatleader.com/signin/oauth2, which rebuilds the authorize request without
  // `code_challenge` - the token exchange then rejects our `code_verifier`, so
  // every first-time sign-in failed and only the retry worked. This is a
  // confidential client with a secret, so `state` is sufficient.
  checks: ['state'],
  profile(profile) {
    return {
      id: profile.id,
      name: profile.name ?? `Player ${profile.id}`,
      email: null,
      image: profile.avatar ?? null,
    };
  },
};

/**
 * ScoreSaber, from its published API description (scoresaber.com/api/docs): PKCE is required, the secret goes in the
 * form body, and `id` is the player's public id, the one in their profile's address.
 */
const ScoreSaber: OAuthConfig<{ id: string; name: string; avatar?: string }> = {
  id: 'scoresaber',
  name: 'ScoreSaber',
  type: 'oauth',
  authorization: { url: `${env.SCORESABER_URL}/oauth/authorize`, params: { scope: 'identity', response_type: 'code' } },
  token: `${env.SCORESABER_URL}/api/v2/oauth/token`,
  userinfo: `${env.SCORESABER_URL}/api/v2/oauth/userinfo`,
  clientId: env.SCORESABER_CLIENT_ID,
  clientSecret: env.SCORESABER_CLIENT_SECRET,
  client: { token_endpoint_auth_method: 'client_secret_post' },
  checks: ['pkce', 'state'],
  profile: (p) => ({ id: p.id, name: p.name, email: null, image: p.avatar || null }),
};

const providers: NextAuthConfig['providers'] = [];
if (hasDiscordAuth) {
  providers.push(
    Discord({
      clientId: env.DISCORD_CLIENT_ID!,
      clientSecret: env.DISCORD_CLIENT_SECRET!,
      // Discord now sends `iss` back on the login redirect; without its real
      // issuer here Auth.js checks it against a placeholder and rejects it.
      issuer: 'https://discord.com',
    }),
  );
}
if (hasBeatLeaderAuth) providers.push(BeatLeader);
if (hasScoreSaberAuth) providers.push(ScoreSaber);

export const authConfig: NextAuthConfig = {
  adapter: PrismaAdapter(prisma),
  providers,
  session: { strategy: 'database' },
  secret: env.AUTH_SECRET,
  pages: { signIn: '/signin' },
  callbacks: {
    /**
     * Linking a sign-in that already has an account of its own (asked for while signed in: "Link BeatLeader" after
     * signing in with Discord, by someone who signed in with BeatLeader before). Auth.js refuses that outright
     * (OAuthAccountNotLinked) and the link did nothing. The person has just proved they own both accounts, so the
     * two become one before Auth.js looks: everything the other account had moves to the one they are signed in to.
     */
    async signIn({ account }) {
      try {
        if (!account?.provider || !account.providerAccountId) return true;
        const jar = await cookies();
        const token = jar.get('__Secure-authjs.session-token')?.value ?? jar.get('authjs.session-token')?.value;
        if (!token) return true;
        const here = await prisma.session.findUnique({ where: { sessionToken: token }, select: { userId: true, expires: true } });
        if (!here || here.expires < new Date()) return true;
        const owner = await prisma.account.findUnique({
          where: { provider_providerAccountId: { provider: account.provider, providerAccountId: account.providerAccountId } },
          select: { userId: true },
        });
        if (owner && owner.userId !== here.userId) await mergeUsers(owner.userId, here.userId, account.provider);
      } catch (err) {
        console.error('[auth] could not merge two accounts of one person', err);
      }
      return true;
    },
    async session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
        // Read the role fresh rather than trusting the session record, so a
        // promotion or demotion takes effect without re-login.
        const record = await prisma.user.findUnique({
          where: { id: user.id },
          select: { role: true },
        });
        session.user.role = record?.role ?? 'USER';
      }
      return session;
    },
  },
  events: {
    /**
     * Admin bootstrap.
     *
     * There is no password login, so a fresh instance needs some way to get its
     * first administrator. Two paths, both explicit:
     *   BOOTSTRAP_ADMINS  - a list of Discord IDs or emails, promoted on sign-in
     *   FIRST_USER_IS_ADMIN - the very first account becomes admin
     *
     * The second is on by default because it is what makes `docker compose up`
     * followed by one sign-in actually work. Turn it off once your admins exist
     * if the instance is reachable from the internet.
     */
    async createUser({ user }) {
      const userCount = await prisma.user.count();
      const isFirstUser = userCount === 1;

      if (isFirstUser && env.FIRST_USER_IS_ADMIN) {
        await prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
      }
    },
    async signIn({ user, account, profile }) {
      if (!user.id) return;

      if (account && isBootstrapAdmin(account.provider, account.providerAccountId, profile)) {
        await prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
      }

      // The picture is saved when the account is made and Auth.js never
      // touches it again, so someone who changed their Discord picture was
      // left with a dead address. Every Discord sign-in brings it up to date.
      if (account?.provider === 'discord') {
        const image = discordAvatar(profile);
        if (image !== undefined) await prisma.user.update({ where: { id: user.id }, data: { image } });
      }

      if (account?.provider === 'scoresaber' && account.providerAccountId) {
        await linkScoreSaberPlayer(user.id, account.providerAccountId).catch((err) => console.error('[auth] could not link a ScoreSaber profile', err));
      }

      // Signing in with BeatLeader is a claim of ownership over that profile,
      // so link (or create) the Player record it refers to.
      if (account?.provider === 'beatleader' && account.providerAccountId) {
        await linkBeatLeaderPlayer(user.id, account.providerAccountId, {
          name: user.name ?? undefined,
          avatar: user.image ?? undefined,
        });
      }
    },
  },
};

/**
 * Does this sign-in match an entry in BOOTSTRAP_ADMINS?
 *
 * Entries are `discord:<id>`, `beatleader:<id>` or `email:<address>`. A bare
 * entry keeps its documented meaning - a Discord id, or an email address -
 * and nothing else: an id is only ever compared within its own provider, so a
 * number meant for Discord cannot promote a BeatLeader account that happens
 * to share it. An email counts only when the provider vouches for it;
 * otherwise anyone could register the admin's address somewhere and walk in.
 */
function isBootstrapAdmin(provider: string, providerAccountId: string, profile: unknown): boolean {
  const claims = (profile ?? {}) as { email?: unknown; verified?: unknown };
  const verifiedEmail =
    provider === 'discord' && claims.verified === true && typeof claims.email === 'string'
      ? claims.email.toLowerCase()
      : null;

  return bootstrapAdmins.some((entry) => {
    const [prefix, ...rest] = entry.split(':');
    const value = rest.join(':');
    if (rest.length > 0 && prefix === 'email') return verifiedEmail === value;
    if (rest.length > 0) return prefix === provider && value === providerAccountId.toLowerCase();
    if (entry.includes('@')) return verifiedEmail === entry;
    return provider === 'discord' && entry === providerAccountId.toLowerCase();
  });
}

/**
 * The Discord picture's address from the profile Discord returned, the way
 * Auth.js builds it when the account is first made. Undefined when the
 * profile is not a Discord one; Discord's default picture when they have none.
 */
function discordAvatar(profile: unknown): string | undefined {
  const p = (profile ?? {}) as { id?: unknown; avatar?: unknown; discriminator?: unknown };
  if (typeof p.id !== 'string') return undefined;
  if (typeof p.avatar === 'string' && p.avatar) {
    const format = p.avatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${p.id}/${p.avatar}.${format}`;
  }
  const index = p.discriminator === '0' || p.discriminator == null
    ? Number((BigInt(p.id) >> 22n) % 6n)
    : Number(p.discriminator) % 5;
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

/**
 * BeatLeader's identity endpoint returns an id and a name and nothing else, so
 * the picture has to be asked for separately. Best effort: signing in must not
 * fail because a profile lookup was slow.
 */
async function beatLeaderProfile(beatLeaderId: string): Promise<(ProfileIds & { avatar?: unknown }) | null> {
  try {
    const response = await fetch(
      `${env.BEATLEADER_API_URL.replace(/\/+$/, '')}/player/${encodeURIComponent(beatLeaderId)}`,
      { signal: AbortSignal.timeout(5_000), headers: { accept: 'application/json' } },
    );
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

async function linkBeatLeaderPlayer(
  userId: string,
  beatLeaderId: string,
  details: { name?: string; avatar?: string },
): Promise<void> {
  const known = await prisma.player.findUnique({ where: { beatLeaderId } });
  const profile = known && details.avatar ? null : await beatLeaderProfile(beatLeaderId);
  const picture = typeof profile?.avatar === 'string' && profile.avatar ? profile.avatar : undefined;
  details = { ...details, avatar: details.avatar ?? picture };

  // Someone who does not sign in with Discord shows their BeatLeader picture,
  // kept current: BeatLeader's address changes with the picture (…R2.png,
  // …R3.png) and the old one stops working. A Discord picture is left alone.
  if (details.avatar) {
    await prisma.user.updateMany({
      where: { id: userId, accounts: { none: { provider: 'discord' } } },
      data: { image: details.avatar },
    });
  }

  // here already, under another id of the same profile (Steam, Meta PC, a headset)
  const existing = known ?? (profile?.id ? await playerOfProfile(profile) : null);

  if (existing) {
    // Never steal a player already linked to someone else - that would let a
    // second sign-in silently take over another person's scores.
    if (existing.userId && existing.userId !== userId) return;
    await prisma.player.update({
      where: { id: existing.id },
      data: { userId, avatar: details.avatar ?? existing.avatar },
    });
    return;
  }

  await prisma.player.create({
    data: {
      beatLeaderId,
      name: details.name ?? `Player ${beatLeaderId}`,
      avatar: details.avatar ?? null,
      userId,
    },
  });
}

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
