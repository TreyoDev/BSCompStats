using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using OneFifteen.Core;

/// <summary>Newer versions: only signed ones, only when wanted, only while the player is in the menu.</summary>
static class UpdateTests
{
    const string Here = "pc 1.40.8";
    static readonly RSA key = RSA.Create(), other = RSA.Create();
    static string Of(RSA k) => Convert.ToBase64String(k.ExportParameters(false).Modulus);
    static bool Soon(Func<bool> check) => Tests.Until(check, () => { });

    /// <summary>Where the releases are: a path and what is there, and what was asked for.</summary>
    sealed class Releases
    {
        readonly HttpListener at = new HttpListener();
        public readonly Dictionary<string, byte[]> There = new Dictionary<string, byte[]>();
        public readonly List<string> Asked = new List<string>();
        public readonly Uri Home;
        /// <summary>Milliseconds before the second half of a mod's file.</summary>
        public volatile int Slow;
        public Releases()
        {
            var port = 21000 + new Random(Guid.NewGuid().GetHashCode()).Next(9000);
            Home = new Uri("http://127.0.0.1:" + port + "/releases/");
            at.Prefixes.Add(Home.ToString());
            at.Start();
            new Thread(() => { while (true) { var c = at.GetContext(); ThreadPool.QueueUserWorkItem(_ => { try { Answer(c); } catch (Exception) { } }); } }) { IsBackground = true }.Start();
        }
        void Answer(HttpListenerContext c)
        {
            var path = c.Request.Url.AbsolutePath.Substring("/releases/".Length);
            byte[] what;
            lock (There) { Asked.Add(path); There.TryGetValue(path, out what); }
            if (what == null) { c.Response.StatusCode = 404; c.Response.Close(); return; }
            var half = Slow > 0 && path.StartsWith("download/") ? what.Length / 2 : what.Length;
            c.Response.ContentLength64 = what.Length;
            c.Response.OutputStream.Write(what, 0, half);
            c.Response.OutputStream.Flush();
            if (half < what.Length) { Thread.Sleep(Slow); c.Response.OutputStream.Write(what, half, what.Length - half); }
            c.Response.Close();
        }
        public int Count(string start) { lock (There) return Asked.Count(a => a.StartsWith(start)); }
        public byte[] Put(string version, RSA by = null, string platform = Here, byte[] instead = null, string name = "OneFifteen.dll", int? size = null)
        {
            var mod = new byte[100000];
            new Random(version.GetHashCode()).NextBytes(mod);
            var said = Encoding.UTF8.GetBytes("{\"version\":\"" + version + "\",\"later\":1,\"files\":{\"" + platform + "\":{\"name\":\"" + name + "\",\"size\":" + (size ?? mod.Length) + ",\"sha256\":\"" + Updates.Hash(mod) + "\"}}}");
            lock (There)
            {
                There["latest/download/update.json"] = said;
                There["latest/download/update.sig"] = (by ?? key).SignData(said, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                There["download/v" + version + "/OneFifteen.dll"] = instead ?? mod;
            }
            return mod;
        }
    }

    sealed class Mine { public string dir, pending; public Updates u; public byte[] New => File.Exists(pending) ? File.ReadAllBytes(pending) : null; }
    static Mine Make(Releases r, string dir = null)
    {
        dir = dir ?? Tests.Dir();
        var m = new Mine { dir = dir, pending = Path.Combine(dir, "IPA", "Pending", "Plugins", "OneFifteen.dll") };
        m.u = new Updates(Path.Combine(dir, "own"), m.pending, "0.1.0", Here, r.Home, Of(key)) { Waits = new[] { 0.1 }, Every = 0.2, Answer = 5 };
        m.u.Start();
        return m;
    }

