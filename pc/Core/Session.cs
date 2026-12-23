using System;
using System.Collections.Generic;
using System.Linq;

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

    /// <summary>
    /// Decides what the game does. Every decision follows from the newest state the server sent and from what the game is doing; no earlier
    /// message matters. Once a song has begun the only thing that ends it is its run being stopped by an organiser.
    /// </summary>
    public sealed class Session
    {
        enum Song { None, Entering, Held, Beginning, Playing, Over }

        readonly IGame game;
        readonly Store store;
        readonly Connection connection;
        public readonly Clock Clock = new Clock();
        readonly Mod mod;
        volatile Account account;

        sealed class Mod { public string version, platform, gameVersion; }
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
        public event Action Changed;
        /// <summary>For tests: every message as it is acted on.</summary>
        public event Action<Connection.Heard> Heard;

        public Session(IGame game, string dir, Uri server, string version, string platform, string gameVersion)
        {
            this.game = game;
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
        public Store Store => store;
        public Replays Replays { get; }

        /// <summary>The game's own account, for organisers to see. Never used to tell who someone is.</summary>
        public void SetAccount(string id, string name, string from = null)
        {
            account = new Account { id = id, name = name };
            accountStore = from;
        }

        public void Start() { connection.Start(); Replays.Start(); }
        public void Stop() { connection.Stop(); Replays.Stop(); store.Finish(); }

        // on the connection's thread
        object Hello()
        {
            var first = fresh;
            fresh = false;
            var runId = runForHello == leftRun ? null : runForHello;
            return new { type = "hello", protocol = 2, mod, account, fresh = first, runId, unsent = store.Unsent.Select(r => r.runId).Take(50).ToArray() };
        }

        // ------------------------------------------------------------ from the screens

        public void Take() => connection.Say(new { type = "take" });
        public void Unlink() => connection.Say(new { type = "unlink" });

        /// <summary>The player wants out of the held song. Once it has begun there is no way out but the end, or an organiser.</summary>
        public void StepOut()
        {
            if (song != Song.Held) return;
            steppedOut = songRun.id;
            Out();
        }

        /// <summary>The game is in place but has no sound to play: out again, and not in by itself.</summary>
        public void NoSound()
        {
            if (song != Song.Entering) return;
            steppedOut = songRun.id;
            Out();
        }

        public void StepIn() { steppedOut = null; Act(); Changed?.Invoke(); }

        // ------------------------------------------------------------ every frame

        public void Tick()
        {
            var changed = false;
            while (connection.TryHear(out var h))
            {
                changed = true;
                if (h.opened) Opened();
                else if (h.message != null) Hear(h.message, h.state);
                Heard?.Invoke(h);
            }
            // waiting for the menu to come free, or for another try at a map
            var now = Clock.Local;
            if (changed || (State?.run != null && !InSong && now >= lookAgain)) { lookAgain = now + 100; Act(); }
            if (changed) Changed?.Invoke();

            if (song != Song.Held || Connected) heldAlone = now;
            else if (now - heldAlone > HeldAloneMs) Out();
            if (!InSong && connection.Picture != null && now - overAt > PictureKeptMs) connection.Picture = null;
            Replays.Quiet(!InSong && loading == null && loaded == null && !game.InOtherSong);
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
        }

        void Hear(ServerMessage m, State state)
        {
            switch (m.type)
            {
                case "welcome":
                    if (!m.linked && store.Key == null) AskForCode();
                    // the key works: only now is the code done with. A key the server made anew meanwhile is asked for again
                    if (m.linked) linkId = null;
                    break;
                case "update":
                    TooOld = m.message;
                    connection.Stop();
                    break;
                case "link.code":
                    linkId = m.linkId;
                    linkSecret = m.secret;
                    Code = m.code;
                    AskedBy = null;
                    break;
                case "link.asked":
                    AskedBy = m.by;
                    break;
                case "link.expired":
                    linkId = null;
                    AskForCode();
                    break;
                case "linked":
                    Code = AskedBy = null;
                    store.SaveKey(m.key);
                    connection.Again();
                    break;
                case "unlinked":
                    // a song that is on is left alone; its result waits on disk for the next key
                    store.SaveKey(null);
                    State = null;
                    AskForCode();
                    break;
                case "ack":
                    store.Confirmed(m.id);
                    Replays.Sooner();
                    if (!m.counted) Log.Info("A result was not counted: " + m.reason);
                    break;
                case "state":
                    State = state;
                    if (leftRun != null && state.run?.id == leftRun && state.run.players.Any(p => p.id == state.you?.id && p.state != "entering" && p.state != "ready")) leftRun = null;
                    break;
                case "error":
                    Log.Warn("The server said: " + m.message);
                    break;
            }
        }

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

        void Act()
        {
            var run = State?.run;
            if (InSong)
            {
                if (song == Song.Over || (song == Song.Entering && !stopping)) return;
                if (State != null && State.stopped.Contains(songRun.id)) { stoppedByOrganiser = true; Out(); return; }
                if (stopping)
                {
                    // on the way out: a start that comes now is not taken up
                    if (song != Song.Playing) Say(songRun.id, "left");
                    return;
                }
                // in a song nothing else the server says matters, except when it begins
                var ours = run != null && run.id == songRun.id && run.mine;
                // held for something that is gone: unlinked, over, or another map's turn
                if (song == Song.Held && !ours) { Out(); return; }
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
            loading = run.id;
            loaded = failedRun = null;
            runForHello = null;
            Say(run.id, "loading");
            game.Load(run,
                percent => { if (loading == run.id) Say(run.id, "downloading", null, percent); },
                error =>
                {
                    if (loading != run.id) return;
                    loading = null;
                    if (error == null) { loaded = run.id; runForHello = run.id; Say(run.id, "loaded"); }
                    else
                    {
                        Log.Warn("The map did not load: " + error);
                        failedRun = run.id;
                        failedWhy = error;
                        retryAt = Clock.Local + 5000;
                        Say(run.id, "failed", error);
                    }
                    Act();
                    Changed?.Invoke();
                });
        }

        /// <summary>The game stands before the first note.</summary>
        public void Ready()
        {
            if (song != Song.Entering) return;
            song = Song.Held;
            leftRun = null;
            Act();
            Changed?.Invoke();
        }

        void Begin(long startAt)
        {
            song = Song.Beginning;
            // taken over once: whatever the clocks learn later does not move it
            game.BeginAt(Clock.ToLocal(startAt));
        }

        /// <summary>Room to take the song down in, made while it is held. Call Began or it is thrown away.</summary>
        public Recorder Record() => recorder = new Recorder(songRun.id, () => Clock.Server, Replays.Save);

        /// <summary>The song has begun, as `about` says.</summary>
        public void Began(About about = null)
        {
            if (!InSong) return;
            song = Song.Playing;
            startedAt = Clock.Server;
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
            store.Add(r, () => connection.Say(r));
            recorder?.End(r);
            recorder = null;
        }

        /// <summary>Back in the menu. Without Finished before it the song never began.</summary>
        public void Ended()
        {
            if (!InSong) return;
            var run = songRun;
            if (song != Song.Over)
            {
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
            Act();
            Changed?.Invoke();
        }
    }
}
