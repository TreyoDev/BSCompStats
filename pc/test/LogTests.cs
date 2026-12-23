using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using OneFifteen.Core;

/// <summary>The log: what is in the file, what leaves it, and that a match of the player's own comes before all of it.</summary>
static class LogTests
{
    public static void Everything() { File_(); Full(); Broken(); Taken(); Sending(); AfterACrash(); YesLater(); Asking(); Frames(); InTheLog(); }

    static string Text(string dir, string name = "log.txt") => File.Exists(Path.Combine(dir, name)) ? File.ReadAllText(Path.Combine(dir, name)) : null;
    static LogFile New(string dir) { var l = new LogFile(dir); l.Start(); return l; }
    static bool Soon(Func<bool> check) => Tests.Until(check, () => { });
    static readonly string[] None = new string[0];

    static void File_()
    {
        var dir = Path.Combine(Tests.Dir(), "logs");
        var l = New(dir);
        l.Write("INFO", "first");
        l.Write("WARN", "two\r\nlines\r\n\0\0\0");
        // on the disk by itself, without the game having closed: that is what a crash leaves
        Tests.Is(Soon(() => Text(dir)?.Contains("lines") == true), "written at once");
        Tests.Is(Regex.IsMatch(Text(dir), @"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z INFO  Start [0-9a-f-]{36}\n\S+Z INFO  first\n\S+Z WARN  two\n    lines\n\z"), "how a line looks: " + Text(dir));
        var next = New(dir);
        next.Write("INFO", "second start");
        Tests.Is(Soon(() => Text(dir)?.Contains("second") == true) && Text(dir).Contains("ended without closing") && Text(dir, "log.1.txt").Contains("first"), "after a crash it says so, and keeps the one before");
        next.Close();
        next.Write("INFO", "too late");
        Tests.Is(Text(dir).EndsWith(" closed\n"), "closed is the last word");
        for (var i = 0; i < 12; i++) { var n = New(dir); n.Write("INFO", "start " + i); n.Close(); }
        Tests.Is(!Text(dir).Contains("without closing") && Text(dir, "log.10.txt").Contains("start 1\n") && Directory.GetFiles(dir).Length == 11, "closed well: nothing to say, and ten old ones are kept");
        // many threads at once lose nothing
        var many = New(dir);
        var all = Enumerable.Range(0, 4).Select(t => new Thread(() => { for (var i = 0; i < 1000; i++) many.Write("INFO", "t" + t + " " + i + "."); })).ToArray();
        foreach (var t in all) t.Start();
        foreach (var t in all) t.Join();
        many.Close();
        Tests.Is(Text(dir).Split('\n').Length == 4003, "4000 lines from four threads: " + Text(dir).Split('\n').Length);
    }

    static void Full()
    {
        var dir = Tests.Dir();
        var l = new LogFile(dir) { FullAt = 2000, EndAt = 3000 };
        l.Start();
        for (var i = 0; i < 100; i++) l.Write("INFO", "a line that says nothing new");
        l.Write("WARN", "this still matters");
        for (var i = 0; i < 100; i++) l.Write("ERROR", "over and over");
        l.Close();
        Tests.Is(Text(dir).Contains("this still matters") && Text(dir).Contains("This log is full") && new FileInfo(Path.Combine(dir, "log.txt")).Length < 3100, "a full one takes only what goes wrong, and then nothing");
        l = New(dir);
        l.Write("INFO", new string('x', 100000));
        l.Close();
        Tests.Is(Text(dir).Length < 4400, "one line is not endless");
    }

    static void Broken()
    {
        var file = Path.Combine(Tests.Dir(), "in the way");
        File.WriteAllText(file, "");
        var l = New(Path.Combine(file, "logs"));
        l.Write("INFO", "nowhere to go");
        var from = Clock.Local;
        l.Close();
        Tests.Is(Clock.Local - from < 900, "without a place to write nothing waits and nothing fails");
        Tests.Is(l.Starts((a, b) => true).Count == 0, "and there is nothing to send");
    }