    public static void Everything()
    {
        key.KeySize = other.KeySize = 3072;
        Tests.Is(string.Join(" ", new[] { "0.1.1", "0.2.0", "1.0.0", "0.1.10", "0.1.0", "0.0.9", "0.1", "0.1.1-beta", "", null, "0.1.+2", "0.1. 2", "9999999.0.0" }.Select(v => Updates.Newer(v, "0.1.0") ? 1 : 0)) == "1 1 1 1 0 0 0 0 0 0 0 0 0", "what is newer");
        Tests.Is(Updates.Newer("0.1.10", "0.1.9") && !Updates.Newer("0.1.9", "0.1.10"), "by number, not by letter");

        var r = new Releases();
        var a = Make(r);
        var mod = r.Put("0.1.1");
        Thread.Sleep(300);
        Tests.Is(r.Count("") == 0 && a.u.Choice == null, "not in the menu: nothing is asked for");
        a.u.Allow(true);
        Tests.Is(Soon(() => a.u.Newest == "0.1.1") && a.u.Ready == null, "never asked: it only says there is one");
        a.u.Set(false);
        Thread.Sleep(500);
        Tests.Is(r.Count("download/") == 0 && a.New == null && Soon(() => File.ReadAllText(Path.Combine(a.dir, "own", "updates.txt")) == "off\n"), "no is no");
        a.u.Set(true);
        Tests.Is(Soon(() => a.u.Ready == "0.1.1") && a.New.SequenceEqual(mod), "yes: it is there for the next start");
        Tests.Is(Directory.GetFiles(Path.Combine(a.dir, "IPA"), "*", SearchOption.AllDirectories).Length == 1 && !File.Exists(Path.Combine(a.dir, "own", "update.part")), "and nothing else is");
        Thread.Sleep(600);
        Tests.Is(r.Count("download/") == 1, "once is enough");
        mod = r.Put("0.1.2");
        Tests.Is(Soon(() => a.u.Ready == "0.1.2") && a.New.SequenceEqual(mod), "one that is newer still takes its place");
        a.u.Set(false);
        Tests.Is(Soon(() => a.u.Ready == null && a.New == null), "no after all: it does not come");
        a.u.Set(true);
        Tests.Is(Soon(() => a.u.Ready == "0.1.2"), "and yes again");
        a.u.Stop();
        var next = new Updates(Path.Combine(a.dir, "own"), a.pending, "0.1.2", Here, r.Home, Of(key));
        Tests.Is(next.Choice == "on" && next.Ready == null, "the answer is kept");

        // what must never be taken
        foreach (var (what, put) in new (string, Action<Releases>)[]
        {
            ("signed by somebody else", x => x.Put("0.1.1", other)),
            ("changed after it was signed", x => { x.Put("0.1.1"); x.There["latest/download/update.json"][13]++; }),
            ("an empty signature", x => { x.Put("0.1.1"); x.There["latest/download/update.sig"] = new byte[0]; }),
            ("no signature", x => { x.Put("0.1.1"); x.There.Remove("latest/download/update.sig"); }),
            ("another file than was signed", x => x.Put("0.1.1", instead: new byte[100000])),
            ("half a file", x => x.Put("0.1.1", instead: new byte[50000])),
            ("a longer file", x => x.Put("0.1.1", instead: new byte[200000])),
            ("a name that leads elsewhere", x => x.Put("0.1.1", name: "../v0.1.1/OneFifteen.dll")),
            ("far too large", x => x.Put("0.1.1", size: 1 << 30)),
            ("for another version of the game", x => x.Put("0.1.1", platform: "pc 1.42.0")),
            ("for Quest", x => x.Put("0.1.1", platform: "quest 1.40.8")),
            ("the same version", x => x.Put("0.1.0")),
            ("an older version", x => x.Put("0.0.9")),
            ("nothing at all", x => { }),
        })
        {
            var x = new Releases();
            put(x);
            var m = Make(x);
            m.u.Set(true);
            m.u.Allow(true);
            Soon(() => x.Count("latest/download/update.json") >= 2);
            Tests.Is(m.New == null && m.u.Ready == null && !File.Exists(Path.Combine(m.dir, "own", "update.part")), "never taken: " + what);
            m.u.Stop();
        }

        // a match comes in the middle of it
        r = new Releases { Slow = 1500 };
        mod = r.Put("0.1.1");
        var b = Make(r);
        b.u.Set(true);
        b.u.Allow(true);
        Tests.Is(Soon(() => r.Count("download/") == 1), "half of it is here");
        Thread.Sleep(100);
        b.u.Allow(false);
        var asked = r.Count("");
        Thread.Sleep(2000);
        Tests.Is(b.New == null && b.u.Ready == null && r.Count("") == asked, "a match: it stops at once, and nothing is asked for in it");
        r.Slow = 0;
        b.u.Allow(true);
        Tests.Is(Soon(() => b.u.Ready == "0.1.1") && b.New.SequenceEqual(mod), "and goes on after it");
        b.u.Stop();

        // this once, whatever the answer to always is
        foreach (var answer in new bool?[] { null, false })
        {
            r = new Releases { Slow = 300 };
            var c = Make(r);
            c.u.Every = 60; c.u.Fresh = 0;
            if (answer is bool no) c.u.Set(no);
            c.u.Allow(true);
            Tests.Is(Soon(() => r.Count("latest/") > 0), "it has looked");
            Thread.Sleep(300);
            mod = r.Put("0.1.1");
            c.u.Peek();
            Tests.Is(Soon(() => c.u.Newest == "0.1.1") && c.u.Doing == null && r.Count("download/") == 0, "looked at again: it only says there is one");
            var changes = 0;
            c.u.Changed += () => changes++;
            c.u.Now();
            Tests.Is(c.u.Doing == "now" && changes == 1, "said at once");
            c.u.Now();
            Tests.Is(Soon(() => c.u.Ready == "0.1.1") && c.New.SequenceEqual(mod) && Soon(() => c.u.Doing == null), "there for the next start");
            Tests.Is(r.Count("download/") == 1 && c.u.Choice == (answer == null ? null : "off"), "once, and the answer is what it was");
            c.u.Stop();
        }
        r = new Releases();
        r.Put("0.1.1", instead: new byte[100000]);
        b = Make(r);
        b.u.Waits = new[] { 60.0 };
        b.u.Allow(true);
        Soon(() => b.u.Newest == "0.1.1");
        b.u.Now();
        Tests.Is(Soon(() => b.u.Doing == "failed") && b.u.Ready == null && b.New == null, "it did not come, and that is said");
        mod = r.Put("0.1.1");
        b.u.Now();
        Tests.Is(b.u.Doing == "now" && Soon(() => b.u.Ready == "0.1.1") && b.New.SequenceEqual(mod) && b.u.Doing == null, "tried again at once");
        b.u.Stop();

        // the key in the mod is one of ours in form
        Tests.Is(Convert.FromBase64String(Updates.Ours).Length == 384, "the key");
    }
}
