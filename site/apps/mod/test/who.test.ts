import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { prisma } from '@bscs/db';
import { approveRequest, claimLink, linkStatus, loadMap, openRequests, requestLink, unlinkDevice, newDeviceKey } from '@bscs/mod';
import { FakeGame, pause, until } from './fake-game.js';
import { fixture, Maroon, White, erin, trey, mia, kaiden, kadence, organiser, server, games, matchId, mapA, poke, url, game, device, linkedGame, inState, ok } from './harness.js';

describe('who is who', () => {
  const codeOf = (g: FakeGame) => until('a code', () => g.seen.findLast((m) => m.type === 'link.code'));
  const unlinked = async (account?: { id: string; name: string }) => {
    const g = game(null, 'new', account).connect();
    await until('welcome', () => g.seen.some((m) => m.type === 'welcome'));
    g.say({ type: 'link.new' });
    return { g, link: await codeOf(g) };
  };

  it('an organiser types the code next to a player, and the game is that player', async () => {
    // the game reports another player's id and name: that must not matter in the least
    const someoneElse = await prisma.player.findUniqueOrThrow({ where: { id: kaiden } });
    const { g, link } = await unlinked({ id: someoneElse.beatLeaderId, name: someoneElse.name });
    expect(await claimLink(link.code.toLowerCase(), erin, organiser)).toMatchObject({ ok: true });
    await poke();
    const s = await inState(g, 'being Erin', (s) => s.you.id === erin && s);
    expect(s.you).toMatchObject({ name: 'Erin', teamName: 'Maroon' });
    const [d] = await prisma.modDevice.findMany();
    expect(d).toMatchObject({ playerId: erin, linkedById: organiser, reportedId: someoneElse.beatLeaderId });
    expect(JSON.stringify(d)).not.toContain(g.disk.key!);
    // one use
    expect(await claimLink(link.code, kaiden, organiser)).toMatchObject({ ok: false });
  });

  it('a wrong or expired code links nobody', async () => {
    const { link } = await unlinked();
    expect(await claimLink('AAAAAA', erin, organiser)).toMatchObject({ ok: false });
    await prisma.modLink.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    expect(await claimLink(link.code, erin, organiser)).toMatchObject({ ok: false });
    expect(await prisma.modDevice.count()).toBe(0);
  });

  it('a game that was away while its code was typed still gets its key, and only until it has used it', async () => {
    const { g, link } = await unlinked();
    g.drop(true);
    await claimLink(link.code, erin, organiser);
    const lost = await linkStatus(link.linkId, link.secret);
    expect(lost.status).toBe('linked');
    expect(await linkStatus(link.linkId, 'not the secret')).toEqual({ status: 'gone' });
    g.autoReconnect = true;
    g.connect();
    await until('welcome again', () => g.seen.filter((m) => m.type === 'welcome').length === 2);
    // (a real mod asks by itself; asking twice makes a second key and ends the first)
    if (!process.env.SIM) g.say({ type: 'link.resume', linkId: link.linkId, secret: link.secret });
    await inState(g, 'being Erin', (s) => s.you.id === erin);
    expect(await prisma.modDevice.count()).toBe(1);
    expect(await linkStatus(link.linkId, link.secret)).toEqual({ status: 'gone' });
  });

  it('someone without a player asks, and an organiser says who they are', async () => {
    const { g, link } = await unlinked();
    expect(await requestLink(link.code, fixture.users.outsider)).toMatchObject({ ok: true });
    await poke();
    await until('being told', () => g.seen.some((m) => m.type === 'link.asked' && m.by === 'Out Sider'));
    const [request] = await openRequests();
    await approveRequest(request!.id, mia, organiser);
    await poke();
    await inState(g, 'being Mia', (s) => s.you.id === mia);
  });

  it('unlinking takes effect at once, and an unknown key is told so', async () => {
    const d = await device(erin);
    const g = game(d.key).connect();
    await inState(g, 'state', () => true);
    await unlinkDevice(d.id);
    await poke();
    await until('unlinked', () => g.seen.some((m) => m.type === 'unlinked'));
    const h = game(newDeviceKey()).connect();
    await until('unlinked', () => h.seen.some((m) => m.type === 'unlinked'));
  });

  it('of two games the one last started is in use; reconnecting changes nothing', async () => {
    const a = await linkedGame(erin, 'a');
    await inState(a, 'a in use', (s) => s.active);
    const b = await linkedGame(erin, 'b');
    await inState(b, 'b in use', (s) => s.active);
    await inState(a, 'a not in use', (s) => !s.active);
    a.drop();
    b.drop();
    await pause(400);
    await inState(b, 'b still in use', (s) => s.active);
    await inState(a, 'a still not', (s) => !s.active);
    a.say({ type: 'take' });
    await inState(a, 'a took over', (s) => s.active);
    await inState(b, 'b did not', (s) => !s.active);
  });

  it('too old a mod is told so', async () => {
    const ws = new WebSocket(url());
    const heard: string[] = [];
    ws.on('message', (m) => heard.push(String(m)));
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', protocol: 0, mod: { version: '0', platform: 'pc', gameVersion: '1' }, fresh: true })));
    await until('closed', () => ws.readyState === WebSocket.CLOSED);
    expect(JSON.parse(heard[0]!)).toMatchObject({ type: 'update' });
  });

  it('nonsense is answered, not fatal; files need a key', async () => {
    const g = await linkedGame(erin);
    await inState(g, 'state', () => true);
    g.say({ type: 'nonsense' });
    g.ws!.send('{{{');
    await until('two errors', () => g.seen.filter((m) => m.type === 'error').length === 2);
    const file = `http://127.0.0.1:${server.port}/mod/maps/${'a'.repeat(40)}.zip`;
    expect((await fetch(file)).status).toBe(401);
    expect((await fetch(file.replace('/mod/maps', '/mod/maps/..'), { headers: { authorization: `Bearer ${g.disk.key}` } })).status).toBe(404);
    // and the connection is still good
    g.say({ type: 'unlink' });
    await until('unlinked', () => g.seen.some((m) => m.type === 'unlinked'));
  });
});

