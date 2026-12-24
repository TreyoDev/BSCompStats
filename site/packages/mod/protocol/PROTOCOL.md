# One Fifteen protocol, version 3

One WebSocket per game: `wss://bs.treyo.dev/mod/ws`. Text messages, one JSON object each, told apart by `type`. The one binary
message is the live picture, below. The schemas are `../src/protocol.ts` and `../src/play.ts`; `examples/` has one or more of
every message, and everyone must read those meant for them. Ignore fields and types you do not know.

| Examples | What |
| --- | --- |
| `game.*.json`, `server.*.json` | What a game says, what the server says to a game |
| `play.*.bin` with a `.json` beside it | A batch of the live picture, and what is in it. `play.bad.*.bin` must be refused, without harm |
| `replay.*.json`, `replay.bsor` | The server's answers about a replay, and a whole small replay |
| `plays.bin`, `plays.json` | `replay.bsor` as a finished map to watch, and the list of batches in it |
| `viewer.*`, `feed.*.json` | What a viewer says and `viewer.batch.bin` it gets, what the server says to it |

`../make-examples.py` writes them all.

**Versions.** 2 added the live picture and replays, 3 looking around, organisers' controls and other sites; nothing older changed. A mod says in `hello` what it speaks. The server goes on
serving 1: such a game plays and scores as before, viewers get its `live` numbers and no picture. A mod sends the new things only
when the server asks (`live.send`, `wanted`), so a new mod on an old server is fine too. When the tournament is to require 2, the
server's oldest version goes up and older mods get `update`.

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
- The server closes the connection when it could not store something (code 1011). Reconnect as after any lost connection and say it
  all again: `progress`, and every `result` without an `ack`.
- A tournament shows up in the mod only once a site admin has allowed that (`Tournament.modAllowed`).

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

- **Ready** (`ready` in `site.can`; older servers have neither the word nor the fields): while `phase` is `loading` and the game has said `loaded`, the
  player has a Ready button. It sends `{"type": "ready", "runId", "ready": true}`, and with `false` takes it back. The answer is the next `state`:
  `readied` on each of the run's `players`. It is lost when the map has to be loaded again. With `run.autoStart` the song starts by itself once everyone
  is `readied` and connected; without it an organiser starts it as always, and `readied` only tells them. An organiser can start either way.
- After reconnecting, say where the run stands again with `progress`.
- `failed` can be followed by another try: `loading`, `loaded`.
- A held song (entered, not begun) ends the same way when its run is gone altogether, because its match was deleted or the game
  unlinked: the server puts its id in `stopped`. A game that is held and gets a new `state` without its run, or `unlinked`, goes
  back to the room by itself too. A song that has begun plays on.
- `waived: true` on one of the run's `players`: an organiser started without them, nobody waits for them any more. Optional: older servers
  leave it out, and then only `waitingFor` tells.
- `startAt` is set once and never changes. A game never skips ahead to catch up with it.
- `live` ten times a second while playing: in the first frame of every tenth of a second of the song, so that all players' are of the same moments (before mod 0.1.3: four times a
  second, at any moment). Not saved, not repeated. Sent beside the live picture, not instead of it: it is
  there at once, even while the picture is still catching up. `misses` counts bad cuts too.
- `result` goes out again on every connection until its `ack`. `counted: false` with a `reason` is final too.
- `score` is before modifiers. No Fail is always on; `failed` says it was needed, `shownScore` is what the results screen said.

## Who leads

`match.scoring` says what a map is decided on, and the server says who won it (`winnerId`). A game that shows who leads while a map is
played works it out the same way, always from everybody's numbers of one moment:

- A failed run counts half its score and half its accuracy, or in full where `doubleFails` is true.
- `ACCURACY`: a team's scores added up.
- `MATCH_POINTS`: each player's accuracy so far goes through the curve, and **then** the team's are averaged. The team with more score can be
  the one behind. `raw(acc) = 1 / (1 + padding - acc) + slope * acc`, and
  `points(acc) = perfectPoints * (raw(acc) - raw(0)) / (raw(perfectAcc) - raw(0))`, with `perfectAcc` from the run's map, or 1 where it is left out.

Older servers leave `scoring` out: then scores are added up, and a failed one is halved.

## Looking around (3)

`welcome.site` says what the site is called and what it has: `look`, `watch`, `manage`, `logs`, `beside`, `ready`. A mod shows only those parts, and none when it
is left out. Nothing here has any part in playing a match: `state` alone decides that.

