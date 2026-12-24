using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using OneFifteen.Core;

/// <summary>
/// The mod without the game: the real Session, Connection and Store, with a pretend game under it. The server's own tests
/// (site/scripts/test-mod.sh with SIM set) run it as a separate program. A line on stdin is a command; a line on stdout is news.
///   mono sim.exe ws://host/mod/ws folder
/// </summary>
static class Sim
{
    static readonly Dictionary<string, string> set = new Dictionary<string, string> { ["songMs"] = "400", ["loadMs"] = "10", ["enterMs"] = "10", ["stuck"] = "false", ["score"] = "800000", ["maxScore"] = "900000", ["failNoFail"] = "false" };
    static int Int(string k) => int.Parse(set[k]);
    static readonly List<(double at, Action what)> timers = new List<(double, Action)>();
    static void After(double ms, Action what) => timers.Add((Clock.Local + ms, what));
    // marked, because mono writes warnings of its own to stdout; with nulls, so what was read can be compared with what was sent
    static void Out(object o) { lock (timers) { Console.Write("\n@@" + Newtonsoft.Json.JsonConvert.SerializeObject(o) + "\n"); Console.Out.Flush(); } }

    sealed class Pretend : IGame
    {
        public Session session;
        int number;
        double began;
        int liveSlot = -1;
        Recorder recorder;
        int notes;
        public bool CanEnter => true;
        public bool InOtherSong => false;
        public void Load(Run run, Action<int> percent, Action<string> done) => After(Int("loadMs"), () => done(null));

        public void Enter(Run run)
        {
            number++;
            began = 0;
            Out(new { ev = "entered", runId = run.id, at = Now });
            var mine = number;
            Action arrive = null;
            arrive = () =>
            {
                if (mine != number) return;
                if (set["stuck"] == "true") { After(20, arrive); return; }
                recorder = session.Record();
                session.Ready();
            };
            After(Int("enterMs"), arrive);
        }

        public void BeginAt(double local)
        {
            var mine = number;
            timers.Add((local, () =>
            {
                if (mine != number) return;
                began = Clock.Local;
                notes = 0;
                Out(new { ev = "began", runId = session.SongRun.id, at = Now });
                var run = session.SongRun;
                session.Began(new About { hash = run.hash, difficulty = run.difficulty, mode = run.mode, environment = "DefaultEnvironment", songName = "Sim", mapper = "Sim",
                    height = 1.75f, jumpDistance = 18, modifiers = new List<string> { "NF" } });
                After(Int("songMs"), () => { if (mine == number) End("clear"); });
            }));
        }

        public void Leave() => End("quit");

        /// <summary>Something to see: both hands go round, and a note is cut five times a second.</summary>
        public void Draw()
        {
            if (began == 0 || recorder == null) return;
            var t = (float)((Clock.Local - began) / 1000);
            if (Beside.Together.Slot(t) is int slot && slot != liveSlot)
            {
                liveSlot = slot;
                session.Live(new Live { songTime = Math.Round(t, 3), score = notes * 115, maxSoFar = notes * 115, combo = notes, health = 1 });
            }
            if (!recorder.Drawn(t)) return;
            float x = (float)Math.Cos(t * 6) * 0.3f, y = (float)Math.Sin(t * 6) * 0.3f;
            recorder.Add(new Frame { time = t, fps = 90, head = new Place { y = 1.7f, qw = 1 }, left = new Place { x = -0.3f + x, y = 1 + y, z = 0.4f, qw = 1 }, right = new Place { x = 0.3f + x, y = 1 + y, z = 0.4f, qw = 1 } });
            if (t * 5 < notes + 1) return;
            notes++;
            recorder.Add(new Note { time = t, noteTime = t, color = (sbyte)(notes % 2), scoring = 1, line = (short)(notes % 4), direction = 1, saber = (byte)(notes % 2), speedOk = true, directionOk = true,
                saberOk = true, speed = 30, dirY = -1, normalX = 1, before = 1, after = 1 });
            recorder.Add(new Numbers { time = t, score = notes * 115, maxSoFar = notes * 115, combo = notes, energy = 1, multiplier = 1 });
        }