    static void Taken()
    {

        var text = "key of15_abcdefghijklmnop and Bearer s3cret! at D:\\Games\\Žofie's stuff\\Steam\\steamapps\\common\\Beat Saber\\Plugins, D:/Games/Žofie's stuff/Steam/steamapps/common/Beat Saber/UserData, "
            + "C:\\Users\\Trey B\\AppData\\x, /home/someone/y and other-key-1";
        var clean = LogFile.Clean(text, new[] { @"D:\Games\Žofie's stuff\Steam\steamapps\common", "other-key-1", null, "" });
        Tests.Is(clean == "key ... and Bearer ... at ...\\Beat Saber\\Plugins, .../Beat Saber/UserData, C:\\Users\\...\\AppData\\x, /home/.../y and ...", clean);
        Tests.Is(LogFile.Clean("the end of a map", new[] { "a", "/" }) == "the end of a map", "what is hidden is never a letter or two");

        var dir = Tests.Dir();
        var a = New(dir); a.Write("INFO", "the start before"); a.Close();
        var b = New(dir); b.Write("INFO", "línea"); b.Close();
        var all = b.Starts((id, length) => id == b.Id);
        Tests.Is(all.Count == 2 && all[0].id == a.Id && all[0].text == null && all[1].id == b.Id && Encoding.UTF8.GetString(all[1].text) == Text(dir), "each start by its own id, oldest first, and only what is wanted is read");
        File.WriteAllText(Path.Combine(dir, "log.2.txt"), "no log of ours"); File.WriteAllText(Path.Combine(dir, "log.3.txt"), "");
        Tests.Is(b.Starts((x, y) => true).Count == 2, "what is not a log is left alone");
    }

    static readonly Mod mod = new Mod { version = "0.4.0", platform = "pc", gameVersion = "1.40.8" };

    sealed class Got { public string id, text; }
    static LogSender Sender(LogFile l, string dir, Server server, string key = "of15_test", string who = "p1") =>
        new LogSender(l, dir, new Uri("ws://127.0.0.1:" + server.Port + "/mod/ws"), () => key, () => who, mod, "/somewhere/games/Beat Saber") { Every = 0.3, Least = 0.02, Answer = 1, Waits = new[] { 0.05 } };
    static System.Collections.Generic.List<Got> Take(Server server)
    {
        var got = new System.Collections.Generic.List<Got>();
        server.Replay = (method, what, body) => { lock (got) got.Add(new Got { id = method + " " + what, text = Encoding.UTF8.GetString(body) }); return "{\"kept\":true}"; };
        return got;
    }
    static int Count(System.Collections.Generic.List<Got> g) { lock (g) return g.Count; }