- `look` says what the player has open: `home`, a `tournament`, a `match`, or null for nothing. One at a time; the newest counts. The
  answer is `page`, whole, with the `at` it belongs to, and again whenever something in it changes, at most once a second. A page for
  another `at` than the one open now is thrown away. Say `look` again after every connect.
- **A game in a song, its own included, looks at nothing**: it sends `look` null before it enters, and the server sends no `page` to a
  game that is held or playing. When the player's own run appears (`state.run.mine`), the mod leaves whatever is open and shows the room.
- What is listed: public tournaments, those the player is on a team of, and those this game may run. An unlisted match only to who is in
  it or may run it. A side's lineup that is hidden on the site is hidden here. `gone` stands for "no such thing" and "not for you" alike.
- A match's page says for each map whose play of it can be watched from beginning to end: `plays`, player ids, and `matchMapId` to ask for
  them with. Both are left out when there is nobody's. See "Finished maps".
- Texts come from whoever made the tournament: show them as plain text, never as markup.

## Organisers (3)

**A game may run matches only when the owner of the account said so on the site, for that one game** ("Let this game run matches"),
and then only what that account may do in that tournament at that moment. Being linked to a player who is an organiser is not enough:
organisers link games to players themselves, and could give their own game somebody else's rights.

`page.manage` lists what can be pressed now, with its label and, in `sure`, the question to ask first. The mod draws these and works
nothing out itself. `act` says what was pressed, with an id made for that press; `done` answers it. `after` is the number of picks and
bans that were on screen, `runId` the run: when either is no longer so, the answer is an error and nothing happens. The same id twice
does nothing twice. A press is never sent again by itself: after a lost connection the page shows what is so.

## Captains (3)

`state.manage` is there when the player is their team's captain, it is their team's turn, and the match lets captains pick and ban. It has
the form of `page.manage`, with nothing in it but the picks or bans of that turn, each with a `sure` to ask first, and is pressed with the same `act`, from the room, with no
page open. Nothing has to be allowed on the site first. It counts only for a game that was linked by the player's own account or by an
organiser of that tournament. Older servers and matches where only organisers pick leave it out.

## Other sites (3)

A mod knows bs.treyo.dev. A player can add another site by its host name; it is `wss://<host>/mod/ws`, always over TLS (plain `ws://` for
localhost only), and everything else is on that same host. **Each site has its own key and its own saved results, and none is ever sent
to another.** One site is in use at a time; changing it is not possible while a run is loaded, held or playing. The code screen shows
the host of the site in use.

## Files

With the same header: `GET /mod/maps/<hash>.zip` and `GET /mod/covers/<hash>`, for maps the tournament uses.

`GET /mod/pictures/<picture>`: a team's logo (PNG, clear where it is not square) or a player's picture (JPEG), always 128 x 128 and a few
KB. `picture` is in `state`, on `match.teams[]` and their `players[]`; null when there is none, left out by older servers. It is only an
id: a new picture has a new one, so a game may keep what it has for as long as it likes. A game gets those of the match it shows and of
the pages it has had open on this connection, no others. A tournament's is the cover of its first map (JPEG). 404: not there, show the screen without it and say nothing. `logo` and `avatar` are where the site has them: a game never
fetches from there. No downloads, decoding or textures while a song is on.

## Replays

The mod records every run it plays as an open BSOR file (`.bsor`), keeps it on its own disk, and gives it to the server afterwards.
The server says whether it wants it. It belongs to a run by the id in the address and to a player by the key, and by nothing else:
the ids and names in the file are never used for that.

With the key in the header, as always:

