import { describe, expect, it } from 'vitest';
import { findScoreSaber, looksLikeSteamId, parseScoreSaberId, type SSPlayer } from './index.js';

describe('parseScoreSaberId', () => {
  it('takes a bare id or a profile link', () => {
    expect(parseScoreSaberId(' 76561198251130654 ')).toBe('76561198251130654');
    expect(parseScoreSaberId('https://scoresaber.com/u/76561198251130654?page=2&sort=top')).toBe('76561198251130654');
    expect(parseScoreSaberId('scoresaber.com/u/3225556157461414')).toBe('3225556157461414');
  });

  it('refuses anything else', () => {
    expect(parseScoreSaberId('corn')).toBeNull();
    expect(parseScoreSaberId('https://beatleader.com/u/76561198251130654')).toBeNull();
    expect(parseScoreSaberId('')).toBeNull();
  });
});

describe('looksLikeSteamId', () => {
  it('knows the one kind of id the two sites share', () => {
    expect(looksLikeSteamId('76561198251130654')).toBe(true);
    expect(looksLikeSteamId('3225556157461414')).toBe(false);
    expect(looksLikeSteamId('350045')).toBe(false);
  });
});

describe('findScoreSaber', () => {
  const steam = '76561198251130654', meta = '3225556157461414';
  const site = (pp: Record<string, number>) => {
    const asked: string[] = [];
    return { asked, get: async (id: string) => (asked.push(id), id in pp ? ({ id, pp: pp[id] } as SSPlayer) : null) };
  };

  it('goes by the accounts BeatLeader names', async () => {
    expect((await findScoreSaber('350045', { steamId: steam, questId: '350045' } as never, site({ [steam]: 1 }).get))?.id).toBe(steam);
    expect((await findScoreSaber(steam, null, site({ [steam]: 1 }).get))?.id).toBe(steam);
  });

  it('takes the profile with more pp where there are two', async () => {
    expect((await findScoreSaber(steam, { steamId: steam, oculusPCId: meta }, site({ [steam]: 10, [meta]: 900 }).get))?.id).toBe(meta);
  });

  it('asks nothing for a Quest-only id, and each account once', async () => {
    const quest = site({ '350045': 5 });
    expect(await findScoreSaber('350045', null, quest.get)).toBeNull();
    expect(quest.asked).toEqual([]);
    const twice = site({});
    expect(await findScoreSaber(steam, { steamId: steam }, twice.get)).toBeNull();
    expect(twice.asked).toEqual([steam]);
  });
});