    static void Sending()
    {
        var server = new Server();
        var got = Take(server);
        var dir = Tests.Dir();
        var l = New(Path.Combine(dir, "logs"));
        l.Write("INFO", "hello of15_test at /somewhere/games/Beat Saber/x");
        var s = Sender(l, dir, server);
        s.Start(); s.Quiet(true); s.Sooner();
        Thread.Sleep(500);
        Tests.Is(s.Choice == null && Count(got) == 0 && !File.Exists(Path.Combine(dir, "send-logs.txt")), "nobody was asked: nothing is sent");
        s.Set(false);
        Thread.Sleep(400);
        Tests.Is(Count(got) == 0 && Soon(() => Text(dir, "send-logs.txt") == "off\n"), "no is no");
        s.Set(true);
        Tests.Is(Soon(() => Count(got) == 1), "yes: at once");
        Tests.Is(got[0].id == "PUT " + l.Id && got[0].text.Contains(" INFO  Start " + l.Id + "\n") && got[0].text.EndsWith("hello ... at .../Beat Saber/x\n"), got[0].id + got[0].text);
        Tests.Is(server.Asked[0].Contains("PUT /mod/logs/" + l.Id + " ") && server.Asked[0].Contains("X-Game=pc 0.4.0 1.40.8") && server.Asked[0].Contains("Authorization=Bearer of15_test"), server.Asked[0]);
        Tests.Is(Soon(() => Text(dir, "send-logs.txt") == "on\n" + l.Id + " " + new FileInfo(Path.Combine(dir, "logs", "log.txt")).Length + "\n"), "written down how much is there");
        Thread.Sleep(900);
        Tests.Is(Count(got) == 1, "nothing new: not again");
        l.Write("INFO", "more");
        Tests.Is(Soon(() => Count(got) == 2) && got[1].id == got[0].id && got[1].text.EndsWith("more\n"), "it grew: the whole of it again, by the same name");

        // in a song nothing is sent
        s.Quiet(false);
        l.Write("INFO", "in the song"); s.Sooner();
        Thread.Sleep(700);
        Tests.Is(Count(got) == 2, "not in a song");
        s.Quiet(true);
        Tests.Is(Soon(() => Count(got) == 3) && got[2].text.Contains("in the song"), "but after it");

        // what goes wrong is tried again, and does not fill the log by itself
        var was = Log.Info; var said = 0; Log.Info = t => { said++; l.Write("INFO", t); };
        try
        {
            server.Status = "503 Service Unavailable"; got = Take(server);
            l.Write("INFO", "bad times");
            Tests.Is(Soon(() => Count(got) >= 4) && said == 1, "tried again, said once: " + said);
            server.Status = "200 OK"; got = Take(server);
            Tests.Is(Soon(() => said == 2 && Count(got) > 0 && got.Last().text.EndsWith("Logs are sent again\n")), "and when it works again");
            var n = Count(got);
            Thread.Sleep(900);
            Tests.Is(Count(got) == n && said == 2, "then it is quiet");
        }
        finally { Log.Info = was; }

        // off in the middle of it
        var held = new ManualResetEventSlim();
        var began = false;
        server.Replay = (a, b, c) => { began = true; held.Wait(3000); return "{}"; };
        l.Write("INFO", "on its way");
        Soon(() => began);
        s.Set(false);
        held.Set();
        got = Take(server);
        l.Write("INFO", "nobody's business");
        Thread.Sleep(700);
        Tests.Is(Count(got) == 0 && Text(dir, "send-logs.txt") == "off\n", "off is off at once");
        s.Forget();
        Tests.Is(s.Choice == null && Soon(() => !File.Exists(Path.Combine(dir, "send-logs.txt"))), "forgotten: to be asked again");

        // a site that takes none, and one that finds it too long
        server.Status = "404 Not Found"; got = Take(server);
        s.Set(true);
        Soon(() => Count(got) == 1); l.Write("INFO", "x"); Thread.Sleep(700);
        Tests.Is(Count(got) == 1, "a site without logs is not asked again");
        s.Stop();
        server.Status = "413 Payload Too Large"; got = Take(server);
        s = Sender(l, dir, server, null); s.Start(); s.Quiet(true);
        Soon(() => Count(got) == 1); l.Write("INFO", "x"); Thread.Sleep(700);
        Tests.Is(Count(got) == 1 && !server.Asked.Last().Contains("Authorization"), "too long: not again; and without a key there is none");
        s.Stop();
        l.Close();
    }