- `GET /mod/replays/<runId>`: is it wanted? Ask before sending. Also how to find out what became of one whose answer got lost.
- `PUT /mod/replays/<runId>` with the file as the body, `Content-Length` (required, at most 32 MB: 33554432 bytes) and `X-Sha256` (the
  file's SHA-256, 64 lower-case hex digits). Not compressed, not chunked.

Both answer with JSON:

| `status` | Means | The mod |
| --- | --- | --- |
| `wanted` | GET only. The server does not have it and would keep it | Sends it |
| `kept` | It is on the server's disk, with this `sha256` | Done |
| `not-kept` | It will not be kept; `reason` says why in one sentence | Done. Never sends it again |
| `again` | Not now, `reason` says why | Tries again later |

**Only `kept` and `not-kept` end it.** No answer, an answer that is not this JSON, or `again`: try again later, whatever the HTTP code.

What the server answers, in this order:

| Case | HTTP | `status` |
| --- | --- | --- |
| No good key | 401 | `again`. The file waits. As everywhere, only `unlinked` says the key is gone |
| This player was not in that run | 200 | `not-kept` |
| There is one for this run and player, or an admin deleted it | 200 | `kept` if it is the same file (or a GET), else `not-kept`: the first one stays. Deleted: `not-kept` |
| An organiser stopped the run | 200 | `not-kept` |
| The tournament does not store replays | 200 | `not-kept` |
| The run's result is not here yet | 409 | `again` |
| PUT without `Content-Length` | 411 | `again` |
| Larger than 32 MB | 413 | `not-kept` |
| The body does not match `X-Sha256` | 400 | `again` |
| Not a BSOR, or its map hash, difficulty or mode is not the run's | 200 | `not-kept` |
| Disk full, database away, two uploads at once from this player, too many in all | 503 | `again` |
| All well | 200 | `wanted` to a GET, `kept` to a PUT, once the file is safely on the disk |

- The tournament's permission (`Tournament.storeReplays`) is read afresh for every GET, and again for a PUT at the moment of
  writing. A replay that may not be kept is never written to the server's disk, not even to a temporary file: hold it in memory.
- A run that did not count (failed, left) is kept like any other. The same PUT twice makes one replay.
- The mod: write the file beside its final name and move it, off the game's main thread. Send only while no song is loaded, held or
  playing, one at a time, after the run's `result` has its `ack`. If a song is about to load, break off. Between tries wait
  5, 15, 60, then 300 seconds, with some randomness, and try again after each reconnect and each start of the game.
- On the player's disk: `<runId>.bsor`. Those still to be sent are kept for 30 days. Of the rest, keep the newest 500 MB.

### What goes into the file

Little-endian. A string is an int32 byte count and UTF-8. `f` is a float32, `i` an int32. Starts with `i` 0x442D3D69 and the byte 1,
then the sections, each a byte (0 to 5) and its content:

- **0, info**: strings mod version, game version, time the song began (Unix seconds, as text), player id, player name, platform
  (`steam`, `oculuspc`, `oculus`), tracking system, headset, controller, map hash (upper case), song name, mapper, difficulty
  (`ExpertPlus`); `i` score; strings mode, environment, modifiers (`,` between them); `f` jump distance; byte left-handed; `f` player
  height, start time (0), fail time, speed (0). The score is the result's `shownScore`, and `NF` is there only when it was needed:
  that is how other tools read these files. Fail time is 0 unless the song ended there. The id is what the game itself reports.
- **1, frames**: `i` count, then each `f` song time, `i` frames a second, and head, left saber, right saber: position x y z, rotation
  x y z w, all `f`. One for every frame drawn, 120 a second at most.
- **2, notes**: `i` count, then each `i` note id, `f` time of the event, `f` the note's own time, `i` kind (0 good, 1 bad, 2 miss, 3
  bomb). For 0 and 1 also: bytes speed ok, direction ok, saber ok, cut too soon; `f` saber speed; `fff` saber direction; `i` saber (0
  left, 1 right); `f` time deviation, `f` direction deviation; `fff` cut point; `fff` cut normal; `f` distance to centre, `f` angle,
  `f` rating before, `f` rating after. The note id is (scoring type + 2) x 10000 + lane x 1000 + layer x 100 + colour x 10 + direction;
  a bomb has colour 3 and direction 9.
- **3, walls**: `i` count, then each `i` lane x 100 + layer x 10 + width, `f` energy, `f` time, `f` the wall's own time.
- **4, heights**: `i` count, then each `f` height, `f` time. **5, pauses**: `i` count, then each int64 seconds, `f` song time.

Positions are metres in Unity's axes (left-handed: x right, y up, z forward), relative to the player's own origin, so a map that moves
the player around does not change them. The live picture uses the same ones.

## The live picture

Everything a viewer needs to draw a player: head and hands, every note, wall, score, combo and energy. It reaches viewers about 10
seconds late, so **it has to be complete, not quick**. A dropped connection must leave no hole.

The game cuts the song into batches numbered from 0 and keeps them all in memory until the song is over, so a missing piece can always
be had again. The server remembers what it has and says where to go on. A song is played once per run, so a run and a player name one
picture.

**The game**

