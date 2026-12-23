using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OneFifteen.Core;

/// <summary>The core without the game: every example of the protocol, the recording, and what the session does when things go wrong. pc/test.sh runs it.</summary>
static class Tests
{
    static int bad, good;
    static string examples;

    static void Is(bool ok, string what) { if (ok) good++; else { bad++; Console.WriteLine("  WRONG: " + what); } }
    static void Same(byte[] a, byte[] b, string what)
    {
        var at = 0;
        while (at < a.Length && at < b.Length && a[at] == b[at]) at++;
        Is(a.Length == b.Length && at == a.Length, what + ": " + a.Length + " and " + b.Length + " bytes, the first difference at " + at);
    }
    static bool Until(Func<bool> check, Action tick, double ms = 5000)
    {
        for (var end = Clock.Local + ms; Clock.Local < end; Thread.Sleep(2)) { tick(); if (check()) return true; }
        return false;
    }

    static int Main(string[] args)
    {
        examples = args[0];
        Log.Warn = s => Console.WriteLine("  warn: " + s);
        foreach (var t in new Action[] { Examples, ReplayFile, Rings, BigBatches, Threads, Windows, Uploads, HeldAlone, HeldForNothing, SteppedOut, LeavingSlowly, LeftUnheard, NoSound, Stale, Playing, KeyMadeAnew })
        {
            Console.WriteLine(t.Method.Name);
            try { t(); } catch (Exception e) { Is(false, e.ToString()); }
        }
        Console.WriteLine(good + " right, " + bad + " wrong");
        return bad == 0 ? 0 : 1;
    }

    // ------------------------------------------------------------ the examples

    static void Examples()
    {
        var not = 0;
        foreach (var file in Directory.GetFiles(examples).OrderBy(f => f, StringComparer.Ordinal))
        {
            var name = Path.GetFileName(file);
            var json = name.EndsWith(".json");
            if (name.StartsWith("server.")) FromServer(name, File.ReadAllText(file));
            else if (name.StartsWith("game.")) FromGame(name, JObject.Parse(File.ReadAllText(file)));
            else if (name.StartsWith("play.") && json) Batch(name, JObject.Parse(File.ReadAllText(file)), File.ReadAllBytes(file.Replace(".json", ".bin")));
            else if (name.StartsWith("replay.") && json) Is(JObject.Parse(File.ReadAllText(file))["status"] != null, name);
            else if (name.StartsWith("play.") && File.Exists(file.Replace(".bin", ".json"))) continue;
            else if (name.StartsWith("feed.")) { var from = JObject.Parse(File.ReadAllText(file)); Within(from, JObject.Parse(JsonConvert.SerializeObject(Json.Read<FeedMessage>(from.ToString()))), name); }
            else if (name.StartsWith("viewer.watch")) Both(JObject.Parse(File.ReadAllText(file)), JObject.Parse(File.ReadAllText(file)).ToObject<WatchMessage>(), name);
            // the reading of batches has its own tests
            else if (name.StartsWith("play.bad.") || name.StartsWith("viewer.")) not++;
            else if (name != "replay.bsor") Is(false, "an example nobody reads: " + name);
        }
        Console.WriteLine("  " + not + " examples are not meant for a game");
    }

    static void FromServer(string name, string text)
    {
        var from = JObject.Parse(text);
        var m = Json.Read<ServerMessage>(text);
        Is(m.type == (string)from["type"], name);
        if (m.type == "page") { Within(from, JObject.Parse(JsonConvert.SerializeObject(Json.Read<PageMessage>(text))), name); return; }
        foreach (var p in from.Properties())
        {
            if (m.type == "state") break;
            if (m.type == "welcome" && p.Name == "protocol") continue;
            if (p.Name == "site") { Within(p.Value, JObject.FromObject(m.site), name); continue; }
            var f = typeof(ServerMessage).GetField(p.Name);
            Is(f != null && JToken.DeepEquals(JToken.FromObject(f.GetValue(m) ?? JValue.CreateNull()), p.Value.Type == JTokenType.Null ? JToken.FromObject(JValue.CreateNull()) : p.Value) || p.Value.Type == JTokenType.Null && f?.GetValue(m) == null, name + ": " + p.Name);
        }
        if (m.type != "state") return;
        // everything that is in it must have a place in ours, down to the last
        var s = JObject.Parse(JsonConvert.SerializeObject(Json.Read<State>(text)));
        from.Remove("type");
        Within(from, s, name);
    }

