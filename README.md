# One Fifteen

Runs Beat Saber tournaments: a website for organisers and players, and a mod for PCVR and Quest that plays the matches. Named after the most points you can get for one block.

It started as a stats site for the MSU Beat Saber league. It runs at [bs.treyo.dev](https://bs.treyo.dev).

## Getting the mod

Take it from [the newest release](https://github.com/TreyoDev/one-fifteen/releases/latest). Both are for Beat Saber 1.40.8.

- **PC:** unpack the zip into your Beat Saber folder. You also need BSIPA, BeatSaberMarkupLanguage and SongCore.
- **Quest:** install the qmod with your mod manager. It brings what it needs.

Then open One Fifteen in the game's menu. It shows a code: type it on the site under Your game.

The mod asks once whether it may update itself. If you say no, it only tells you when there is a newer version.

## How a match goes

1. The organiser sets up teams, map pools and matches on the site.
2. Teams pick and ban. Everyone sees it on the site and in the game.
3. The organiser loads the map, and it opens for every player by itself.
4. The song starts at the same moment for everyone. It can't be paused.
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

`release.sh` builds, signs and publishes both. The mods are in beta, and the Quest one hasn't been tried on a headset yet.