- Record from the song's beginning, asked or not. Close a batch every 250 ms, also while paused, or sooner so that none is over 16 KB
  (16384 bytes). `seq` goes up by 1; a closed batch never changes. The last one, and only that, is marked last.
- Send nothing until this connection has brought `live.send` for the run. It means: send batch `next` and all after it, in order, as
  fast as the line takes them, new ones as they are closed. It can come again and with any `next`: go there. `next: null`: not wanted.
  Stop sending, until there is a number again. A new connection starts with nothing asked for.
- `live.have` only confirms: every batch before `next` has arrived. It is always behind what was sent; never go back because of it.
- Send at most 32 batches past the newest `next`, from either message. Text messages always go first. So a backlog never holds up a
  `ping` or a `result`.
- Keep them until `live.have` is past the last batch, or two minutes after the song, or the next run's song begins.
- Memory: about 4 KB a second, so 10 minutes are 2.5 MB. At 8 MB close with an `end` of `full` and record no more; the song and the
  replay go on. Nothing is dropped from the front.
- On the game's main thread only copy numbers into room set aside beforehand. Batches are built and sent on another thread.

**The server**

- Says `live.send` to a version 2 game when it says `playing`, and after `hello` for the run it is playing or came out of in the last
  two minutes, unless the last batch is here. Says `live.have` after every 8th batch, after the last one, and at the latest 1 second
  after a batch it has not confirmed.
- Takes a batch only from the game that plays the run, and only when `seq` is exactly `next`. A lower one is a repeat: ignore it. A
  higher one: ignore it and say `live.send` with the one it needs, at most once a second. So what it holds never has a hole.
- Keeps batches as they came, in memory only, **never on disk**: storing replays is another matter, with its own permission. Until 30
  minutes after the run, and 256 MB in all, oldest runs first. After a restart it has nothing, says
  `live.send` from 0, and gets it all again.
- `live.send` with null for a run an organiser stopped, or after a batch whose header it cannot read.

### The bytes

Little-endian throughout, no padding beyond what is listed, fields not always aligned (copy them out, do not cast a pointer). Song
times are int32 in units of 0.1 ms (10000 is one second) and may be below 0. Floats are IEEE 754 float32, never NaN or infinite: write
0 instead. Spare bytes are 0 and not looked at.

**Header**, 28 bytes and the run id:

| At | Type | |
| --- | --- | --- |
| 0 | u8 | 1: a batch |
| 1 | u8 | Bit 0: the last batch |
| 2 | u8 | n, the length of the run id, 1 to 64 |
| 3 | u8 | Spare |
| 4 | u32 | `seq` |
| 8 | f64 | Server time when it was closed, milliseconds |
| 16 | i32 | `from`: song time where it begins, the `to` of the batch before |
| 20 | i32 | `to`: song time where it was closed. While paused the same as `from` |
| 24 | u16 | Frames a second the game drew during it |
| 26 | u16 | Spare |
| 28 | n bytes | Run id, ASCII |

Then **sections** to the end of the message: u8 kind, u16 length in bytes, content. Each kind at most once, only if there is any,
lowest first. Skip a kind you do not know. A section longer than the rest of the message, or not a whole number of records, makes
the batch unreadable. Records are in the order they were made.

**1, begin**: JSON in UTF-8. In batch 0, always and only there. Fields as in `play.first.json`. `height` is in metres, `colors` the
player's own saber colours, or null when they use the map's.

**2, poses**, 44 bytes each, about 60 a second: the first frame drawn in each 1/60 s, every frame if the game draws fewer.

| At | Type | |
| --- | --- | --- |
| 0 | u16 | Song time after `from`, 0.1 ms |
| 2 | 7 x i16 | Head: position x y z in 1/4000 m, held within +-32767; rotation x y z w times 32767 |
| 16 | 7 x i16 | Left saber, the same |
| 30 | 7 x i16 | Right saber, the same |

**3, notes**, 84 bytes each. A cut note is sent once its swing is over and its cut final, so up to a second later than its `time`.