    static void Within(JToken a, JToken b, string at)
    {
        if (a is JObject o) foreach (var p in o.Properties()) { var q = (b as JObject)?[p.Name]; Is(q != null, at + "." + p.Name + " is not read"); if (q != null) Within(p.Value, q, at + "." + p.Name); }
        else if (a is JArray l) { Is(b is JArray k && k.Count == l.Count, at); for (var i = 0; i < l.Count; i++) Within(l[i], b[i], at + "[" + i + "]"); }
        else Is(a.Type == JTokenType.Null ? b.Type == JTokenType.Null : a.Type == JTokenType.String ? (string)a == (string)b : a.Type == JTokenType.Boolean ? (bool)a == (bool)b : (double)a == (double)b, at + ": " + a + " and " + b);
    }

    static void FromGame(string name, JObject from)
    {
        // what is really sent is looked at in the other tests; here, that what the types write is what the example has
        object ours = null;
        if (name.StartsWith("game.result")) ours = from.ToObject<Result>();
        if (name.StartsWith("game.live"))
            ours = new Live { runId = (string)from["runId"], songTime = (double)from["songTime"], score = (int)from["score"], maxSoFar = (int)from["maxSoFar"], combo = (int)from["combo"], misses = (int)from["misses"],
                health = (float)from["health"], failed = (bool)from["failed"], paused = (bool)from["paused"] };
        if (name.StartsWith("game.look")) ours = from.ToObject<LookMessage>();
        if (name.StartsWith("game.act")) ours = from.ToObject<ActMessage>();
        if (ours == null) { Is(from["type"] != null, name); return; }
        Both(from, ours, name);
    }
    static void Both(JObject from, object ours, string name)
    {
        var w = JObject.Parse(Json.Write(ours));
        Within(from, w, name);
        Within(w, from, name);
    }

    static float F(JToken t) => (float)(double)t;
    static Place P(JToken t) => new Place { x = F(t["position"][0]), y = F(t["position"][1]), z = F(t["position"][2]), qx = F(t["rotation"][0]), qy = F(t["rotation"][1]), qz = F(t["rotation"][2]), qw = F(t["rotation"][3]) };

    /// <summary>What the JSON says goes in at the front, and the bytes of the .bin have to come out.</summary>
    static void Batch(string name, JObject j, byte[] want)
    {
        var b = new Batch((string)j["runId"], j["begin"].Type == JTokenType.Null ? null : JsonConvert.SerializeObject(j["begin"]), (double)j["from"], (int)j["seq"]);
        foreach (var p in j["poses"]) Is(b.Add(new Frame { time = F(p["time"]), head = P(p["head"]), left = P(p["left"]), right = P(p["right"]) }), name + ": a pose was left out");
        foreach (var n in j["notes"])
        {
            var x = new Note { time = F(n["time"]), noteTime = F(n["noteTime"]), end = (byte)Array.IndexOf(new[] { "good", "bad", "miss", "bomb" }, (string)n["end"]), color = (sbyte)n["colorType"], line = (short)n["lineIndex"],
                layer = (short)n["lineLayer"], direction = (short)n["cutDirection"], scoring = (sbyte)n["scoringType"], gameplay = (byte)n["gameplayType"] };
            if (n["cut"] is JObject c)
            {
                x.saber = (byte)c["saberType"]; x.speedOk = (bool)c["speedOk"]; x.directionOk = (bool)c["directionOk"]; x.saberOk = (bool)c["saberTypeOk"]; x.tooSoon = (bool)c["tooSoon"];
                x.speed = F(c["saberSpeed"]); x.dirX = F(c["saberDirection"][0]); x.dirY = F(c["saberDirection"][1]); x.dirZ = F(c["saberDirection"][2]);
                x.timeDeviation = F(c["timeDeviation"]); x.directionDeviation = F(c["directionDeviation"]);
                x.pointX = F(c["point"][0]); x.pointY = F(c["point"][1]); x.pointZ = F(c["point"][2]);
                x.normalX = F(c["normal"][0]); x.normalY = F(c["normal"][1]); x.normalZ = F(c["normal"][2]);
                x.distance = F(c["distanceToCenter"]); x.angle = F(c["angle"]); x.before = F(c["before"]); x.after = F(c["after"]);
            }
            b.Add(x);
        }
        foreach (var n in j["numbers"])
            b.Add(new Numbers { time = F(n["time"]), score = (int)(uint)n["score"], maxSoFar = (int)(uint)n["maxSoFar"], combo = (int)n["combo"], misses = (int)n["misses"], energy = F(n["energy"]), multiplier = (int)n["multiplier"], progress = F(n["progress"]), failed = (bool)n["failed"] });
        foreach (var w in j["walls"])
            b.Add(new Wall { time = F(w["time"]), wallTime = F(w["wallTime"]), duration = F(w["duration"]), line = (short)w["lineIndex"], layer = (short)w["lineLayer"], width = (short)w["width"], height = (short)w["height"], energy = F(w["energy"]) });
        foreach (var h in j["heights"]) b.Add(new Height { time = F(h["time"]), height = F(h["height"]) });
        foreach (var p in j["pauses"]) b.Add(new Pause { at = (double)p["at"], time = F(p["time"]), paused = (bool)p["paused"] });
        var got = b.Whole((double)j["at"], (int)j["fps"], (double)j["to"], (string)j["end"].SelectToken("end"));
        if (name == "play.new-section.json")
        {
            // the same, but for the section nobody knows
            var extra = new byte[] { 200, 13, 0 }.Concat(Encoding.ASCII.GetBytes("something new")).ToArray();
            for (var i = 0; i + extra.Length <= want.Length; i++) if (want.Skip(i).Take(extra.Length).SequenceEqual(extra)) { want = want.Take(i).Concat(want.Skip(i + extra.Length)).ToArray(); break; }
        }
        Same(got, want, name);
    }

