using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace OneFifteen.Core
{
    /// <summary>What the session needs of the game. Everything here happens on the game's own thread.</summary>
    public interface IGame
    {
        /// <summary>In the menu, nothing else going on: a song can be started.</summary>
        bool CanEnter { get; }
        /// <summary>In a song that is not ours: nothing is to be loaded or sent meanwhile.</summary>
        bool InOtherSong { get; }
        /// <summary>Gets the map if it is missing, checks it is the right one and loads it. `done(null)` when it is in memory, else why not.</summary>
        void Load(Run run, Action<int> percent, Action<string> done);
        /// <summary>Goes into the song and holds it before the first note, then calls Session.Ready.</summary>
        void Enter(Run run);
        /// <summary>The held song begins at this moment (Clock.Local). Said once per song.</summary>
        void BeginAt(double local);
        /// <summary>Back to the menu: an organiser stopped it, or it was still held and there is nothing to wait for.</summary>
        void Leave();
    }

    /// <summary>What says hello.</summary>
    public sealed class Mod { public string version, platform, gameVersion; }

    /// <summary>
    /// Decides what the game does. Every decision follows from the newest state the server sent and from what the game is doing; no earlier
    /// message matters. Once a song has begun the only thing that ends it is its run being stopped by an organiser.
    /// </summary>
    public sealed class Session
    {
        public const int Protocol = 3;
        enum Song { None, Entering, Held, Beginning, Playing, Over }

        readonly IGame game;
        readonly Store store;
        readonly Connection connection;
        public readonly Clock Clock = new Clock();
        readonly Mod mod;
        volatile bool left;
        volatile Account account;

        sealed class Account { public string id, name; }

        volatile string runForHello;
        /// <summary>The run whose held song was left, until the server is known to have heard it. It may still count this game as ready there.</summary>
        volatile string leftRun;
        volatile bool fresh = true;

        Song song;
        Run songRun;
        string loading, loaded, failedRun, failedWhy;
        bool stopping, stoppedByOrganiser;
        double retryAt, lookAgain, heldAlone, overAt;
        string steppedOut, accountStore;
        Recorder recorder;
        long startedAt;
        string said;
        readonly HashSet<string> over = new HashSet<string>();
        string linkId, linkSecret;

        /// <summary>Held without a connection for this long: back to the room.</summary>
        public double HeldAloneMs = 60000;
        const double PictureKeptMs = 120000;

        // ---- for the screens
        public State State { get; private set; }
        public bool Connected => connection.Open;
        public bool Linked => store.Key != null;
        /// <summary>Shown while this game is not linked.</summary>
        public string Code { get; private set; }
        /// <summary>Someone typed the code, and an organiser has to say who they are.</summary>
        public string AskedBy { get; private set; }
        /// <summary>Set when this mod is too old: nothing else works then.</summary>
        public string TooOld { get; private set; }
        /// <summary>In a song of ours, from going in to coming out.</summary>
        public bool InSong => song != Song.None;
        public bool Holding => song == Song.Entering || song == Song.Held || song == Song.Beginning;
        public Run SongRun => songRun;
        /// <summary>The player left the held song by themselves: the room offers the way back in.</summary>
        public bool SteppedOut => steppedOut != null && State?.run?.id == steppedOut;
        /// <summary>A run of ours is on, or its map is on the way: nothing else may be open, and the site stays.</summary>
        public bool Busy => InSong || loading != null || OwnRun;
        bool OwnRun => State?.run is Run r && r.mine && (r.phase == "loading" || r.phase == "entering" || r.phase == "playing" || !over.Contains(r.id));
        public event Action Changed;

        // ---- looking around. None of it has a part in what the game does with a run
        /// <summary>What the site is called and has beyond playing. Null: an older server, and then there is nothing of all this.</summary>
        public Site Site { get; private set; }
        public bool Can(string what) => Site?.can != null && Site.can.Contains(what);
        /// <summary>What is open besides the player's own match. Null: nothing.</summary>
        public At LookingAt { get; private set; }
        /// <summary>What the server has said about that. Null: nothing yet.</summary>
        public Page Page { get; private set; }
        /// <summary>
        /// A press is on its way: nothing else is to be pressed until it is answered, or 8 seconds are over. When it worked, also until the page
        /// shows it: a second press on the old one would only get an error.
        /// </summary>
        public bool Acting => acting != null;
        /// <summary>Why the last press came to nothing.</summary>
        public string ActError { get; private set; }
        /// <summary>A run of ours has come, or a song: whatever else is open goes away, now. Said before its map is loaded.</summary>
        public event Action Closing;
        /// <summary>A press is let go of after this long without an answer. It is never sent again.</summary>
        public double ActMs = 8000;
        string acting, closedFor;
        double actedAt;
        bool acted;
        const double PageComesMs = 1500;
        /// <summary>For tests: every message as it is acted on.</summary>
        public event Action<Connection.Heard> Heard;

        public Session(IGame game, string dir, Uri server, string version, string platform, string gameVersion)
        {
            this.game = game;
            Server = server;
            store = new Store(dir);
            mod = new Mod { version = version, platform = platform, gameVersion = gameVersion };
            connection = new Connection(server, () => store.Key, Hello, Clock);
            Replays = new Replays(dir, FilesAt(server), () => store.Key, run => store.Unsent.Any(r => r.runId == run));
        }

        /// <summary>Where maps, covers and replays are: wss://host/mod/ws has them under https://host/mod.</summary>
        public static Uri FilesAt(Uri server)
        {
            var u = new UriBuilder(server) { Scheme = server.Scheme == "ws" ? "http" : "https" };
            u.Path = u.Path.Substring(0, u.Path.LastIndexOf('/'));
            return u.Uri;
        }

        public Connection Connection => connection;
        /// <summary>The address of the WebSocket.</summary>
        public Uri Server { get; }
        public Store Store => store;
        public Mod Mod => mod;
        public Replays Replays { get; }
        /// <summary>Sends the logs of whoever lets it. Set before Start; null: there are none.</summary>
        public LogSender Logs { get; set; }

        /// <summary>The game's own account, for organisers to see. Never used to tell who someone is.</summary>
        public void SetAccount(string id, string name, string from = null)
        {
            account = new Account { id = id, name = name };
            accountStore = from;
        }

        public void Start() { if (left) return; connection.Start(); Replays.Start(); Logs?.Start(); }
        /// <summary>Another site is gone to: this one does nothing any more. Stop has to follow.</summary>
        public void Leave() { left = true; Close(); connection.Stop(); }
        public void Stop() { connection.Stop(); Replays.Stop(); Logs?.Stop(); store.Finish(); }

        // on the connection's thread
        object Hello()
        {
            var first = fresh;
            fresh = false;
            var runId = runForHello == leftRun ? null : runForHello;
            return new { type = "hello", protocol = Protocol, mod, account, fresh = first, runId, unsent = store.Unsent.Select(r => r.runId).Take(50).ToArray() };
        }

        // ------------------------------------------------------------ from the screens

        public void Take() { Log.Info("Pressed: use this game"); connection.Say(new { type = "take" }); }
        public void Unlink() { Log.Info("Pressed: unlink"); connection.Say(new { type = "unlink" }); }

        /// <summary>Ready for the map, or not after all. Only while its run waits for the players, with the map there.</summary>
        public bool ReadyUp(bool on)
        {
            var run = State?.run;
            if (run == null || !run.mine || run.phase != "loading" || loaded != run.id || !State.active || !Can("ready")) return false;
            Log.Info("Pressed: " + (on ? "ready" : "not ready"));
            connection.Say(new { type = "ready", runId = run.id, ready = on });
            return true;
        }

        /// <summary>Opens a page, or none. Not while anything of ours is on, nor in any song.</summary>
        public bool Look(At at)
        {
            if (at != null && (left || !Linked || !Can("look") || Busy || game.InOtherSong)) return false;
            if (at == null ? LookingAt == null : at.Same(LookingAt)) return true;
            LookingAt = at;
            Page = null;
            acting = ActError = null;
            connection.Looking = at != null;
            Log.Info(at == null ? "Pages closed" : "Page: " + at.page + " " + at.id);
            connection.Say(new LookMessage { at = at });
            return true;
        }

        /// <summary>
        /// A press on what the open page offers an organiser, or the player's own match its captain. Sent once: whether it worked, `done` says or
        /// what comes next shows.
        /// </summary>
        public bool Act(Manage on, Can what)
        {
            var match = LookingAt == null ? State?.match : LookingAt.page == "match" && Page?.match?.id == LookingAt.id ? Page.match : null;
            if (Acting || match == null || on == null || on != (LookingAt == null ? State.manage : Page.manage) || !on.can.Contains(what) || !Can("manage")) return false;
            ActError = null;
            var m = new ActMessage { id = Guid.NewGuid().ToString(), matchId = match.id, action = what.action, mapId = what.mapId, runId = what.runId };
            Log.Info("Pressed: " + what.action + " " + (what.mapId ?? what.runId) + " in match " + m.matchId);
            if (what.action == "pick" || what.action == "ban" || what.action == "undo") m.after = on.after;
            if (connection.Say(m)) { acting = m.id; actedAt = Clock.Local; acted = false; }
            else ActError = "No connection";
            Changed?.Invoke();
            return acting != null;
        }

        /// <summary>Everything that is open besides the player's own match goes, and does not come back by itself.</summary>
        void Close()
        {
            // nothing is open in a song of ours, and letting go of pictures is not for a moment in it
            if (InSong) return;
            // a fault there must not reach what we do about a run
            try { Look(null); Closing?.Invoke(); }
            catch (Exception e) { Log.Warn("Not everything was closed: " + e); }
        }

        /// <summary>The player wants out of the held song. Once it has begun there is no way out but the end, or an organiser.</summary>
        public void StepOut()
        {
            if (song != Song.Held) return;
            Log.Info("The player left the held song");
            steppedOut = songRun.id;
            Out();
        }

        /// <summary>The game is in place but has no sound to play: out again, and not in by itself.</summary>
        public void NoSound()
        {
            if (song != Song.Entering) return;
            Log.Warn("The song has no sound: out again");
            steppedOut = songRun.id;
            Out();
        }

        public void StepIn() { Log.Info("Pressed: go in"); steppedOut = null; Decide(); Changed?.Invoke(); }

        // ------------------------------------------------------------ every frame

        public void Tick()
        {
            if (left) return;
            var changed = false;
            if (LookingAt != null && game.InOtherSong) { Close(); changed = true; }
            if (Acting && Clock.Local - actedAt > (acted ? PageComesMs : ActMs)) { acting = null; ActError = acted ? null : "No answer"; changed = true; }
            while (connection.TryHear(out var h))
            {
                changed = true;
                if (h.opened) Opened();
                else if (h.closed && Acting) { acting = null; ActError = acted ? null : "Connection lost"; }
                else if (h.page != null) { if (h.page.at?.Same(LookingAt) == true) { Page = h.page.page; if (acted) acting = null; } }
                else if (h.message != null) Hear(h.message, h.state);
                Heard?.Invoke(h);
            }
            // waiting for the menu to come free, or for another try at a map
            var now = Clock.Local;
            if (changed || (State?.run != null && !InSong && now >= lookAgain)) { lookAgain = now + 100; Decide(); }
            if (changed) Changed?.Invoke();

            if (song != Song.Held || Connected) heldAlone = now;
            else if (now - heldAlone > HeldAloneMs && !stopping) { Log.Warn("Held without a connection for too long"); Out(); }
            if (!InSong && connection.Picture != null && now - overAt > PictureKeptMs) connection.Picture = null;
            var quiet = !InSong && loading == null && loaded == null && !game.InOtherSong;
            Replays.Quiet(quiet);
            Logs?.Quiet(quiet && !OwnRun);
        }

        void Out()
        {
            if (stopping) return;
            stopping = true;
            // said now: the way back to the menu takes a while, and nobody may be started without them meanwhile
            if (song != Song.Playing)
            {
                leftRun = songRun.id;
                Say(songRun.id, "left");
            }
            game.Leave();
        }

        void Opened()
        {
            said = null;
            foreach (var r in store.Unsent) connection.Say(r);
            Replays.Sooner();
            Logs?.Sooner();
        }

        void Hear(ServerMessage m, State state)
        {
            switch (m.type)
            {
                case "welcome":
                    Log.Info("Welcome: " + (m.linked ? "linked" : "not linked") + ", site " + m.site?.name + " [" + (m.site?.can == null ? "" : string.Join(" ", m.site.can)) + "]");
                    if (!m.linked && store.Key == null) AskForCode();
                    // the key works: only now is the code done with. A key the server made anew meanwhile is asked for again
                    if (m.linked) linkId = null;
                    Site = m.site;
                    // the server has forgotten what was open
                    if (LookingAt != null && !(m.linked && Can("look"))) Close();
                    else if (LookingAt != null) connection.Say(new LookMessage { at = LookingAt });
                    break;
                case "done":
                    if (m.id != acting || acted) break;
                    if (m.ok) { acted = true; actedAt = Clock.Local; }
                    else acting = null;
                    Log.Info(m.ok ? "Done" : "Not done: " + m.error);
                    ActError = m.ok ? null : m.error ?? "Not done";
                    break;
                case "update":
                    TooOld = m.message;
                    Log.Warn("This mod is too old: " + m.message);
                    // else Back would first go through pages that nobody sees
                    Close();
                    connection.Stop();
                    break;
                case "link.code":
                    Log.Info("A code to link with is shown");
                    linkId = m.linkId;
                    linkSecret = m.secret;
                    Code = m.code;
                    AskedBy = null;
                    break;
                case "link.asked":
                    AskedBy = m.by;
                    Log.Info("The code was typed; an organiser has to say who it is");
                    break;
                case "link.expired":
                    Log.Info("The code ran out");
                    linkId = null;
                    AskForCode();
                    break;
                case "linked":
                    // it becomes part of every request
                    if (m.key == null || !Regex.IsMatch(m.key, @"^[\x21-\x7e]{1,200}\z")) { Log.Warn("A key that cannot be one"); break; }
                    Log.Info("Linked");
                    Code = AskedBy = null;
                    store.SaveKey(m.key);
                    connection.Again();
                    break;
                case "unlinked":
                    Log.Warn("Unlinked");
                    // a song that is on is left alone; its result waits on disk for the next key
                    store.SaveKey(null);
                    Logs?.Forget();
                    State = null;
                    Close();
                    AskForCode();
                    break;
                case "ack":
                    store.Confirmed(m.id);
                    Replays.Sooner();
                    Logs?.Sooner();
                    Log.Info(m.counted ? "The result arrived and counts" : "A result was not counted: " + m.reason);
                    break;
                case "state":
                    // both become names of files, and not every site is ours
                    if (state.run != null && !Fit(state.run)) { Log.Warn("A run without a proper id or map is left alone"); state.run = null; }
                    // a captain's press shows in their own match. And what was wrong with one is no longer so once the step is another
                    if (LookingAt == null)
                    {
                        if (acted) acting = null;
                        if (state.manage?.after != State?.manage?.after) ActError = null;
                    }
                    State = state;
                    // (a song that is on has no use for it)
                    if (song != Song.Beginning && song != Song.Playing) Note(state);
                    // once, when it comes: then nothing can be opened until it is over
                    var own = OwnRun ? state.run.id : null;
                    if (own == null || !game.InOtherSong) { if (own != null && own != closedFor) Close(); closedFor = own; }
                    if (leftRun != null && state.run?.id == leftRun && state.run.players.Any(p => p.id == state.you?.id && p.state != "entering" && p.state != "ready")) leftRun = null;
                    break;
                case "error":
                    Log.Warn("The server said: " + m.message);
                    break;
            }
        }

        string noted, notedRun;
        /// <summary>For the log: whose game this is and what the run is at, when it has changed.</summary>
        void Note(State s)
        {
            var who = "This is " + s.you?.name + " (" + s.you?.id + "), match " + s.match?.id + (s.active ? "" : ", another game is in use");
            if (who != noted) Log.Info(noted = who);
            var r = s.run;
            var what = r == null ? "No run" : "Run " + r.id + ": " + r.phase + (r.enter ? ", go in" : "") + (r.mine ? "" : ", not ours") + ", map " + r.hash + " " + r.mode + " " + r.difficulty
                + (r.players == null ? "" : ", " + string.Join(", ", r.players.Select(p => p.id + " " + p.state)));
            if (r?.startAt is long at) what += ", begins at " + at;
            if (what == notedRun) return;
            notedRun = what;
            Log.Info(what);
        }

        static bool Fit(Run r) => r.id != null && r.hash != null && Regex.IsMatch(r.id, @"^[A-Za-z0-9_-]{1,64}\z") && Regex.IsMatch(r.hash, @"^[0-9A-Fa-f]{40}\z");

        void AskForCode()
        {
            Code = null;
            AskedBy = null;
            if (linkId != null) connection.Say(new { type = "link.resume", linkId, secret = linkSecret });
            else connection.Say(new { type = "link.new" });
        }

        void Say(string runId, string state, string error = null, int? percent = null)
        {
            var now = runId + state + error + percent;
            if (said == now) return;
            if (connection.Say(new { type = "progress", runId, state, error, percent })) said = now;
        }

        // ------------------------------------------------------------ what the game does

        void Decide()
        {
            var run = State?.run;
            if (InSong)
            {
                if (song == Song.Over || (song == Song.Entering && !stopping)) return;
                if (State != null && State.stopped.Contains(songRun.id)) { if (!stoppedByOrganiser) Log.Info("An organiser stopped the map"); stoppedByOrganiser = true; Out(); return; }
                if (stopping)
                {
                    // on the way out: a start that comes now is not taken up
                    if (song != Song.Playing) Say(songRun.id, "left");
                    return;
                }
                // in a song nothing else the server says matters, except when it begins
                var ours = run != null && run.id == songRun.id && run.mine;
                // held for something that is gone: unlinked, over, or another map's turn
                if (song == Song.Held && !ours) { Log.Info("What it is held for is gone"); Out(); return; }
                if (!ours) return;
                if (song == Song.Playing) Say(run.id, "playing");
                else if (song == Song.Held)
                {
                    Say(run.id, "ready");
                    if (run.startAt is long at) Begin(at);
                }
                return;
            }
            if (State == null) return;

            if (run == null || !run.mine || !State.active || over.Contains(run.id)) { Forget(run); return; }

            if (loaded != run.id)
            {
                if (loading == run.id) return;
                if (game.InOtherSong) { Say(run.id, "failed", "In another song."); return; }
                if (!game.CanEnter) return;
                if (failedRun == run.id)
                {
                    Say(run.id, "failed", failedWhy);
                    if (Clock.Local < retryAt) return;
                }
                StartLoading(run);
                return;
            }
            if (!run.enter || SteppedOut) { Say(run.id, "loaded"); return; }
            // without a connection nobody could tell the song to begin
            if (!game.CanEnter || !Connected) return;
            songRun = run;
            song = Song.Entering;
            stopping = stoppedByOrganiser = false;
            Log.Info("Going into the song, run " + run.id);
            Say(run.id, "entering");
            game.Enter(run);
        }

        void Forget(Run run)
        {
            if (loaded == null || loaded == run?.id) return;
            loaded = null;
            runForHello = null;
        }

        void StartLoading(Run run)
        {
            Log.Info("Loading the map, run " + run.id);
            var from = Clock.Local;
            loading = run.id;
            loaded = failedRun = null;
            runForHello = null;
            Say(run.id, "loading");
            // (done when the run came, unless that was in a song of the player's own)
            if (closedFor != run.id || LookingAt != null) { closedFor = run.id; Close(); }
            game.Load(run,
                percent => { if (loading == run.id) Say(run.id, "downloading", null, percent); },
                error =>
                {
                    if (loading != run.id) return;
                    loading = null;
                    if (error == null) { Log.Info("Loaded in " + (int)(Clock.Local - from) + " ms"); loaded = run.id; runForHello = run.id; Say(run.id, "loaded"); }
                    else
                    {
                        Log.Warn("The map did not load: " + error);
                        failedRun = run.id;
                        failedWhy = error;
                        retryAt = Clock.Local + 5000;
                        Say(run.id, "failed", error);
                    }
                    Decide();
                    Changed?.Invoke();
                });
        }

        /// <summary>The game stands before the first note.</summary>
        public void Ready()
        {
            if (song != Song.Entering) return;
            song = Song.Held;
            Log.Info("Held before the first note. The clock: " + Clock.Tell());
            leftRun = null;
            Decide();
            Changed?.Invoke();
        }

        double beginsAt;
        void Begin(long startAt)
        {
            song = Song.Beginning;
            // taken over once: whatever the clocks learn later does not move it
            beginsAt = Clock.ToLocal(startAt);
            Log.Info("Begins in " + (int)(beginsAt - Clock.Local) + " ms");
            game.BeginAt(beginsAt);
        }

        /// <summary>Room to take the song down in, made while it is held. Call Began or it is thrown away.</summary>
        public Recorder Record() => recorder = new Recorder(songRun.id, () => Clock.Server, Replays.Save);

        /// <summary>The song has begun, as `about` says.</summary>
        public void Began(About about = null)
        {
            if (!InSong) return;
            song = Song.Playing;
            startedAt = Clock.Server;
            Log.Info("Began, " + (int)Math.Round(Clock.Local - beginsAt) + " ms after the moment agreed");
            if (recorder != null && about != null)
            {
                about.version = mod.version; about.platform = mod.platform; about.gameVersion = mod.gameVersion;
                about.playerId = account?.id; about.playerName = account?.name; about.store = accountStore;
                about.startedAt = startedAt;
                recorder.Begin(about);
                connection.Picture = recorder.Picture;
            }
            Say(songRun.id, "playing");
        }

        /// <summary>The numbers of now, a few times a second. Lost without harm when there is no connection.</summary>
        public void Live(Live live)
        {
            if (song != Song.Playing) return;
            live.runId = songRun.id;
            connection.Say(live);
        }

        /// <summary>The song that had begun is over, however it ended. The result is on its way to the disk when this returns; the way back to the menu may still take a while.</summary>
        public void Finished(Result r)
        {
            if (song != Song.Playing) return;
            song = Song.Over;
            over.Add(songRun.id);
            r.id = Guid.NewGuid().ToString();
            r.runId = songRun.id;
            r.hash = r.hash ?? songRun.hash;
            if (stoppedByOrganiser) r.end = "stopped";
            r.startedAt = startedAt;
            r.endedAt = Clock.Server;
            runForHello = null;
            Log.Info("Over: " + r.end + ", " + r.score + " of " + r.maxScore + (r.failed ? ", No Fail was needed" : "") + ", " + r.misses + " misses, " + r.badCuts + " bad cuts, at " + (int)r.songTime + " s" + (r.pauses > 0 ? ", PAUSED " + r.pauses + " times" : "") + (Connected ? "" : ", without a connection"));
            store.Add(r, () => connection.Say(r));
            recorder?.End(r);
            recorder = null;
        }

        /// <summary>Back in the menu. Without Finished before it the song never began.</summary>
        public void Ended()
        {
            if (!InSong) return;
            var run = songRun;
            Log.Info("Back in the menu");
            if (song != Song.Over)
            {
                Log.Info("The song " + (song == Song.Playing ? "ended without a result" : "never began") + (stoppedByOrganiser ? ": an organiser stopped it" : ""));
                // still wanted, unless it was stopped. The map is loaded afresh.
                if (stoppedByOrganiser || song == Song.Playing) over.Add(run.id);
                Say(run.id, "left");
            }
            recorder?.Drop();
            recorder = null;
            song = Song.None;
            songRun = null;
            stopping = stoppedByOrganiser = false;
            loaded = null;
            runForHello = null;
            overAt = Clock.Local;
            Decide();
            Changed?.Invoke();
        }
    }
}