        void End(string how)
        {
            number++;
            // left while it was still held: a song that never began
            if (began == 0) Out(new { ev = "began", runId = session.SongRun.id, at = (long?)null });
            Out(new { ev = "ended", runId = session.SongRun.id, at = Now });
            var failed = set["failNoFail"] == "true";
            if (began != 0) session.Finished(new Result
            {
                end = how, score = Int("score"), maxScore = Int("maxScore"), shownScore = failed ? Int("score") / 2 : Int("score"), failed = failed,
                goodCuts = 700, badCuts = 1, misses = 2, maxCombo = 300, songTime = (Clock.Local - began) / 1000,
            });
            began = 0;
            recorder = null;
            session.Ended();
        }
    }

    static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    static void Main(string[] args)
    {
        Log.Info = s => Console.Error.WriteLine(s);
        Log.Warn = s => Console.Error.WriteLine("WARN " + s);
        ThreadPool.SetMinThreads(8, 8);
        var game = new Pretend();
        var session = new Session(game, args[1], new Uri(args[0]), "0.3.0", "pc", "1.40.8");
        session.Connection.Waits = new[] { 50, 50, 100, 200 };
        session.Replays.Waits = new[] { 0.2, 0.5, 1 };
        session.SetAccount(Environment.GetEnvironmentVariable("SIM_ID") ?? "1", Environment.GetEnvironmentVariable("SIM_NAME") ?? "x");
        game.session = session;
        session.Heard += h => { if (h.page != null) Out(new { ev = "page", h.page.at, h.page.page }); else if (h.message != null) Out(new { ev = "seen", h.message, h.state }); };

        var commands = new ConcurrentQueue<string>();
        new Thread(() => { string l; while ((l = Console.ReadLine()) != null) commands.Enqueue(l); Environment.Exit(0); }) { IsBackground = true }.Start();
        session.Start();
        var unsent = "";
        var key = "?";
        while (true)
        {
            while (commands.TryDequeue(out var c))
            {
                var w = c.Split(new[] { ' ' }, 3);
                if (w[0] == "set") set[w[1]] = w[2];
                else if (w[0] == "drop") session.Connection.Again();
                else if (w[0] == "away") session.Connection.Stop();
                else if (w[0] == "back") session.Start();
                else if (w[0] == "stepout") session.StepOut();
                else if (w[0] == "stepin") session.StepIn();
                // look home, look tournament <id>, look match <id>, look nothing
                else if (w[0] == "look") session.Look(w[1] == "nothing" ? null : new At { page = w[1], id = w.Length > 2 ? w[2] : null });
                // act <action> [mapId or runId]: what the page offers
                else if (w[0] == "act") session.Act(session.LookingAt == null ? session.State?.manage : session.Page?.manage, (session.LookingAt == null ? session.State?.manage : session.Page?.manage)?.can.FirstOrDefault(x => x.action == w[1] && (w.Length < 3 || x.mapId == w[2] || x.runId == w[2])));
                else if (w[0] == "ready") session.ReadyUp(w[1] == "on");
                else if (w[0] == "raw") session.Connection.Say(new Newtonsoft.Json.Linq.JRaw(c.Substring(4)));
            }
            session.Tick();
            game.Draw();
            var now = Clock.Local;
            foreach (var t in timers.Where(t => t.at <= now).OrderBy(t => t.at).ToList()) { timers.Remove(t); t.what(); }
            var list = session.Store.Unsent;
            var ids = string.Join(",", list.Select(r => r.id));
            if (ids != unsent) { unsent = ids; Out(new { ev = "unsent", results = list }); }
            if (session.Store.Key != key) { key = session.Store.Key; Out(new { ev = "key", key = key ?? "" }); }
            Thread.Sleep(2);
        }
    }
}