    /// <summary>The example file, read here and written again by the mod.</summary>
    static void ReplayFile()
    {
        var want = File.ReadAllBytes(Path.Combine(examples, "replay.bsor"));
        var r = new BinaryReader(new MemoryStream(want));
        Func<string> text = () => Encoding.UTF8.GetString(r.ReadBytes(r.ReadInt32()));
        Is(r.ReadInt32() == 0x442D3D69 && r.ReadByte() == 1 && r.ReadByte() == 0, "the beginning");
        var a = new About { version = text(), gameVersion = text(), startedAt = long.Parse(text()) * 1000, playerId = text(), playerName = text(), store = text(), tracking = text(), headset = text(), controller = text(), hash = text().ToLower(), songName = text(), mapper = text(), difficulty = text() };
        var result = new Result { shownScore = r.ReadInt32(), end = "clear" };
        a.mode = text(); a.environment = text(); a.modifiers = text().Split(',').ToList(); result.failed = a.modifiers.Contains("NF");
        a.jumpDistance = r.ReadSingle(); a.leftHanded = r.ReadBoolean(); a.height = r.ReadSingle(); r.ReadBytes(12);
        var b = new Bsor(a) { Result = result };
        Func<Place> place = () => new Place { x = r.ReadSingle(), y = r.ReadSingle(), z = r.ReadSingle(), qx = r.ReadSingle(), qy = r.ReadSingle(), qz = r.ReadSingle(), qw = r.ReadSingle() };
        r.ReadByte();
        for (var n = r.ReadInt32(); n > 0; n--) b.Add(new Frame { time = r.ReadSingle(), fps = r.ReadInt32(), head = place(), left = place(), right = place() });
        r.ReadByte();
        for (var n = r.ReadInt32(); n > 0; n--)
        {
            var id = r.ReadInt32();
            var x = new Note { scoring = (sbyte)(id / 10000 - 2), line = (short)(id / 1000 % 10), layer = (short)(id / 100 % 10), color = (sbyte)(id / 10 % 10 == 3 ? -1 : id / 10 % 10), direction = (short)(id % 10), time = r.ReadSingle(), noteTime = r.ReadSingle(), end = (byte)r.ReadInt32() };
            if (x.Cut)
            {
                x.speedOk = r.ReadBoolean(); x.directionOk = r.ReadBoolean(); x.saberOk = r.ReadBoolean(); x.tooSoon = r.ReadBoolean();
                x.speed = r.ReadSingle(); x.dirX = r.ReadSingle(); x.dirY = r.ReadSingle(); x.dirZ = r.ReadSingle(); x.saber = (byte)r.ReadInt32();
                x.timeDeviation = r.ReadSingle(); x.directionDeviation = r.ReadSingle(); x.pointX = r.ReadSingle(); x.pointY = r.ReadSingle(); x.pointZ = r.ReadSingle();
                x.normalX = r.ReadSingle(); x.normalY = r.ReadSingle(); x.normalZ = r.ReadSingle(); x.distance = r.ReadSingle(); x.angle = r.ReadSingle(); x.before = r.ReadSingle(); x.after = r.ReadSingle();
            }
            b.Notes.Insert(0, x); // the wrong way round: writing puts them in order
        }
        r.ReadByte();
        for (var n = r.ReadInt32(); n > 0; n--) { var id = r.ReadInt32(); b.Walls.Add(new Wall { line = (short)(id / 100), layer = (short)(id / 10 % 10), width = (short)(id % 10), energy = r.ReadSingle(), time = r.ReadSingle(), wallTime = r.ReadSingle() }); }
        r.ReadByte();
        for (var n = r.ReadInt32(); n > 0; n--) b.Heights.Add(new Height { height = r.ReadSingle(), time = r.ReadSingle() });
        r.ReadByte();
        for (var n = r.ReadInt32(); n > 0; n--) { var s = r.ReadInt64(); var t = r.ReadSingle(); b.Pauses.Add(new Pause { at = 1000, time = t, paused = true }); b.Pauses.Add(new Pause { at = 1000 + s * 1000, time = t }); }
        var o = new MemoryStream();
        b.Write(o);
        Same(o.ToArray(), want, "replay.bsor");
        using (var sha = SHA256.Create()) Is(string.Concat(sha.ComputeHash(o.ToArray()).Select(x => x.ToString("x2"))) == (string)JObject.Parse(File.ReadAllText(Path.Combine(examples, "replay.kept.json")))["sha256"], "its hash");
    }