    /// <summary>The start that ended badly gets there with the next one, whole, also when nothing of it had been sent.</summary>
    static void AfterACrash()
    {
        var server = new Server();
        var got = Take(server);
        var dir = Tests.Dir();
        var logs = Path.Combine(dir, "logs");
        File.WriteAllText(Path.Combine(dir, "send-logs.txt"), "on\n" + Guid.NewGuid() + " 17\nrubbish\n");
        var one = New(logs);
        // the game crashed before it ever came to the menu: Start was never called
        Sender(one, dir, server);
        Tests.Is(Soon(() => Text(dir, "send-logs.txt").Contains(one.Id + " 0\n")), "on the list before anything else");
        one.Write("ERROR", "the last words");
        Soon(() => Text(logs)?.Contains("last words") == true);
        var two = New(logs);
        two.Write("INFO", "back again");
        Soon(() => Text(logs).Contains("back again"));
        var s = Sender(two, dir, server);
        s.Start(); s.Quiet(true);
        Tests.Is(Soon(() => Count(got) == 2) && got[0].id == "PUT " + one.Id && got[0].text.Contains("the last words") && got[1].id == "PUT " + two.Id && got[1].text.Contains("ended without closing"), "the crashed one first, then this one");
        Tests.Is(Soon(() => Text(dir, "send-logs.txt").Split('\n').Length == 4), "a start whose log is gone is forgotten: " + Text(dir, "send-logs.txt"));
        s.Stop();
    }

    /// <summary>They said no, ran into something, and are asked to turn it on: what happened gets there, but nothing of anybody else's.</summary>
    static void YesLater()
    {
        var server = new Server();
        var got = Take(server);
        var dir = Tests.Dir();
        var logs = Path.Combine(dir, "logs");
        File.WriteAllText(Path.Combine(dir, "send-logs.txt"), "off\n");
        LogFile Start(params string[] lines)
        {
            var l = New(logs);
            foreach (var t in lines) l.Write("INFO", t);
            Soon(() => Text(logs)?.Contains("Start " + l.Id) == true && Text(logs).Contains(lines.Last()));
            return l;
        }
        var mine = Start("This is Erin (x) (p1), match m1", "the trouble");
        var theirs = Start("This is Erin (p1), match m1", "This is Somebody Else (p2), match m1", "not for you");
        var nobodys = Start("A code to link with is shown", "it never linked");
        var now = Start("This is Erin (p1), match m1", "before the yes");
        var s = Sender(now, dir, server);
        s.Start(); s.Quiet(true);
        Thread.Sleep(600);
        Tests.Is(Count(got) == 0, "no is no, for as long as it is no");
        s.Set(true);
        Tests.Is(Soon(() => Count(got) == 3), "yes: three of the four, " + Count(got));
        lock (got) Tests.Is(string.Join(" ", got.Select(g => g.id.Substring(4))) == mine.Id + " " + nobodys.Id + " " + now.Id && got[0].text.Contains("the trouble") && got[2].text.Contains("before the yes"), "oldest first, each whole");
        Thread.Sleep(700);
        Tests.Is(Count(got) == 3 && !Text(dir, "send-logs.txt").Contains(theirs.Id), "somebody else's stays where it is, and nothing goes twice");
        // off for a start, and on in the next one
        s.Set(false); s.Stop();
        var off = Start("This is Erin (p1), match m2", "while it was off");
        var last = Start("This is Erin (p1), match m2", "another start");
        got = Take(server);
        s = Sender(last, dir, server); s.Start(); s.Quiet(true);
        Thread.Sleep(400);
        Tests.Is(Count(got) == 0, "still off");
        s.Set(true);
        Tests.Is(Soon(() => { lock (got) return got.Any(g => g.id == "PUT " + off.Id && g.text.Contains("while it was off")) && got.Any(g => g.id == "PUT " + last.Id); }), "what happened while it was off gets there too");
        s.Stop();
        // nobody is linked: only what is nobody's
        File.WriteAllText(Path.Combine(dir, "send-logs.txt"), "off\n");
        got = Take(server);
        s = Sender(last, dir, server, null, null); s.Start(); s.Quiet(true); s.Set(true);
        Tests.Is(Soon(() => Count(got) == 2), "not linked");
        Thread.Sleep(500);
        lock (got) Tests.Is(got.Count == 2 && got[0].id == "PUT " + nobodys.Id && got[1].id == "PUT " + last.Id, "the one that never linked, and this one");
        s.Stop();
        foreach (var l in new[] { mine, theirs, nobodys, now, off, last }) l.Close();
    }

