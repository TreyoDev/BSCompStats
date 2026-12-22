using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using OneFifteen.Core;

/// <summary>
/// The mod without the game: the real Session, Connection and Store, with a pretend game under it. The server's own tests
/// (bscompstats/scripts/test-mod.sh with SIM set) run it as a separate program. A line on stdin is a command; a line on stdout is news.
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
        public bool CanEnter => true;
        public void Load(Run run, Action<int> percent, Action<string> done) => After(Int("loadMs"), () => done(null));

        public void Enter(Run run)
        {
            number++;
            began = 0;
            var mine = number;
            Action arrive = null;
            arrive = () =>
            {
                if (mine != number) return;
                if (set["stuck"] == "true") { After(20, arrive); return; }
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
                Out(new { ev = "began", runId = session.SongRun.id, at = Now });
                session.Began();
                After(Int("songMs"), () => { if (mine == number) End("clear"); });
            }));
        }

        public void Leave() => End("quit");

        void End(string how)
        {
            number++;
            Out(new { ev = "ended", runId = session.SongRun.id, at = Now });
            var failed = set["failNoFail"] == "true";
            session.Ended(began == 0 ? null : new Result
            {
                end = how, score = Int("score"), maxScore = Int("maxScore"), shownScore = failed ? Int("score") / 2 : Int("score"), failed = failed,
                goodCuts = 700, badCuts = 1, misses = 2, maxCombo = 300, songTime = (Clock.Local - began) / 1000,
            });
        }
    }

    static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    static void Main(string[] args)
    {
        Log.Info = s => Console.Error.WriteLine(s);
        Log.Warn = s => Console.Error.WriteLine("WARN " + s);
        ThreadPool.SetMinThreads(8, 8);
        var game = new Pretend();
        var session = new Session(game, args[1], new Uri(args[0]), "0.1.0", "pc", "1.40.8");
        session.Connection.Waits = new[] { 50, 50, 100, 200 };
        session.SetAccount(Environment.GetEnvironmentVariable("SIM_ID") ?? "1", Environment.GetEnvironmentVariable("SIM_NAME") ?? "x");
        game.session = session;
        session.Heard += h => { if (h.message != null) Out(new { ev = "seen", h.message, h.state }); };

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
                else if (w[0] == "raw") session.Connection.Say(new Newtonsoft.Json.Linq.JRaw(c.Substring(4)));
            }
            session.Tick();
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