    // ------------------------------------------------------------ recording

    static void Rings()
    {
        var r = new Ring<int>(1000);
        long sum = 0, want = 0;
        var t = new Thread(() => { for (var n = 0; n < 200000;) if (r.Peek(out var x)) { sum += x; r.Next(); n++; } });
        t.Start();
        for (var i = 0; i < 200000; i++) { want += i; while (true) { var lost = r.Lost; r.Put(i); if (r.Lost == lost) break; Thread.Yield(); } }
        t.Join();
        Is(sum == want, "all that went in came out");
    }

    static Frame At(float t) => new Frame { time = t, fps = 90, head = new Place { y = 1.7f, qw = 1 }, left = new Place { qw = 1 }, right = new Place { qw = 1 } };
    static About Some(string hash = null) => new About { version = "0.2.0", platform = "pc", gameVersion = "1.40.8", hash = hash ?? new string('a', 40), difficulty = "Hard", mode = "Standard", environment = "E", height = 1.8f, jumpDistance = 18 };

    /// <summary>A computer that stood still for a while: far more than one batch holds, all at once.</summary>
    static void BigBatches()
    {
        Bsor saved = null;
        var r = new Recorder("run_x", () => 1000, (id, b) => saved = b);
        r.Begin(Some());
        var kept = 0;
        for (var i = 0; i < 3000; i++) { var t = i / 100f; if (r.Drawn(t)) { r.Add(At(t)); kept++; } if (i % 2 == 0) r.Add(new Note { time = t, noteTime = t, line = (short)(i % 1000) }); r.Add(new Numbers { time = t, score = i }); if (i % 700 == 0) Thread.Sleep(5); }
        r.Drawn(100); r.Add(At(100)); kept++;
        r.End(new Result { end = "clear" });
        Is(Until(() => saved != null, () => { }), "saved");
        int notes = 0, poses = 0, numbers = 0, to = 0, seq = 0, big = 0;
        var last = 0;
        r.Picture.Send(0);
        while (r.Picture.TryNext(out var s))
        {
            r.Picture.Have(seq + 1);
            var b = s.Array.Skip(s.Offset).Take(s.Count).ToArray();
            big = Math.Max(big, b.Length);
            Is(BitConverter.ToInt32(b, 4) == seq++, "numbered in order");
            Is(BitConverter.ToInt32(b, 16) == to || seq == 1, "begins where the one before ended");
            to = BitConverter.ToInt32(b, 20);
            Is(to >= BitConverter.ToInt32(b, 16), "forwards");
            last += b[1];
            for (var at = 28 + b[2]; at < b.Length;) { int k = b[at], n = BitConverter.ToUInt16(b, at + 1); at += 3 + n; if (k == 2) poses += n / 44; if (k == 3) notes += n / 84; if (k == 4) numbers += n / 24; }
        }
        Is(big <= OneFifteen.Core.Batch.Most, "none over 16 KB: " + big);
        Is(notes == 1500 && saved.Notes.Count == 1500 && numbers == 3000, "every note and number is there: " + notes + ", " + saved.Notes.Count + ", " + numbers);
        Is(poses > 1700 && poses <= 1802, "about 60 poses a second: " + poses);
        Is(last == 1 && to == 1000000, "one last batch, at the end");
        var o = new MemoryStream();
        saved.Write(o);
        Is(o.Length > kept * 92 && o.Length < kept * 92 + 1500 * 96 + 1000, "the file has every frame: " + o.Length);
    }

    /// <summary>What a song costs the game's thread: nothing allocated, and next to no time.</summary>
    static void Threads()
    {
        var saved = false;
        var r = new Recorder("run_x", () => 1000, (id, b) => saved = true);
        r.Begin(Some());
        Thread.Sleep(50);
        var w = System.Diagnostics.Stopwatch.StartNew();
        double worst = 0;
        long before = 0;
        for (var i = 0; i < 500; i++)
        {
            var from = w.Elapsed.TotalMilliseconds;
            var t = i / 500f;
            if (r.Drawn(t)) r.Add(At(t));
            r.Add(new Numbers { time = t, score = i / 9 });
            if (i == 20) before = GC.GetAllocatedBytesForCurrentThread();
            if (i > 20) worst = Math.Max(worst, w.Elapsed.TotalMilliseconds - from);
            Thread.Sleep(2);
        }
        Is(GC.GetAllocatedBytesForCurrentThread() == before, "allocated " + (GC.GetAllocatedBytesForCurrentThread() - before) + " bytes on the game's thread");
        Console.WriteLine("  the slowest of 500 frames took " + worst.ToString("F3") + " ms");
        r.End(new Result { end = "quit" });
        Is(Until(() => saved, () => { }), "saved");
        Is(r.Picture.Count >= 4 && r.Picture.Count <= 8, "a batch every quarter second: " + r.Picture.Count);
    }

