# One Fifteen

Runs Beat Saber tournaments: a website for organisers and players, and a mod for PCVR and Quest that plays the matches. Named after the most points you can get for one block.

It started as a stats site for the MSU Beat Saber league. It runs at [bs.treyo.dev](https://bs.treyo.dev).

## Getting the mod

Take it from [the newest release](https://github.com/TreyoDev/one-fifteen/releases/latest). Both are for Beat Saber 1.40.8.

- **PC:** unpack the zip into your Beat Saber folder. You also need BSIPA, BeatSaberMarkupLanguage and SongCore.
- **Quest:** install the qmod with your mod manager. It brings what it needs.

Then open One Fifteen in the game's menu. It shows a code: type it on your tournament's Mod page on the site.

The mod asks once whether it may update itself. If you say no, it tells you when there is a newer version and you can press Update now. Either way, the new version starts the next time you open the game.

## How a match goes

1. The organiser sets up teams, map pools and matches on the site.
2. Captains pick and ban in the game or on the site, or the organisers do it for them.
3. The picked map loads for every player by itself, and they press Ready.
4. The organiser starts the song, or it starts by itself once everyone is ready. It starts at the same moment for everyone and can't be paused.
5. Scores go to the site by themselves, with a replay of each player.

Anyone who can see a match can watch it live, on the site or from inside the map in the game.

## What's in here

```
site/     the website, the match server and the worker that fetches scores
pc/       the PCVR mod (C#, BSIPA)
quest/    the Quest mod (C++, Scotland2)
```

The mods and the server talk over a websocket. The messages are described in [PROTOCOL.md](site/packages/mod/protocol/PROTOCOL.md), so the mods can also be used with your own site.

The stream overlay is its own repo: [BSOverlayKit](https://github.com/TreyoDev/BSOverlayKit).

## Building

- **Site:** `cd site`, copy `.env.example` to `.env`, fill it in, then `docker compose up -d`. More in [site/README.md](site/README.md).
- **PC:** `GAME="/path/to/Beat Saber" pc/build.sh`. Needs mono and a modded game with BSML and SongCore.
- **Quest:** `quest/build.sh`. Needs cmake, ninja and Android NDK 27.

`release.sh` builds, signs and publishes both.

## Where it stands

The mods are in beta. Both have been used in real matches, with PC and Quest 2 players in the same songs. Other Quest models haven't been tried yet.
