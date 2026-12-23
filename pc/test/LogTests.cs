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
    public static void Everything() { File_(); Full(); Broken(); Taken(); Posting(); Around_(); Frames(); InTheLog(); }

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
        Tests.Is(Regex.IsMatch(Text(dir), @"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z INFO  first\n\S+Z WARN  two\n    lines\n\z"), "how a line looks: " + Text(dir));
        var next = New(dir);
        next.Write("INFO", "second start");
        Tests.Is(Soon(() => Text(dir)?.Contains("second") == true) && Text(dir).Contains("ended without closing") && Text(dir, "log.1.txt").Contains("first"), "after a crash it says so, and keeps the one before");
        next.Close();
        next.Write("INFO", "too late");
        Tests.Is(Text(dir).EndsWith(" closed\n"), "closed is the last word");
        for (var i = 0; i < 5; i++) { var n = New(dir); n.Write("INFO", "start " + i); n.Close(); }
        Tests.Is(!Text(dir).Contains("without closing") && Text(dir, "log.3.txt").Contains("start 1") && Directory.GetFiles(dir).Length == 4, "closed well: nothing to say, and three old ones are kept");
        // many threads at once lose nothing
        var many = New(dir);
        var all = Enumerable.Range(0, 4).Select(t => new Thread(() => { for (var i = 0; i < 1000; i++) many.Write("INFO", "t" + t + " " + i + "."); })).ToArray();
        foreach (var t in all) t.Start();
        foreach (var t in all) t.Join();
        many.Close();
        Tests.Is(Text(dir).Split('\n').Length == 4002, "4000 lines from four threads: " + Text(dir).Split('\n').Length);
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
        Tests.Is(Text(dir).Length < 4200, "one line is not endless");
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
        Tests.Is(l.Newest(1000, None).Length == 0, "and there is nothing to send");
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
        var b = New(dir);
        for (var i = 0; i < 500; i++) b.Write("INFO", "línea " + i);
        b.Close();
        var whole = Encoding.UTF8.GetString(b.Newest(1 << 20, None));
        Tests.Is(whole.IndexOf("the start before") is int at && at > 0 && at < whole.IndexOf("línea 0\n"), "the start before comes first");
        for (var most = 990; most < 1040; most++)
        {
            var cut = b.Newest(most, None);
            Tests.Is(cut.Length <= most && cut.Length > most - 60 && cut[0] == '2' && whole.EndsWith(Encoding.UTF8.GetString(cut)), "cut at the start of a line, " + most);
        }
    }

    static readonly Mod mod = new Mod { version = "0.4.0", platform = "pc", gameVersion = "1.40.8" };

    static void Posting()
    {
        var server = new Server();
        var at = new Uri("ws://127.0.0.1:" + server.Port + "/mod/ws");
        var dir = Tests.Dir();
        var l = New(dir);
        l.Write("INFO", "hello of15_test at /somewhere/games/Beat Saber/x");
        var post = new LogPost(l, "/somewhere/games/Beat Saber") { Seconds = 1 };
        Soon(() => Text(dir)?.Contains("hello") == true);
        string got = null;
        server.Replay = (method, what, body) => { got = method + " " + what + " " + Encoding.UTF8.GetString(body); return "{\"code\":\"7K3FQX\"}"; };
        var said = post.Send(at, "of15_test", mod, default).Result;
        Tests.Is(said.code == "7K3FQX" && said.error == null, "sent: " + said.error);
        Tests.Is(got.StartsWith("POST logs 2") && got.EndsWith("hello ... at .../Beat Saber/x\n"), got);
        Tests.Is(server.Asked[0].Contains("POST /mod/logs ") && server.Asked[0].Contains("X-Game=pc 0.4.0 1.40.8") && server.Asked[0].Contains("Authorization=Bearer of15_test"), server.Asked[0]);
        post.Send(at, null, mod, default).Wait();
        Tests.Is(!server.Asked[1].Contains("Authorization"), "without a key there is none");
        string says(string status, string answer) { server.Status = status; server.Replay = (a, b, c) => answer; var s = post.Send(at, null, mod, default).Result; return s.code + s.error; }
        Tests.Is(says("429 Too Many Requests", "{\"error\":\"That is enough for today.\"}") == "That is enough for today.", "its own words");
        Tests.Is(says("502 Bad Gateway", "<html>") == "The site did not take it", "no words of its own");
        Tests.Is(says("404 Not Found", "{}") == "This site takes no logs", "an older site");
        Tests.Is(says("200 OK", "{\"code\":\"<b>x</b>\"}") == "The site did not take it", "a code that is none");
        server.Replay = (a, b, c) => { Thread.Sleep(3000); return "{}"; };
        Tests.Is(post.Send(at, null, mod, default).Result.error == "No answer", "no answer");
        server.Away = true;
        Tests.Is(post.Send(at, null, mod, default).Result.error == "No connection", "no connection");
        Tests.Is(new LogPost(new LogFile(Tests.Dir()), null).Send(at, null, mod, default).Result.error == "There is no log", "nothing there");
        l.Close();
    }

    static void Around_()
    {
        var server = new Server { Site = Tests.All3 };
        var game = new Tests.Pretend();
        var sites = Tests.Local(Tests.Dir(), game, server);
        var s = sites.Session;
        var around = new Around(sites, (m, p) => { }, () => { });
        around.ShowSites(true); around.AskLog(true);
        Tests.Is(around.Now.log == null, "without anybody to send it there is no question");
        var next = new System.Threading.Tasks.TaskCompletionSource<LogPost.Said>();
        var asked = 0;
        CancellationToken stop = default;
        around.PostLog = (to, token) => { Tests.Is(to == sites.Session, "to the site in use"); asked++; stop = token; return next.Task; };
        around.SendLog();
        Tests.Is(asked == 0 && around.Now.log == null, "never without the question");
        around.AskLog(true);
        Tests.Is(around.Now.log == "ask" && asked == 0, "asks first");
        around.AskLog(false);
        Tests.Is(around.Now.log == null && around.Now.sites && asked == 0, "no: back to the list, nothing sent");
        around.AskLog(true); around.SendLog(); around.SendLog();
        Tests.Is(asked == 1 && around.Now.log == "sending", "once, however often it is pressed");
        around.Tick();
        Tests.Is(around.Now.log == "sending", "on its way");
        next.SetResult(new LogPost.Said { error = "No answer" });
        around.Tick();
        Tests.Is(around.Now.log == "failed" && around.Now.said == "No answer", "says why not");
        next = new System.Threading.Tasks.TaskCompletionSource<LogPost.Said>();
        around.SendLog();
        next.SetResult(new LogPost.Said { code = "7K3FQX" });
        around.Tick();
        Tests.Is(asked == 2 && around.Now.log == "sent" && around.Now.said == "7K3FQX", "again, and there");
        around.AskLog(false);
        // a match of the player's own comes while it is being sent
        s.Start();
        Tests.Until(() => s.Site != null, sites.Tick);
        next = new System.Threading.Tasks.TaskCompletionSource<LogPost.Said>();
        around.AskLog(true); around.SendLog();
        server.Say(Tests.StateOf("loading"));
        Tests.Is(Tests.Until(() => game.loads == 1, sites.Tick) && around.Now.log == null && !around.Now.sites, "it is let go of for the match");
        Tests.Is(Soon(() => stop.IsCancellationRequested), "and broken off");
        next.SetResult(new LogPost.Said { code = "7K3FQX" });
        around.Tick();
        around.AskLog(true);
        Tests.Is(around.Now.log == null, "nothing of it comes back, nor can it be asked for");
        sites.Stop();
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