    static void Windows()
    {
        var p = new Picture("run_x");
        var b = new Batch("run_x", "{}", 0, 0);
        for (var i = 0; i < 100; i++) b.Close(p, 0, 90, i == 99 ? "clear" : null);
        Func<int> take = () => { var n = 0; while (p.TryNext(out _)) n++; return n; };
        Is(take() == 0, "nothing before it is asked for");
        p.Send(0);
        Is(take() == 32, "32 at most past what was confirmed");
        p.Have(10);
        Is(take() == 10, "ten more");
        p.Have(5);
        Is(take() == 0, "never back because of live.have");
        p.Send(3);
        Is(p.TryNext(out var s) && BitConverter.ToInt32(s.Array, s.Offset + 4) == 3, "back when asked to");
        p.Send(null);
        Is(take() == 0, "not wanted");
        p.Send(90);
        p.NewLine();
        Is(take() == 0, "a new line begins with nothing asked for");
        p.Send(90);
        Is(take() == 10, "to the last");
        for (var i = 0; !p.Closed || i < 5; i++) b.Close(p, 0, 90, null);
        Is(p.Count == 100, "nothing after the last");
        var full = new Picture("run_x");
        var big = new Batch("run_x", "{}", 0, 0);
        for (var i = 0; i < 3000 && !full.Closed; i++) { for (var k = 0; k < 56; k++) big.Add(new Note()); big.Close(full, 0, 90, null); }
        Is(full.Closed && full.Count > 1500 && full.Count < 1800, "closed at 8 MB: " + full.Count);
    }

    // ------------------------------------------------------------ the session

    sealed class Pretend : IGame
    {
        public Session session;
        public bool menu = true, other;
        public int loads, enters, leaves;
        public Action<string> done;
        public double beginsAt;
        /// <summary>The way back to the menu takes until the test calls session.Ended.</summary>
        public bool slow;
        public bool CanEnter => menu;
        public bool InOtherSong => other;
        public void Load(Run run, Action<int> percent, Action<string> d) { loads++; done = d; }
        public void Enter(Run run) { enters++; session.Record(); }
        public void BeginAt(double local) => beginsAt = local;
        public void Leave() { leaves++; if (slow) return; menu = true; session.Ended(); }
    }

