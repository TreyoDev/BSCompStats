# One Fifteen protocol, version 1

One WebSocket per game: `wss://bs.treyo.dev/mod/ws`. Text messages, one JSON object each, told apart by `type`. The schemas are
`../src/protocol.ts`; `examples/` has one or more of every message. The server, the PC mod and the Quest mod must all read them
(`server.*.json` is what the server says, `game.*.json` what a game says). Ignore fields and types you do not know.

## Three ideas

1. **The server sends the whole state, every time.** A game acts on the newest `state` alone and never needs an earlier one.
2. **Everything has an id.** A run is one start of a map. A result has its own id. Seeing either twice does nothing.
3. **A song is never touched.** Once it has begun, the only thing that may end it early is its run's id in `stopped`.

## Connecting

- The key goes in the header `Authorization: Bearer of15_...`. Never in the address, never in a log. No key yet: no header.
- First message: `hello`. `fresh` is true once per launch of the game. `runId` is the run the game is in (map loaded, held or
  playing), `unsent` the runs whose results are saved and still to be sent. The server answers `welcome`, then `state`.
- `update`: this mod is too old. Show the message and stop reconnecting.
- `unlinked`: the key is no longer good. Forget it, keep unsent results. **Only this message says so**: a refused or failed
  connection never does. If a song is on, let it finish first.
- Send `ping` every 2 seconds; the server drops a game it has not heard from in 10. A game that has heard nothing for 10 seconds
  reconnects. Wait 1, 2, 4, then 5 seconds between tries, with some randomness, for as long as the game runs.
- Clock: `server time = time + (now - t) / 2` from the `pong` with the shortest round trip of the last ten or so. Do not change the
  clock once a run's `startAt` has been taken up.

## Linking

`link.new` gets `link.code` with a code to show. When someone types it on the site: `linked` with the key. Save it, reconnect with
it. After a lost connection send `link.resume` with the `linkId` and `secret`. `link.asked`: an organiser still has to say who this
is. `link.expired`: ask for a new code. `unlink` is the player's own "Not you?".

`active: false` in `state`: the player has another game open and that one is in use. `take` ("Use this game") changes that.

## Playing a run

`state.run`, when `mine` is true:

| Server says | The game does | The game says (`progress`) |
| --- | --- | --- |
| `phase: loading` | Get the map if it is missing, check its hash, load it into memory | `downloading` (with `percent`), `loading`, `loaded`, or `failed` with one plain sentence |
| `enter: true` | Go into the song and **hold it before the first note** | `entering`, then `ready` once everything is in place |
| `startAt` is a number | Begin the song at that server time; if it has passed already, begin at once **from the beginning** | `playing` |
| its id is in `stopped` | Leave the song, back to the room | `result` with `end: "stopped"`, if the song had begun |
| the song ends | Save the result to disk, then send it. Back to the room | `result` |

- After reconnecting, say where the run stands again with `progress`.
- `failed` can be followed by another try: `loading`, `loaded`.
- `startAt` is set once and never changes. A game never skips ahead to catch up with it.
- `live` about four times a second while playing. Not saved, not repeated.
- `result` goes out again on every connection until its `ack`. `counted: false` with a `reason` is final too.
- `score` is before modifiers. No Fail is always on; `failed` says it was needed, `shownScore` is what the results screen said.

## Files

With the same header: `GET /mod/maps/<hash>.zip` and `GET /mod/covers/<hash>`, for maps the tournament uses.
