import { prisma } from '@bscs/db';
import { log } from './log.js';
import { startServer } from './server.js';

/** The One Fifteen game server: its own process, so a deploy of the site never drops a game. */
async function main(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
  const address = process.env.APP_URL?.trim() || 'https://bs.treyo.dev';
  const server = await startServer({
    site: { name: process.env.SITE_NAME?.trim() || 'One Fifteen', host: new URL(address).host },
    port: Number(process.env.MOD_PORT ?? 3003),
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    filesDir: process.env.MOD_FILES_DIR ?? '/mod-files',
    replays: process.env.REPLAY_DIR?.trim() ? { dir: process.env.REPLAY_DIR.trim(), minFreeGb: Number(process.env.REPLAY_MIN_FREE_GB || 5) } : undefined,
  });
  const stop = async (signal: string) => {
    log.info(`${signal} received, shutting down`);
    await server.stop();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

main().catch((err) => {
  log.error('the One Fifteen server failed to start', err);
  process.exit(1);
});