    static string Dir() { var d = Path.Combine(Path.GetTempPath(), "onefifteen-test-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(d); File.WriteAllText(Path.Combine(d, "device.key"), "of15_test"); return d; }

    static (Server, Pretend, Session, string) New()
    {
        var server = new Server();
        var game = new Pretend();
        var dir = Dir();
        var s = new Session(game, dir, new Uri("ws://127.0.0.1:" + server.Port + "/mod/ws"), "0.2.0", "pc", "1.40.8");
        s.Connection.Waits = new[] { 20 };
        s.Replays.Waits = new[] { 0.05 };
        s.SetAccount("7", "Name", "steam");
        game.session = s;
        s.Start();
        Is(Until(() => server.Said("hello"), s.Tick), "connected");
        return (server, game, s, dir);
    }

    static JObject StateOf(string file, string run = null, Action<JObject> change = null)
    {
        var o = JObject.Parse(File.ReadAllText(Path.Combine(examples, "server.state." + file + ".json")));
        if (run != null) o["run"]["id"] = run;
        change?.Invoke(o);
        return o;
    }

    static void Hold(Server server, Pretend game, Session s)
    {
        server.Say(StateOf("loading"));
        Is(Until(() => game.done != null, s.Tick), "told to load");
        game.done(null);
        server.Say(StateOf("entering"));
        Is(Until(() => game.enters > 0, s.Tick), "told to go in");
        s.Ready();
        Is(Until(() => server.Said("progress", "ready"), s.Tick), "ready");
    }

    static void HeldAlone()
    {
        var (server, game, s, _) = New();
        s.HeldAloneMs = 300;
        Hold(server, game, s);
        server.Cut();
        Until(() => false, s.Tick, 500);
        Is(game.leaves == 0, "a short break changes nothing");
        server.Away = true;
        server.Cut();
        Is(Until(() => game.leaves == 1, s.Tick), "taken back after a while without a connection");
        Is(Until(() => game.loads == 2, s.Tick), "loads it again");
        game.done(null);
        Until(() => false, s.Tick, 300);
        Is(game.enters == 1, "not back in without a connection");
        server.Away = false;
        server.Forget();
        Is(Until(() => server.Said("hello"), s.Tick), "connected again");
        server.Say(StateOf("entering"));
        Is(Until(() => game.enters == 2, s.Tick), "back in");
        s.Ready();
        server.Say(StateOf("starting"));
        Is(Until(() => game.beginsAt != 0, s.Tick), "begins");
        server.Away = true;
        server.Cut();
        Until(() => false, s.Tick, 600);
        Is(game.leaves == 1, "once the beginning is known nothing takes them out");
        s.Began(Some());
        Until(() => false, s.Tick, 600);
        Is(game.leaves == 1, "nor while playing");
        s.Stop();
    }

    static void HeldForNothing()
    {
        foreach (var how in new[] { "unlinked", "no run", "another run", "stopped" })
        {
            var (server, game, s, _) = New();
            Hold(server, game, s);
            if (how == "unlinked") server.Say(new { type = "unlinked" });
            if (how == "no run") server.Say(StateOf("picking"));
            if (how == "another run") server.Say(StateOf("loading", "run_other"));
            if (how == "stopped") server.Say(StateOf("stopped"));
            Is(Until(() => game.leaves == 1, s.Tick), how + ": out of the held song");
            Until(() => false, s.Tick, 100);
            Is(game.enters == 1, how + ": and not in again");
            s.Stop();
        }
        foreach (var how in new[] { "unlinked", "no run" })
        {
            var (server, game, s, _) = New();
            Hold(server, game, s);
            server.Say(StateOf("starting"));
            Is(Until(() => game.beginsAt != 0, s.Tick), "begins");
            s.Began(Some());
            if (how == "unlinked") server.Say(new { type = "unlinked" }); else server.Say(StateOf("picking"));
            Until(() => false, s.Tick, 200);
            Is(game.leaves == 0, how + ": a song that is on goes on");
            s.Stop();
        }
    }

    static void SteppedOut()
    {
        var (server, game, s, _) = New();
        Hold(server, game, s);
        s.StepOut();
        Is(game.leaves == 1 && Until(() => server.Said("progress", "left"), s.Tick), "out, and said so");
        Is(Until(() => game.loads == 2, s.Tick), "loads it again");
        game.done(null);
        Until(() => false, s.Tick, 200);
        Is(game.enters == 1 && s.SteppedOut, "stays out");
        s.StepIn();
        Is(game.enters == 2, "back in by hand");
        s.Ready();
        server.Say(StateOf("starting"));
        Is(Until(() => game.beginsAt != 0, s.Tick), "begins");
        s.StepOut();
        s.Began(Some());
        s.StepOut();
        Is(game.leaves == 1, "no way out once the beginning is known");
        s.Stop();
    }

    /// <summary>The fade back to the menu takes a while. Nobody is started without this player meanwhile, and nothing starts here.</summary>
    static void LeavingSlowly()
    {
        var (server, game, s, _) = New();
        Hold(server, game, s);
        game.slow = true;
        server.Forget();
        s.StepOut();
        Is(Until(() => server.Said("progress", "left"), s.Tick), "said before the menu is back");
        server.Say(StateOf("starting"));
        Until(() => false, s.Tick, 200);
        Is(game.beginsAt == 0, "a start that comes now is not taken up");
        Is(!server.Said("progress", "ready"), "nor is it ready again");
        server.Cut();
        server.Forget();
        Is(Until(() => server.Said("progress", "left"), s.Tick), "left, said again after a drop");
        Is((string)server.Heard.First(m => (string)m["type"] == "hello")["runId"] == null, "and not in hello either");
        s.Ended();
        Is(game.leaves == 1 && Until(() => game.loads == 2, s.Tick), "loads it again");
        s.Stop();
    }

    /// <summary>Out of the held song while the line is down or dead: the server still has them as ready, so hello may not say they are still in there.</summary>
    static void LeftUnheard()
    {
        foreach (var how in new[] { "down", "dead" })
        {
            var (server, game, s, _) = New();
            Hold(server, game, s);
            if (how == "down") { server.Away = true; server.Cut(); Is(Until(() => !s.Connected, s.Tick), "the line is down"); }
            s.StepOut();
            Is(Until(() => game.loads == 2, s.Tick), "loads it again");
            game.done(null);
            // dead: the game believes it has said so, and nothing ever answers
            if (how == "dead") { Until(() => false, s.Tick, 100); server.Cut(); }
            server.Forget();
            server.Away = false;
            Is(Until(() => server.Said("progress", "loaded"), s.Tick), how + ": connected again, and says where it stands");
            Func<string> hello = () => (string)server.Heard.First(m => (string)m["type"] == "hello")["runId"];
            Is(hello() == null, how + ": hello does not name the run");
            Func<string, Action<JObject>> told = state => o => o["run"]["players"].First(p => (string)p["id"] == (string)o["you"]["id"])["state"] = state;
            server.Say(StateOf("entering", null, told("ready")));
            Until(() => false, s.Tick, 100);
            server.Cut();
            server.Forget();
            Is(Until(() => server.Said("hello"), s.Tick) && hello() == null, how + ": nor while the server still has them as ready");
            server.Say(StateOf("entering", null, told("loaded")));
            Until(() => false, s.Tick, 100);
            server.Cut();
            server.Forget();
            Is(Until(() => server.Said("hello"), s.Tick) && hello() == "run_0000000000000000000001", how + ": it does once the server knows");
            Is(game.enters == 1, how + ": never back in by itself");
            s.Stop();
        }
    }

    static void NoSound()
    {
        var (server, game, s, _) = New();
        server.Say(StateOf("loading"));
        Until(() => game.done != null, s.Tick);
        game.done(null);
        server.Say(StateOf("entering"));
        Is(Until(() => game.enters == 1, s.Tick), "told to go in");
        s.NoSound();
        Is(game.leaves == 1 && Until(() => server.Said("progress", "left"), s.Tick) && !server.Said("progress", "ready"), "out, never ready");
        Is(Until(() => game.loads == 2, s.Tick), "loads it again");
        game.done(null);
        Until(() => false, s.Tick, 100);
        Is(game.enters == 1 && s.SteppedOut, "not in by itself");
        s.Stop();
    }

    static void Stale()
    {
        var (server, game, s, _) = New();
        game.other = true;
        game.menu = false;
        server.Say(StateOf("loading"));
        Is(Until(() => server.Said("progress", "failed"), s.Tick), "in another song, and says so");
        Is(game.loads == 0, "nothing is loaded meanwhile");
        game.other = false;
        game.menu = true;
        Is(Until(() => game.loads == 1, s.Tick, 1000), "at once when that is over");
        var first = game.done;
        server.Say(StateOf("loading", "run_other"));
        Is(Until(() => game.loads == 2, s.Tick), "the next map");
        server.Forget();
        first(null);
        Until(() => false, s.Tick, 100);
        Is(!server.Said("progress", "loaded"), "the late one is not taken for it");
        game.done(null);
        Is(Until(() => server.Said("progress", "loaded"), s.Tick), "loaded");
        s.Stop();
    }

    /// <summary>The server made another key while the first was on its way: the game asks for its code again, not for a new one.</summary>
    static void KeyMadeAnew()
    {
        var (server, game, s, _) = New();
        server.Say(new { type = "unlinked" });
        Is(Until(() => server.Said("link.new"), s.Tick), "asks for a code");
        server.Say(new { type = "link.code", linkId = "link_1", secret = "s", code = "ABC123", expiresAt = 0 });
        server.Forget();
        server.Unknown = true;
        server.Say(new { type = "linked", key = "of15_first", player = "Erin" });
        Is(Until(() => server.Said("hello"), s.Tick), "comes back with the key");
        server.Say(new { type = "unlinked" });
        Is(Until(() => server.Said("link.resume"), s.Tick) && !server.Said("link.new"), "asks for the same code's key");
        server.Forget();
        server.Unknown = false;
        server.Say(new { type = "linked", key = "of15_second", player = "Erin" });
        Is(Until(() => server.Said("hello"), s.Tick), "comes back with the other");
        server.Say(new { type = "unlinked" });
        Is(Until(() => server.Said("link.new"), s.Tick), "unlinked later: a new code");
        s.Stop();
    }

    /// <summary>A whole song: live picture through a drop, result saved before the menu is back, replay sent after its ack.</summary>
    static void Playing()
    {
        var (server, game, s, dir) = New();
        var body = new byte[0];
        server.Replay = (method, run, b) => { if (method == "GET") return "{\"status\":\"wanted\"}"; body = b; return "{\"status\":\"kept\",\"sha256\":\"" + new string('0', 64) + "\"}"; };
        server.Say(StateOf("loading"));
        Until(() => game.done != null, s.Tick);
        game.done(null);
        server.Say(StateOf("entering"));
        Until(() => game.enters > 0, s.Tick);
        s.Ready();
        server.Say(StateOf("starting"));
        Until(() => game.beginsAt != 0, s.Tick);
        s.Began(Some());
        var r = (Recorder)typeof(Session).GetField("recorder", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance).GetValue(s);
        var began = Clock.Local;
        Action tick = () => { s.Tick(); var t = (float)((Clock.Local - began) / 1000); if (r.Drawn(t)) r.Add(At(t)); };
        const string id = "run_0000000000000000000001";
        Is(Until(() => server.Said("progress", "playing"), tick), "playing");
        Until(() => false, tick, 700);
        Is(server.BatchCount == 0, "no picture before it is asked for");
        server.Say(new { type = "live.send", runId = id, next = 0 });
        Is(Until(() => server.BatchCount >= 4, tick), "from the first");
        server.Cut();
        server.Forget();
        Is(Until(() => server.Said("hello"), tick), "again after the drop");
        Is((string)server.Heard.First(m => (string)m["type"] == "hello")["runId"] == id && (int)server.Heard.First(m => (string)m["type"] == "hello")["protocol"] == 2, "hello has the run and speaks 2");
        lock (server.Batches) server.Batches.Clear();
        Until(() => false, tick, 400);
        Is(server.BatchCount == 0, "nothing until it is asked for again");
        server.Say(new { type = "live.send", runId = id, next = 2 });
        Is(Until(() => server.BatchCount >= 3, tick), "goes on");
        Is(BitConverter.ToInt32(server.Batches[0], 4) == 2, "from where it was told");
        s.Finished(new Result { end = "clear", hash = new string('b', 40), score = 5, shownScore = 5, maxScore = 10 });
        Is(Until(() => server.Said("result"), s.Tick), "the result is out before the menu is back");
        var result = server.Heard.First(m => (string)m["type"] == "result");
        Is((string)result["hash"] == new string('b', 40), "with the hash of what was played");
        Is(Directory.GetFiles(Path.Combine(dir, "results"), "*.json").Length == 1, "and on the disk");
        Is(Until(() => { lock (server.Batches) return server.Batches.Last()[1] == 1; }, s.Tick), "the last batch is marked");
        s.Ended();
        Is(!server.Said("progress", "left"), "not left");
        Until(() => false, s.Tick, 300);
        Is(server.Asked.Count == 0, "the replay waits for the result's ack");
        server.Say(new { type = "ack", id = (string)result["id"], counted = true, reason = (string)null });
        // the run is over: until the server says so its map may still be wanted
        server.Say(StateOf("picking"));
        Is(Until(() => File.Exists(Path.Combine(dir, "replays", id + ".bsor")), s.Tick), "the replay is sent and kept");
        Is(server.Asked.Count == 2 && server.Asked[0] == "GET /mod/replays/" + id + " Authorization=Bearer of15_test", string.Join("\n", server.Asked));
        Is(body.SequenceEqual(File.ReadAllBytes(Path.Combine(dir, "replays", id + ".bsor"))), "it arrived whole");
        using (var sha = SHA256.Create()) Is(server.Asked[1].Contains("X-Sha256=" + string.Concat(sha.ComputeHash(body).Select(x => x.ToString("x2")))) && !server.Asked[1].Contains("Transfer-Encoding"), "with its hash, not in pieces");
        s.Stop();
    }

    static void Uploads()
    {
        var server = new Server();
        var dir = Dir();
        var answers = new Queue<string>(new[] { "<html>502</html>", "{\"status\":\"again\",\"reason\":\"x\"}", "{\"status\":\"wanted\"}", "nonsense", "{\"status\":\"wanted\"}", "{\"status\":\"kept\",\"sha256\":\"\"}" });
        server.Replay = (method, run, body) => run == "run_2" ? "{\"status\":\"not-kept\",\"reason\":\"no\"}" : answers.Dequeue();
        var waits = true;
        Func<Replays> make = () => new Replays(dir, new Uri("http://127.0.0.1:" + server.Port + "/mod"), () => "k", run => waits) { Waits = new[] { 0.03 } };
        var b = new Bsor(Some()) { Result = new Result { end = "clear" } };
        b.Add(At(1));
        var r = make();
        r.Start();
        r.Save("run_1", b);
        Thread.Sleep(200);
        Is(server.Asked.Count == 0, "not while the game is busy");
        r.Quiet(true);
        Thread.Sleep(200);
        Is(server.Asked.Count == 0, "not before the result is confirmed");
        r.Stop();
        // as after a restart of the game: what is on the disk is found again
        waits = false;
        r = make();
        r.Start();
        r.Quiet(true);
        var one = Path.Combine(dir, "replays", "run_1.bsor");
        Is(Until(() => File.Exists(one), () => { }), "sent in the end, whatever came in between");
        Is(answers.Count == 0, "with every answer used");
        r.Save("run_2", b);
        Is(Until(() => File.Exists(Path.Combine(dir, "replays", "run_2.bsor")), () => { }), "not wanted: kept here, not sent again");
        Thread.Sleep(200);
        Is(server.Asked.Count(a => a.Contains("run_2")) == 1, "asked once");
        Is(!Directory.GetFiles(Path.Combine(dir, "replays", "unsent")).Any(), "nothing is left to send");
        r.Stop();
    }
}