describe('the match', () => {
  it('shows picks, bans, whose turn it is and the lineups', async () => {
    const g = await linkedGame(erin);
    const s = await inState(g, 'the match', (s) => s.match && s);
    expect(s.match!.maps.map((m) => m.status)).toEqual(['picked', 'picked', 'banned', 'open', 'open', 'open', 'open']);
    expect(s.match!.maps[0]).toMatchObject({ teamId: Maroon.id, order: 1, lineups: { [Maroon.id]: [erin, trey], [White.id]: [kaiden, kadence] } });
    // MSU's order: after pick, pick, ban the coin winner bans
    expect(s.match!.turn).toEqual({ teamId: Maroon.id, action: 'BAN', waitingForMapId: null });
  });

  it('keeps blind lineups from the other side until the map is started', async () => {
    await prisma.match.update({ where: { id: matchId }, data: { blindLineups: true } });
    const g = await linkedGame(erin);
    const s = await inState(g, 'the match', (s) => s.match && s);
    expect(Object.keys(s.match!.maps[0]!.lineups)).toEqual([Maroon.id]);
    await ok(loadMap(mapA, organiser));
    await inState(g, 'both lineups', (s) => Object.keys(s.match!.maps[0]!.lineups).length === 2);
    expect(Object.keys(g.state!.match!.maps[1]!.lineups)).toEqual([Maroon.id]);
  });

  it('an old match nobody closed does not hide the new one', async () => {
    const old = await prisma.match.create({
      data: { tournamentId: fixture.tournament.id, poolId: fixture.pools.group, name: 'October scrim', state: 'PLAYING', teamAId: Maroon.id, teamBId: White.id, startedAt: new Date(Date.now() - 60 * 86_400_000), createdAt: new Date(Date.now() - 60 * 86_400_000) },
    });
    const g = await linkedGame(erin);
    await inState(g, "tonight's", (s) => s.match?.id === matchId);
    await prisma.match.delete({ where: { id: matchId } });
    await poke();
    await inState(g, 'the old one', (s) => s.match?.id === old.id);
  });
});