| At | Type | |
| --- | --- | --- |
| 0 | i32 | Song time it was cut or missed |
| 4 | f32 | The note's own time in seconds, exactly as in the game's note data |
| 8 | u8 | 0 good cut, 1 bad cut, 2 miss, 3 a bomb was hit |
| 9 | i8 | Colour: 0 left, 1 right, -1 bomb |
| 10 | i16 | Lane |
| 12 | i16 | Layer |
| 14 | i16 | Cut direction |
| 16 | i8 | Scoring type, the game's number |
| 17 | u8 | Gameplay type, the game's number (0 note, 1 bomb, 2 chain head, 3 chain link) |
| 18 | u8 | Saber: 0 left, 1 right |
| 19 | u8 | Bits: 1 speed ok, 2 direction ok, 4 right saber, 8 cut too soon |
| 20 | f32 | Saber speed |
| 24 | 3 x f32 | Saber direction |
| 36 | f32 | Time deviation |
| 40 | f32 | Cut direction deviation |
| 44 | 3 x f32 | Cut point |
| 56 | 3 x f32 | Cut normal |
| 68 | f32 | Distance to centre |
| 72 | f32 | Cut angle |
| 76 | f32 | Rating before the cut |
| 80 | f32 | Rating after the cut |

From 18 on all 0 for a miss or a bomb.

**4, numbers**, 24 bytes each. Whenever one of them changed, once a frame at most. They are the game's own, so a viewer never works out
a score itself.

| At | Type | |
| --- | --- | --- |
| 0 | i32 | Song time |
| 4 | u32 | Score, before modifiers |
| 8 | u32 | The most possible so far |
| 12 | u16 | Combo |
| 14 | u16 | Misses and bad cuts |
| 16 | u16 | Energy, 0 to 65535 |
| 18 | u8 | Multiplier: 1, 2, 4, 8 |
| 19 | u8 | Way to the next multiplier, 0 to 255 |
| 20 | u8 | Bit 0: No Fail was needed |
| 21 | 3 bytes | Spare |

**5, walls**, 24 bytes each, when the head goes into one: i32 song time, f32 the wall's own time, f32 its duration, i16 lane, i16 layer,
i16 width, i16 height, f32 energy at that moment.

**6, heights**, 8 bytes each: i32 song time, f32 height in metres. For players with automatic height.

**7, pauses**, 16 bytes each: f64 server time in milliseconds, i32 song time, u8 1 paused or 0 going on, 3 spare. No poses while paused.

**8, end**: JSON in UTF-8, `{"end":"clear"}`, or `fail`, `quit`, `stopped` as in `result`, or `full`. In the last batch, always and only
there. It comes after the last note's cut is final.

A game that crashes sends no last batch; `lost` in the run's players is how a viewer hears of it.

## Viewers

`wss://bs.treyo.dev/mod/watch`, with a site API key (`Authorization: Bearer bscs_...`, reading is enough) that may see the match. The
key stays in the overlay's server, which passes what it gets on to its pages unchanged; a page never has the key. No good key: 401.
50 viewers at most, 5 of them with keys of the same user: 429. A key is looked at again every minute; one that was taken back is closed with 4003, and trying again is no
use. 1011 and 1012 (the server restarts), or no code at all: reconnect, with `have`.

- The viewer says `watch` with the match, again after every connect and to change matches. `have` is what it has already.
- The server says `watching`: the run to show, now and whenever it changes. `run` is the newest that has not been stopped, also after it
  is over; null when there is none. Then, for every player of that run, all batches from where `have` ends (else from 0), then new
  ones as they come. A late viewer so gets the whole song so far, about 4 KB for each second of it and player.
- A batch for a viewer is binary: u8 2, u8 n, the player id (n bytes ASCII, 1 to 64), then the batch exactly as the game sent it. In
  order and without holes for each player. A lower `seq` than expected is a repeat.
- `numbers` four times a second: every player's latest `live`, of old mods too. For score displays that do not wait for the picture.
- **A game can watch too (3)**: the same address with its own key (`of15_...`). It may see what `look` would show it. One such connection for
  each game: a new one ends the old (4001). 100 at most, beside the 50 above. Its player in a song, on any game of theirs: refused with 409,
  or closed with 4002. `picture: false` in `watch`: only `watching` and `numbers`, for a score display.
- A game that watches holds the picture at least 10 seconds back, and closes this connection before its player's own run loads.
- **The others beside a player, while they play** (`beside` in `site.can`): the same connection with the header `X-Beside: 1`. It is open to a game in a song and
  is not closed for one, but gets only the run its own player is in, without that player; `run` is null for any other. Not when the player has turned it off. A game connects while it is held, before the song begins, and lets go of it when the song is over, before the result goes out. With
  the picture it stays 2 seconds behind. With `picture: false` it gets `numbers` as soon as those of all the others are new, 40 ms after the first at the latest, and shows the newest
  tenth of a second that everybody's are known of, its own player's too; who is more than 1.5 seconds behind is not waited for. The song never waits for it, and goes on as it is when it is lost.
