using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Threading;
using OneFifteen.Core;

/// <summary>What a server that means harm could send: maps, pictures and messages that would fill the disk or the memory, or leave their folder.</summary>
static class TakenTests
{
    static void Is(bool ok, string what) => Tests.Is(ok, what);
    static bool Until(Func<bool> check, double ms = 5000) { for (var end = Clock.Local + ms; Clock.Local < end; Thread.Sleep(2)) if (check()) return true; return false; }
    static string Folder() => Path.Combine(Path.GetTempPath(), "onefifteen-test-" + Guid.NewGuid().ToString("N"));
    static string[] Parts() => Directory.GetFileSystemEntries(Path.GetTempPath(), "onefifteen-*").Where(f => !f.Contains("-test-")).ToArray();

    static string Zip(params (string name, int size)[] files)
    {
        var path = Folder() + ".zip";
        using (var a = ZipFile.Open(path, ZipArchiveMode.Create))
            foreach (var (name, size) in files) using (var s = a.CreateEntry(name).Open()) s.Write(new byte[size], 0, size);
        return path;
    }
    static bool Throws(Action a) { try { a(); return false; } catch (Exception) { return true; } }

    public static void Everything()
    {
        var had = Parts();
        var to = Folder();
        var zip = Zip(("Info.dat", 10), ("song.egg", 1000), ("../out.txt", 5), ("/abs.txt", 5), ("a/b.txt", 5), ("a\\c.txt", 5), ("..", 5), ("C:d.txt", 5), ("Info.dat:x", 5));
        Taken.Unpack(zip, to);
        Is(string.Join(" ", Directory.GetFileSystemEntries(to).Select(Path.GetFileName).OrderBy(f => f, StringComparer.Ordinal)) == "Info.dat song.egg" && !File.Exists(zip), "only what lies flat in it");
        Is(!File.Exists(Path.Combine(to, "..", "out.txt")), "nothing beside its folder");

        zip = Zip(("Info.dat", 10), ("big", 3000000));
        to = Folder();
        Is(Throws(() => Taken.Unpack(zip, to, 2000000)) && !Directory.Exists(to) && !File.Exists(zip), "a file too large: nothing of it is kept");
        zip = Zip(("a", 900000), ("b", 900000), ("c", 900000));
        Is(Throws(() => Taken.Unpack(zip, to, 1000000, 2000000)) && !Directory.Exists(to), "all of it too large");
        // one that says it is small: its size in the directory at the end and before the file itself
        zip = Zip(("big", 3000000));
        var b = File.ReadAllBytes(zip);
        for (var i = 0; i + 30 < b.Length; i++)
        {
            var o = BitConverter.ToUInt32(b, i) == 0x02014b50 ? 24 : BitConverter.ToUInt32(b, i) == 0x04034b50 ? 22 : 0;
            if (o != 0) BitConverter.GetBytes(100).CopyTo(b, i + o);
        }
        File.WriteAllBytes(zip, b);
        var small = Throws(() => Taken.Unpack(zip, to, 2000000));
        Is(small || new DirectoryInfo(to).GetFiles().Sum(f => f.Length) <= 2000000, "what a zip says of itself is not believed");
        File.WriteAllText(zip, "no zip");
        Is(Throws(() => Taken.Unpack(zip, to)) && !File.Exists(zip), "no zip at all");
        Is(Parts().Except(had).Count() == 0, "nothing is left lying about");

        byte[] Png(int w, int h) => new byte[] { 0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82 }.Concat(BitConverter.GetBytes(w).Reverse()).Concat(BitConverter.GetBytes(h).Reverse()).Concat(new byte[20]).ToArray();
        byte[] Jpeg(int w, int h) => new byte[] { 0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 17, 8, (byte)(h >> 8), (byte)h, (byte)(w >> 8), (byte)w }.Concat(new byte[20]).ToArray();
        Is(Taken.Fits(Png(128, 128)) && Taken.Fits(Png(4096, 4096)) && Taken.Fits(Jpeg(400, 400)) && Taken.Fits(Jpeg(1500, 900)), "proper pictures");
        Is(!Taken.Fits(Png(50000, 50000)) && !Taken.Fits(Png(-1, 1)) && !Taken.Fits(Png(0, 5)) && !Taken.Fits(Png(int.MaxValue, int.MaxValue)) && !Taken.Fits(Jpeg(65535, 65535)), "a small file with a huge picture in it");
        Is(!Taken.Fits(null) && !Taken.Fits(new byte[0]) && !Taken.Fits(new byte[100]) && !Taken.Fits(Encoding.ASCII.GetBytes("<svg xmlns='http://www.w3.org/2000/svg'/>")) && !Taken.Fits(new byte[] { 0xff, 0xd8 }.Concat(Enumerable.Repeat((byte)0xff, 100)).ToArray()), "no picture we know");
        Is(!Taken.Fits(new byte[] { 0xd7, 0xcd, 0xc6, 0x9a }.Concat(new byte[100]).ToArray()), "nor a drawing Windows would carry out");
        foreach (var f in new[] { "team", "player" }.Select(n => Path.Combine(Tests.examples, n + ".bin")).Where(File.Exists)) Is(Taken.Fits(File.ReadAllBytes(f)), f);
        var random = new Random(5);
        for (var i = 0; i < 20000; i++)
        {
            var j = Jpeg(400, 400);
            for (var k = random.Next(1, 6); k > 0; k--) j[random.Next(2, j.Length)] = (byte)random.Next(256);
            Taken.Fits(j.Take(random.Next(j.Length + 1)).ToArray());
        }

        // a message without end, which no server of ours ever sends
        var server = new Server();
        var line = new Connection(new Uri("ws://127.0.0.1:" + server.Port + "/mod/ws"), () => "k", () => new { type = "hello" }, new Clock()) { Waits = new[] { 10 } };
        line.Start();
        Is(Until(() => server.Count("hello") == 1), "connected");
        server.Say("{\"type\":\"error\",\"message\":\"" + new string('x', 3000000) + "\"}");
        Is(Until(() => { while (line.TryHear(out var h)) if (h.message?.type == "error") return true; return false; }), "a large one is read");
        server.Say("{\"type\":\"error\",\"message\":\"" + new string('x', 9000000) + "\"}");
        Is(Until(() => server.Count("hello") == 2), "one without end: hung up, and connected again");
        line.Stop();

        // the same for an answer about a replay
        var times = 0;
        server.Replay = (method, run, body) => ++times == 1 ? "{\"status\":\"kept\",\"reason\":\"" + new string('x', 1000000) + "\"}" : "{\"status\":\"kept\"}";
        var dir = Folder();
        Directory.CreateDirectory(Path.Combine(dir, "replays", "unsent"));
        File.WriteAllText(Path.Combine(dir, "replays", "unsent", "run_1.bsor"), "x");
        var r = new Replays(dir, new Uri("http://127.0.0.1:" + server.Port + "/mod"), () => "k", run => false) { Waits = new[] { 0.03 } };
        r.Start();
        r.Quiet(true);
        Is(Until(() => File.Exists(Path.Combine(dir, "replays", "run_1.bsor"))) && times == 2, "an answer that long is none, and it is asked again: " + times);
        r.Stop();
    }
}
