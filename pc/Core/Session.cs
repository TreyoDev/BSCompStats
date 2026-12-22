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
        /// <summary>Gets the map if it is missing, checks it is the right one and loads it. `done(null)` when it is in memory, else why not.</summary>
        void Load(Run run, Action<int> percent, Action<string> done);
        /// <summary>Goes into the song and holds it before the first note, then calls Session.Ready.</summary>
        void Enter(Run run);
        /// <summary>The held song begins at this moment (Clock.Local). Said once per song.</summary>
        void BeginAt(double local);
        /// <summary>Back to the menu: an organiser stopped it.</summary>
        void Leave();
    }

    /// <summary>
    /// Decides what the game does. Every decision follows from the newest state the server sent and from what the game is doing; no earlier
    /// message matters. Once a song has begun the only thing that ends it is its run being stopped by an organiser.
    /// </summary>
    public sealed class Session
    {
        enum Song { None, Entering, Held, Beginning, Playing }

        readonly IGame game;
        readonly Store store;
        readonly Connection connection;
        public readonly Clock Clock = new Clock();
        readonly object mod;
        object account;

        volatile string runForHello;
        volatile bool fresh = true;

        Song song;
        Run songRun;
        string loading, loaded, failedRun, failedWhy;
        bool stopping;
        double retryAt, lookAgain;
        long startedAt;
        string said;
        readonly HashSet<string> over = new HashSet<string>();
        string linkId, linkSecret;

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
        public event Action Changed;
        /// <summary>For tests: every message as it is acted on.</summary>
        public event Action<Connection.Heard> Heard;

        public Session(IGame game, string dir, Uri server, string version, string platform, string gameVersion)
        {
            this.game = game;
            store = new Store(dir);
            mod = new { version, platform, gameVersion };
            connection = new Connection(server, () => store.Key, Hello, Clock);
        }

        public Connection Connection => connection;
        public Store Store => store;

        /// <summary>The game's own account, for organisers to see. Never used to tell who someone is.</summary>
        public void SetAccount(string id, string name) => account = new { id, name };

        public void Start() => connection.Start();
        public void Stop() { connection.Stop(); store.Finish(); }

        // on the connection's thread
        object Hello()
        {
            var first = fresh;
            fresh = false;
            return new { type = "hello", protocol = 1, mod, account, fresh = first, runId = runForHello, unsent = store.Unsent.Select(r => r.runId).Take(50).ToArray() };
        }

        // ------------------------------------------------------------ from the screens

        public void Take() => connection.Say(new { type = "take" });
        public void Unlink() => connection.Say(new { type = "unlink" });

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
            if (changed || (State?.run != null && !InSong && Clock.Local >= lookAgain)) { lookAgain = Clock.Local + 100; Act(); }
            if (changed) Changed?.Invoke();
        }

        void Opened()
        {
            said = null;
            foreach (var r in store.Unsent) connection.Say(r);
        }

        void Hear(ServerMessage m, State state)
        {
            switch (m.type)
            {
                case "welcome":
                    if (!m.linked && store.Key == null) AskForCode();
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
                    linkId = null;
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
                    if (!m.counted) Log.Info("A result was not counted: " + m.reason);
                    break;
                case "state":
                    State = state;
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
            if (State == null) return;
            var run = State.run;

            if (InSong)
            {
                if (State.stopped.Contains(songRun.id))
                {
                    if (!stopping && song != Song.Entering) { stopping = true; game.Leave(); }
                    return;
                }
                // in a song nothing else the server says matters, except when it begins
                if (run?.id != songRun.id) return;
                if (song == Song.Playing) Say(run.id, "playing");
                else if (song == Song.Held)
                {
                    Say(run.id, "ready");
                    if (run.startAt is long at) Begin(at);
                }
                return;
            }

            if (run == null || !run.mine || !State.active || over.Contains(run.id)) { Forget(run); return; }

            if (loaded != run.id)
            {
                if (loading == run.id) return;
                if (failedRun == run.id)
                {
                    Say(run.id, "failed", failedWhy);
                    if (Clock.Local < retryAt) return;
                }
                StartLoading(run);
                return;
            }
            if (!run.enter) { Say(run.id, "loaded"); return; }
            if (!game.CanEnter) return;
            songRun = run;
            song = Song.Entering;
            stopping = false;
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
            Act();
            Changed?.Invoke();
        }

        void Begin(long startAt)
        {
            song = Song.Beginning;
            // taken over once: whatever the clocks learn later does not move it
            game.BeginAt(Clock.ToLocal(startAt));
        }

        /// <summary>The song has begun.</summary>
        public void Began()
        {
            if (!InSong) return;
            song = Song.Playing;
            startedAt = Clock.Server;
            Say(songRun.id, "playing");
        }

        /// <summary>Whether numbers are wanted now. Cheap: asked often.</summary>
        public void Live(Live live)
        {
            if (song != Song.Playing) return;
            live.runId = songRun.id;
            connection.Say(live);
        }

        /// <summary>The song is over, however it ended. Null: it never began.</summary>
        public void Ended(Result r)
        {
            if (!InSong) return;
            var run = songRun;
            var began = song == Song.Playing;
            var stopped = stopping;
            song = Song.None;
            songRun = null;
            stopping = false;
            loaded = null;
            runForHello = null;

            if (!began || r == null)
            {
                // out again before it began: still wanted, unless it was stopped. The map is loaded afresh.
                if (stopped) over.Add(run.id);
                Say(run.id, "left");
            }
            else
            {
                over.Add(run.id);
                r.id = Guid.NewGuid().ToString();
                r.runId = run.id;
                r.hash = run.hash;
                if (stopped) r.end = "stopped";
                r.startedAt = startedAt;
                r.endedAt = Clock.Server;
                store.Add(r, () => connection.Say(r));
            }
            Act();
            Changed?.Invoke();
        }
    }
}