- `ping` every 2 seconds, `pong`, 10 seconds of silence and reconnecting: as for games. As for games too, a connection that
  reads nothing while more and more waits for it is ended (a game's at 1 MB, a viewer's at 2 MB).
- A viewer that reads slowly gets its batches later. It never holds up a game or another viewer: with 256 KB waiting for it, the server
  adds no more until some have gone.

Drawing: the song may be shown up to the last batch's `to`; stay 2 seconds behind that at least, as cuts come late. Sort notes by
`time`. To line players up, compare song times; `at` and `to` of a batch, and the pauses, tie song time to real time. What to do when a
player's picture is not there yet is the viewer's business: it waits, a player never does.

## Finished maps (3)

`GET /mod/plays/<matchMapId>/<player id>` with the game's key in the header: somebody's whole play of a map, made from the replay the
site has kept, as the same batches a live picture has. `matchMapId` and the players are in a match's page, on `maps[]`; `id` there is the
pool's map, which other matches have too, and does not work here.

- Whose: the run that counts, where the site has a `.bsor` of it, from our mod or BeatLeader. A TournamentAssistant recording
  is not read, and one that is only linked to on another site is not fetched.
- For whom: a game that could open the match with `look`. In a private tournament only: the players of the match's two teams, and an
  account on its staff or viewers list (or a site admin's). On a game the player linked themselves or lets run matches; a player's also on
  one that such an account linked for them.
- The body is `application/octet-stream`, with `Content-Length`: a u32, little-endian, the length of a batch, then the batch, and so on to
  the end. Batch 0 has `begin`, the last one, and only that, `end`; nothing is missing between. 4 KB for each second of the song.
- Up to 6 at once for each player. It can take a second or two to begin. Close them before the player's own run loads.

| HTTP | |
| --- | --- |
| 200 | All of it |
| 401 | No good key. As everywhere, only `unlinked` says it is gone |
| 404 | No such play, or not for this game |
| 409 | The player's own run is on, from loading to its end, or they are in a song |
| 429, 503 | Too many at once, of this player or in all. Try again in some seconds |

A batch is what "The bytes" says. What a file does not have, or has differently:

- The run id is the `matchMapId`, the same for all players of the map. `at` is when it was played, so nothing to set a clock by.
- A batch is 250 ms of the song, less at its end. Where more happened at one moment than fits, another follows with `from` equal to `to`.
  A pause does not make batches of its own: its two records are together, and `at` goes on by how long it was.
- In `begin`: `modifiers` has `NF` only when it was needed, `colors` is null.
- `score`, `maxSoFar`, `combo`, `misses` and `multiplier` are worked out from the notes and are what the game counted. `energy` is too, but
  what standing in a wall cost is seldom in a file, so it can be a little high. When No Fail came in is then when that gets to 0, or with
  the last thing that happened if it never does.
- A wall's `duration` and `height` are 0, not known; its `energy` is 0 where the file has none that can be right.
- `end` is `clear`, `fail` or `quit`.

## Logs

`PUT /mod/logs/<id>`: what the mod has written down during one start of the game. Only where the player has said yes to it for this site, and
only to a site with `logs` in `site.can`. Off until then.

- `<id>` is a UUID (lower case) the game makes up when it starts. The same start is sent again as its log grows; the newest one replaces what was there.
- The body is `text/plain`, UTF-8, with `Content-Length`, at most 2 MB (2097152 bytes): the whole log of that start.
- `X-Game: <platform> <mod version> <game version>`, such as `pc 0.1.0 1.40.8`. The key in the header as always where the game is linked;
  a game that is not sends it without, for linking may be what goes wrong. Once it has come with a key it is that player's.
- 200 with `{"kept":true}`. Otherwise `{"error":"..."}`: 411 without a length, 413 too long, 429 too often or enough for today, 503 busy. 404: this site takes none.
- When: while no song is loaded, held or playing and none of the player's own is on, broken off when one comes; after connecting, after a result is confirmed, else at most
  every two minutes, and only when there is more than the server has. After the start of the game also the older ones that were not sent to their end: that is how a crash arrives.
- Not in it, ever: the key, the secret of a link, or a folder's name above the game's own (it may be a person's). The mod takes them out before sending.
- Only site admins read it. It is deleted 30 days after it last grew.