    static void Asking()
    {
        var server = new Server { Site = Tests.All3 };
        var game = new Tests.Pretend();
        var dir = Tests.Dir();
        var sites = Tests.Local(dir, game, server);
        var s = sites.Session;
        var around = new Around(sites, (m, p) => { }, () => { });
        around.ShowSites(true); around.AskLogs();
        Tests.Is(!around.Now.log, "no logs, no question");
        var l = New(Path.Combine(dir, "logs"));
        s.Logs = Sender(l, dir, server);
        around.AskLogs();
        Tests.Is(around.Now.log && s.Logs.Choice == null, "asks first");
        around.Logs(false);
        Tests.Is(!around.Now.log && around.Now.sites && s.Logs.Choice == "off", "no, and back to the list");
        around.AskLogs(); around.Logs(true);
        Tests.Is(s.Logs.Choice == "on" && !around.Now.log, "yes");
        around.AskLogs();
        Tests.Is(s.Logs.Choice == "off" && !around.Now.log, "off again needs no question");
        around.AskLogs();
        s.Start();
        Tests.Until(() => s.Site != null, sites.Tick);
        server.Say(Tests.StateOf("loading"));
        Tests.Is(Tests.Until(() => game.loads == 1, sites.Tick) && !around.Now.log && !around.Now.sites, "a match of the player's own closes it");
        around.AskLogs();
        Tests.Is(!around.Now.log, "nor does it open meanwhile");
        around.Logs(true);
        // from here on it is the server that says the game is not linked any more
        server.Say(new { type = "unlinked" });
        Tests.Is(Tests.Until(() => s.Logs.Choice == null, sites.Tick), "unlinked: whoever is next is asked");
        sites.Stop();
        l.Close();
    }

    static void Frames()
    {
        var f = new Smooth(1000);
        for (var i = 0; i < 1200; i++) f.Add(i == 500 ? 60 : i == 700 ? 25 : 11.1f, i / 90f);
        Tests.Is(f.Tell() == "1000 frames, middle 11.1 ms, longest 60 ms, 2 over twice the middle, 1 over four times: 60 ms at 5.6 s, 25 ms at 7.8 s, 11 ms at 0.0 s, 11 ms at 0.0 s, 11 ms at 0.0 s", f.Tell());
        Tests.Is(new Smooth(1).Tell() == "no frames", "a song without any");
    }

    /// <summary>A whole run by the log alone: whoever reads it can follow what happened, and there is no secret in it.</summary>
    static void InTheLog()
    {
        var was = Log.Info;
        var said = new System.Collections.Concurrent.ConcurrentQueue<string>();
        Log.Info = said.Enqueue;
        try
        {
            var (server, game, s, _) = Tests.New(Tests.All3);
            Tests.Until(() => s.Site != null, s.Tick);
            server.Say(Tests.StateOf("loading"));
            Tests.Until(() => game.loads == 1, s.Tick);
            game.done(null);
            server.Cut();
            Tests.Until(() => said.Any(l => l.StartsWith("Connection lost")), s.Tick);
            var all = string.Join("\n", said);
            var at = 0;
            foreach (var what in new[] { "Connected to 127.0.0.1 with a key", "Welcome: linked, site Test Site", "This is ", "Run ", "Loading the map", "Loaded in ", "Connection lost after " })
            {
                var i = all.IndexOf(what, at, StringComparison.Ordinal);
                Tests.Is(i >= 0, "in its place: " + what);
                at = Math.Max(at, i);
            }
            Tests.Is(!all.Contains("of15_"), "no key in it");
            s.Stop();
        }
        finally { Log.Info = was; }
    }
}
