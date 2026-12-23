using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OneFifteen.Core;

/// <summary>Watching without the game: reading batches, the picture's clock, the connection against a small server, and the stage's sums, which are also drawn.</summary>
static class WatchTests
{
    static void Is(bool ok, string what) => Tests.Is(ok, what);

    public static void Everything()
    {
        foreach (var t in new Action[] { Examples, Damaged, LookedUp, ClockRuns, ClockInTrouble, LateAndLost, Room, Blocks, Connected, EndsAnyTime, Cost, Paper })
        {
            Console.WriteLine("  " + t.Method.Name);
            try { t(); } catch (Exception e) { Is(false, e.ToString()); }
        }
    }

    // ------------------------------------------------------------ pretend songs

    const string RunId = "run_0000000000000000000001";
    const string Begin = "{\"mod\":{\"version\":\"1\",\"platform\":\"pc\",\"gameVersion\":\"1.40.8\"},\"hash\":\"a1b2c3d4e5f60718293a4b5c6d7e8f9001122334\",\"difficulty\":\"ExpertPlus\",\"mode\":\"Standard\",\"modifiers\":[],\"startedAt\":0,\"leftHanded\":false,\"height\":1.8,\"jumpDistance\":18,\"environment\":\"\",\"colors\":COLORS}";

    static Place Hand(double t, int side)
    {
        // swings down and up again, the left and the right in turn
        var a = Math.Sin(t * Math.PI * 4 + side * Math.PI) * 1.1 - 0.2;
        return new Place { x = side == 0 ? -0.3f : 0.3f, y = 1.05f + (float)a * -0.15f, z = 0.35f, qx = (float)Math.Sin(a / 2), qw = (float)Math.Cos(a / 2) };
    }

    /// <summary>A fast song as a game would send it: 60 poses and ten notes a second, a batch each quarter of a second. `start`: the server's time at song time 0.</summary>
    static List<byte[]> Song(double seconds, double start, string run = RunId, string colors = "null", string end = "clear", int seed = 1, Func<double, double> paused = null)
    {
        var random = new Random(seed);
        var into = new Picture(run);
        var b = new Batch(run, Begin.Replace("COLORS", colors), -0.01, 0);
        var all = new List<byte[]>();
        var notes = Enumerable.Range(5, Math.Max(0, (int)(seconds * 10) - 9)).Select(i =>
        {
            var kind = random.Next(20);
            return new Note { noteTime = i / 10f, time = i / 10f + (kind == 0 ? 0.15f : (float)random.NextDouble() * 0.04f - 0.02f), end = (byte)(kind == 0 ? 2 : kind == 1 ? 1 : 0), color = (sbyte)(i % 2),
                line = (short)(i % 2 * 2 + random.Next(2)), layer = (short)random.Next(3), direction = (short)random.Next(9), speed = 10, before = 1, after = 1 };
        }).OrderBy(n => n.time).ToList();
        int combo = 0, misses = 0, score = 0, most = 0, told = 0, counted = 0, frame = 0;
        into.Send(0);
        for (var k = 1; k <= seconds * 4; k++)
        {
            var to = k / 4.0;
            for (; frame / 60.0 < to; frame++)
            {
                var t = frame / 60.0;
                b.Add(new Frame { time = (float)t, fps = 90, head = new Place { y = 1.7f, x = (float)Math.Sin(t) * 0.05f, qw = 1 }, left = Hand(t, 0), right = Hand(t, 1) });
            }
            // the numbers change at once, a cut is told when its swing is over
            for (; counted < notes.Count && notes[counted].time < to; counted++)
            {
                most += 920;
                if (notes[counted].end == 0) { combo++; score += 900; } else { combo = 0; misses++; }
                b.Add(new Numbers { time = notes[counted].time, score = score, maxSoFar = most, combo = combo, misses = misses, energy = 1, multiplier = 8 });
            }
            for (; told < notes.Count && (notes[told].time < to - 0.3 || k + 1 > seconds * 4); told++) b.Add(notes[told]);
            b.UpTo((float)to, false);
            b.Close(into, start + (paused?.Invoke(to) ?? to) * 1000, 90, k + 1 > seconds * 4 ? end : null);
            into.Have(all.Count);
            while (into.TryNext(out var s)) all.Add(s.ToArray());
        }
        return all;
    }

    static Piece Read(byte[] b) => Piece.Read(b, 0, b.Length);
    static byte[] For(string player, byte[] b) => new byte[] { 2, (byte)player.Length }.Concat(Encoding.ASCII.GetBytes(player)).Concat(b).ToArray();
    static Watched Player(string id = "p1", string state = "playing") => new Watched(new RunPlayer { id = id, name = id, state = state }, null);

    // ------------------------------------------------------------ reading

    static void Examples()
    {
        int good = 0, refused = 0;
        foreach (var file in Directory.GetFiles(Tests.examples, "play.*.bin").OrderBy(f => f, StringComparer.Ordinal))
        {
            var name = Path.GetFileName(file);
            var p = Read(File.ReadAllBytes(file));
            if (name.StartsWith("play.bad.")) { Is(p == null || !p.Whole, name + " has to be refused"); refused++; continue; }
            Is(p != null && p.Whole, name + " is read");
            var j = JObject.Parse(File.ReadAllText(file.Replace(".bin", ".json")));
            good++;
            Close(p.Seq, j["seq"], name); Close(p.Fps, j["fps"], name); Close(p.At, j["at"], name); Close(p.From, j["from"], name); Close(p.To, j["to"], name);
            Is(p.RunId == (string)j["runId"] && p.Last == (bool)j["last"] && p.End == (string)(j["end"] as JObject)?["end"], name + ": header");
            Is((p.Start == null) == (j["begin"].Type == JTokenType.Null), name + ": begin");
            if (p.Start != null)
            {
                Close(p.Start.jumpDistance, j["begin"]["jumpDistance"], name); Close(p.Start.height, j["begin"]["height"], name);
                Is(p.Start.hash == (string)j["begin"]["hash"] && p.Start.left == (string)j["begin"]["colors"]["left"] && p.Start.right == (string)j["begin"]["colors"]["right"], name + ": what it began with");
            }
            Is(p.Poses == j["poses"].Count() && p.Notes.Length == j["notes"].Count() && p.Numbers.Length == j["numbers"].Count(), name + ": how many");
            for (var i = 0; i < p.Poses; i++)
            {
                var f = default(Frame);
                p.Pose(i, ref f);
                Close(f.time, j["poses"][i]["time"], name);
                foreach (var (a, b) in new[] { (f.head, "head"), (f.left, "left"), (f.right, "right") })
                {
                    var have = new[] { a.x, a.y, a.z, a.qx, a.qy, a.qz, a.qw };
                    for (var k = 0; k < 7; k++) Close(have[k], k < 3 ? j["poses"][i][b]["position"][k] : j["poses"][i][b]["rotation"][k - 3], name + ": " + b, 0.0002);
                }
            }
            for (var i = 0; i < p.Notes.Length; i++)
            {
                var n = p.Notes[i];
                var o = j["notes"][i];
                var have = new List<double> { n.time, n.noteTime, n.color, n.line, n.layer, n.direction, n.scoring, n.gameplay };
                var want = new List<JToken> { o["time"], o["noteTime"], o["colorType"], o["lineIndex"], o["lineLayer"], o["cutDirection"], o["scoringType"], o["gameplayType"] };
                Is(new[] { "good", "bad", "miss", "bomb" }[n.end] == (string)o["end"] && n.Cut == (o["cut"].Type != JTokenType.Null), name + ": how a note ended");
                if (n.Cut)
                {
                    var c = o["cut"];
                    Is(n.speedOk == (bool)c["speedOk"] && n.directionOk == (bool)c["directionOk"] && n.saberOk == (bool)c["saberTypeOk"] && n.tooSoon == (bool)c["tooSoon"], name + ": a cut's bits");
                    have.AddRange(new double[] { n.saber, n.speed, n.dirX, n.dirY, n.dirZ, n.timeDeviation, n.directionDeviation, n.pointX, n.pointY, n.pointZ, n.normalX, n.normalY, n.normalZ, n.distance, n.angle, n.before, n.after });
                    want.AddRange(new[] { c["saberType"], c["saberSpeed"], c["saberDirection"][0], c["saberDirection"][1], c["saberDirection"][2], c["timeDeviation"], c["directionDeviation"], c["point"][0], c["point"][1], c["point"][2],
                        c["normal"][0], c["normal"][1], c["normal"][2], c["distanceToCenter"], c["angle"], c["before"], c["after"] });
                }
                for (var k = 0; k < have.Count; k++) Close(have[k], want[k], name + ": note " + i + ", number " + k);
            }
            for (var i = 0; i < p.Numbers.Length; i++)
            {
                var n = p.Numbers[i];
                var o = j["numbers"][i];
                Close(n.time, o["time"], name); Close((uint)n.score, o["score"], name); Close((uint)n.maxSoFar, o["maxSoFar"], name); Close(n.combo, o["combo"], name); Close(n.misses, o["misses"], name);
                Close(n.energy, o["energy"], name); Close(n.multiplier, o["multiplier"], name); Close(n.progress, o["progress"], name, 0.005); Is(n.failed == (bool)o["failed"], name + ": failed");
            }
        }
        var whole = File.ReadAllBytes(Path.Combine(Tests.examples, "plays.bin"));
        var list = JArray.Parse(File.ReadAllText(Path.Combine(Tests.examples, "plays.json")));
        var all = Piece.All(whole);
        Is(all != null && all.Count == list.Count && all.All(p => p.Whole) && all.Last().Last && all.Last().End != null, "a whole play is read");
        for (var i = 0; i < all.Count; i++) { Close(all[i].Seq, list[i]["seq"], "plays"); Close(all[i].From, list[i]["from"], "plays"); Close(all[i].To, list[i]["to"], "plays"); Is(all[i].RunId == (string)list[i]["runId"] && all[i].Poses == list[i]["poses"].Count() && all[i].Notes.Length == list[i]["notes"].Count(), "plays: batch " + i); }
        var line = new Timeline();
        foreach (var p in all) line.Add(p, 0);
        Is(line.Ended && line.Reach(out var from, out var to, out _, out _) && from <= 0 && Math.Abs(to - all.Last().To) < 0.001, "and shown from beginning to end");
        foreach (var n in new[] { 0, 1, 3, 4, 7, whole.Length / 2, whole.Length - 1 }) Is(Piece.All(whole.Take(n).ToArray()) == null, "cut off at " + n + ": refused");
        foreach (var n in new byte[] { 0x7F, 0x80, 0xFF }) { var b = (byte[])whole.Clone(); b[3] = n; Is(Piece.All(b) == null, "an impossible length: refused"); }
        Is(good >= 5 && refused >= 5, "there are examples: " + good + " and " + refused);
        // the same with a player's id in front, through what the connection does with it
        var w = new Watch(new Uri("ws://127.0.0.1:1/mod/watch"), () => null, "m1");
        var batch = File.ReadAllBytes(Path.Combine(Tests.examples, "viewer.batch.bin"));
        Is(batch[0] == 2 && Piece.Read(batch, 2 + batch[1], batch.Length - 2 - batch[1])?.Whole == true, "viewer.batch.bin");
        w.Take(batch, batch.Length);
    }

    static void Close(double have, JToken want, string what, double within = 0.0001) => Is(Math.Abs(have - (double)want) <= within * Math.Max(1, Math.Abs((double)want) / 1000), what + ": " + have + " and not " + want);

    /// <summary>Every byte of a batch wrong in turn, and cut off at every length: read or refused, never an exception, never a number that is none.</summary>
    static void Damaged()
    {
        var random = new Random(7);
        int read = 0, refused = 0;
        foreach (var b in Song(2, 0).Concat(new[] { File.ReadAllBytes(Path.Combine(Tests.examples, "play.first.bin")) }))
        {
            for (var i = 0; i < b.Length; i += b.Length > 1000 ? 5 : 1)
            {
                var x = (byte[])b.Clone();
                x[i] ^= (byte)random.Next(1, 256);
                foreach (var p in new[] { Read(x), Piece.Read(b, 0, i) })
                {
                    if (p == null || !p.Whole) { refused++; continue; }
                    read++;
                    var line = new Timeline();
                    line.Add(p, 0);
                    var f = default(Frame);
                    line.Pose(p.From + 0.1, ref f);
                    line.Numbers(p.From + 0.1, out _);
                    Is(!float.IsNaN(f.head.x + f.left.qw + f.right.z), "a number that is none");
                    Lane.All(line, p.From, p.Start?.jumpDistance ?? 0, 0, new Note[64], new Block[64]);
                }
            }
        }
        Is(refused > 1000 && read > 100, "some are refused and some do no harm: " + refused + ", " + read);
    }

    static void LookedUp()
    {
        var line = new Timeline();
        var f = default(Frame);
        Is(!line.Pose(1, ref f) && !line.Numbers(1, out _) && line.Notes(0, 9, new Note[9]) == 0, "nothing yet");
        var song = Song(30, 0);
        foreach (var b in song) line.Add(Read(b), 0);
        Is(line.Ended && line.Next == song.Count, "all of it is in");
        line.Add(Read(song[3]), 0);
        Is(line.Next == song.Count, "one that is there already does nothing");
        double worst = 0;
        for (var t = 0.1; t < 29.5; t += 0.0137)
        {
            Is(line.Pose(t, ref f), "a pose at " + t);
            worst = Math.Max(worst, Math.Abs(f.head.x - Math.Sin(t) * 0.05));
            var h = Hand(t, 1);
            worst = Math.Max(worst, Math.Abs(f.right.y - h.y));
        }
        Is(worst < 0.005, "between poses it is where it should be: off by " + worst);
        // the numbers of a moment are those of its last note, also in batches that say nothing
        var notes = song.SelectMany(b => Read(b).Notes).ToList();
        for (var t = 0.05; t < 29; t += 0.31)
        {
            var before = notes.Where(n => n.time <= t).ToList();
            var any = line.Numbers(t, out var now);
            Is(any == before.Count > 0 && (!any || now.maxSoFar == before.Count * 920 && now.misses == before.Count(n => n.end != 0)), "the numbers at " + t + ": " + now.maxSoFar / 920 + " notes, " + now.misses + " misses, and not " + before.Count + ", " + before.Count(n => n.end != 0));
            var some = new Note[128];
            var k = line.Notes(t - 1, t + 1, some);
            Is(k == notes.Count(n => n.noteTime >= t - 1 && n.noteTime <= t + 1), "the notes around " + t);
        }
        // one batch that cannot be read: a hole, and what comes after it is there
        var holed = new Timeline();
        for (var i = 0; i < 20; i++) { var p = Read(song[i]); if (i == 8) p.Whole = false; holed.Add(p, 0); }
        Is(holed.Next == 20 && holed.Pose(2.1, ref f) && holed.Pose(4, ref f), "a hole is passed over");
    }

    // ------------------------------------------------------------ the clock

    /// <summary>A made-up evening: batches come at the times said, frames are drawn 90 a second, and what the clock does is looked at.</summary>
    sealed class Evening
    {
        public readonly PictureClock Clock = new PictureClock();
        public readonly List<Watched> Players = new List<Watched>();
        readonly List<(double when, Watched who, Piece piece)> post = new List<(double, Watched, Piece)>();
        public double Now, Wrong;
        readonly Random random = new Random(9);
        public double Slowest = 9, Fastest, Backwards;
        public int Still, Jumps;

        public Watched Add(string id, IEnumerable<byte[]> song, Func<Piece, double> comes)
        {
            var w = Player(id);
            Players.Add(w);
            double last = 0;
            // in order, whatever the line does
            foreach (var b in song) { var p = Read(b); last = Math.Max(last, comes(p)); p.At += (random.NextDouble() - 0.5) * 2 * Wrong; post.Add((last, w, p)); }
            post.Sort((a, b) => a.when.CompareTo(b.when));
            return w;
        }

        public void Until(double seconds, Action each = null)
        {
            for (; Now < seconds * 1000; Now += 1000 / 90.0)
            {
                while (post.Count > 0 && post[0].when <= Now) { post[0].who.Line.Add(post[0].piece, Now); post.RemoveAt(0); }
                var was = Clock.Time;
                Clock.Frame(Now, Now, Players.ToArray());
                var step = (Clock.Time - was) * 90;
                if (!double.IsNaN(step))
                {
                    if (step == 0) Still++;
                    else if (step > 1.5 || step < 0) { Jumps++; Backwards = Math.Min(Backwards, step / 90); }
                    else { Slowest = Math.Min(Slowest, step); Fastest = Math.Max(Fastest, step); }
                }
                each?.Invoke();
            }
        }
        public void Forget() { Slowest = 9; Fastest = Backwards = 0; Still = Jumps = 0; }
        public override string ToString() => "time " + Clock.Time.ToString("0.000") + ", steps " + Slowest.ToString("0.000") + " to " + Fastest.ToString("0.000") + ", still " + Still + ", jumps " + Jumps;
    }

    static void ClockRuns()
    {
        // two players, one 0.3 s behind the other, clocks that are not quite right, and a line that delays every batch by 50 to 700 ms
        var random = new Random(3);
        var e = new Evening { Wrong = 40 };
        e.Add("p1", Song(60, 5000), p => p.At + 50 + random.NextDouble() * 650);
        e.Add("p2", Song(60, 5300, seed: 2), p => p.At + 50 + random.NextDouble() * 650);
        e.Until(5);
        Is(double.IsNaN(e.Clock.Time), "nothing before the song");
        e.Until(12);
        Is(e.Clock.Time < 0 && e.Clock.Time > -5, "before the first note for ten seconds: " + e);
        e.Until(16);
        e.Forget();
        double least = 99, most = 0;
        e.Until(64, () => { var off = e.Now / 1000 - 5 - e.Clock.Time; least = Math.Min(least, off); most = Math.Max(most, off); });
        Is(e.Jumps == 0 && e.Still == 0 && e.Slowest > 0.969 && e.Fastest < 1.031, "it runs evenly: " + e);
        Is(least > 9.8 && most < 10.2, "10 seconds behind the first: " + least + " to " + most);
        Console.WriteLine("    " + least.ToString("0.000") + " to " + most.ToString("0.000") + " s behind, " + e);
        e.Until(74.9);
        Is(!e.Clock.Over, "the end is still to be seen");
        e.Until(76);
        Is(e.Clock.Over && Math.Abs(e.Clock.Time - 60) < 0.01 && e.Jumps == 0, "and all of it was shown: " + e);
    }

    static void ClockInTrouble()
    {
        // the line stands still for 6 seconds, then everything comes at once: nobody notices
        var e = new Evening();
        e.Add("p1", Song(60, 0), p => p.At > 20000 && p.At < 26000 ? 26000 : p.At + 60);
        e.Until(12);
        e.Forget();
        e.Until(50);
        Is(e.Jumps == 0 && e.Still == 0 && e.Slowest > 0.969 && e.Fastest < 1.031, "6 seconds of nothing are not seen: " + e);

        // for 14 seconds: it stands at the end, goes on when there is something, and is 10 s behind again without a jump back
        e = new Evening();
        e.Add("p1", Song(80, 0), p => p.At > 20000 && p.At < 34000 ? 34000 : p.At + 60);
        e.Until(12);
        e.Forget();
        e.Until(33.9);
        Is(e.Still > 0 && Math.Abs(e.Clock.Time - 20) < 0.3 && e.Clock.Rate == 0, "stands at the last there is: " + e);
        e.Until(60);
        Is(e.Backwards == 0 && Math.Abs(e.Clock.Time - 50) < 0.2, "and then where it should be: " + e);

        // the game is paused for 20 s by something, batches still come
        e = new Evening();
        Func<double, double> stands = t => t <= 20 ? t : t + 20;
        e.Add("p1", Song(60, 0, paused: stands), p => p.At + 60);
        e.Until(12);
        e.Forget();
        e.Until(39);
        e.Until(65);
        Is(e.Backwards == 0 && Math.Abs(e.Clock.Time - 35) < 0.25, "a song that stood still: " + e);

        // one game crashes: the others go on, and at the end it is over
        e = new Evening();
        e.Add("p1", Song(40, 0), p => p.At + 60);
        var gone = e.Add("p2", Song(40, 0).Take(80), p => p.At + 60);
        e.Until(25);
        e.Forget();
        e.Until(29);
        gone.Who.state = "lost";
        e.Until(45);
        Is(e.Jumps == 0 && e.Still == 0 && e.Slowest > 0.969, "the others do not feel it: " + e);
        gone.Line.Reach(out _, out var to, out _, out _);
        Is(to < 20.1 && e.Clock.Time > 30, "theirs ends where it ended");
        e.Until(51);
        Is(e.Clock.Over, "over: " + e);

        // the only one crashes: what there is is shown, then it is over
        e = new Evening();
        gone = e.Add("p1", Song(40, 0).Take(80), p => p.At + 60);
        e.Until(24);
        gone.Who.state = "lost";
        e.Until(31);
        Is(e.Clock.Over && Math.Abs(e.Clock.Time - 20) < 0.01, "the last of it: " + e);

        // one came back a minute late and plays from the beginning: the first counts, and after it the other, from where they are
        e = new Evening();
        e.Add("p1", Song(40, 0), p => p.At + 60);
        e.Add("p2", Song(40, 30000), p => p.At + 60);
        e.Until(39);
        Is(Math.Abs(e.Clock.Time - 29) < 0.3, "the first counts: " + e);
        e.Until(60);
        Is(Math.Abs(e.Clock.Time - 20) < 0.3, "then the other: " + e);

        // a game whose clock is wrong by a minute, either way
        foreach (var wrong in new[] { -60000, 60000 })
        {
            e = new Evening();
            e.Add("p1", Song(80, wrong), p => p.At - wrong + 60);
            e.Until(50);
            e.Forget();
            e.Until(75);
            Is(e.Jumps == 0 && e.Still == 0 && Math.Abs(e.Clock.Time - 65) < 0.5, "a clock that is off by " + wrong + ": " + e);
        }
    }

    static void LateAndLost()
    {
        // in after 100 s: the whole song so far comes within 2 s
        var e = new Evening();
        var n = 0;
        e.Add("p1", Song(150, -100000), p => Math.Max(p.At + 60, 100 + n++ * 5));
        e.Until(1);
        Is(double.IsNaN(e.Clock.Time), "not before it has caught up: " + e);
        e.Until(3);
        Is(e.Jumps == 0 && Math.Abs(e.Clock.Time - 93) < 0.2, "then at once where the others are: " + e);
        e.Forget();
        e.Until(40);
        Is(e.Jumps == 0 && e.Still == 0 && Math.Abs(e.Clock.Time - 130) < 0.2, "and evenly from there: " + e);
    }

    static void Room()
    {
        var w = new Watch(new Uri("ws://127.0.0.1:1/mod/watch"), () => null, "m1") { Room = 300000 };
        typeof(Watch).GetMethod("Hear", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance).Invoke(w, new object[] { WatchingOf("p1", "p2") });
        var song = Song(100, 0);
        long most = 0;
        foreach (var b in song) foreach (var p in new[] { "p1", "p2" }) { var x = For(p, b); w.Take(x, x.Length); most = Math.Max(most, w.Held); }
        Is(most <= 300000 && most > 290000, "no more than allowed: " + most);
        var f = default(Frame);
        foreach (var p in w.Now.Players)
        {
            Is(p.Line.Next == song.Count && p.Line.Pose(95, ref f) && Math.Abs(f.time - 95) < 0.02, "the newest is there");
            Is(p.Line.Numbers(90, out var n) && n.maxSoFar > 800000, "with its numbers");
        }
        long all = song.Sum(b => (long)Read(b).Size);
        Console.WriteLine("    a fast song takes " + (all / 100 / 1024.0).ToString("0.0") + " KB for each second and player: 40 MB are " + (40 * 1024 * 1024 / (all / 100) / 60 / 4) + " minutes of four players");
    }

    static string WatchingOf(params string[] players) => JsonConvert.SerializeObject(new { type = "watching", matchId = "m1", run = new { id = RunId, mapId = "pm2", hash = new string('a', 40), difficulty = "ExpertPlus", mode = "Standard", attempt = 1, phase = "playing", startAt = 0,
        players = players.Select((p, i) => new { id = p, name = "Player " + p, teamId = i % 2 == 0 ? "A" : "B", state = "playing", online = true }) } });

    // ------------------------------------------------------------ the stage

    static void Blocks()
    {
        var b = default(Block);
        var n = new Note { noteTime = 10, time = 10.01f, color = 1, line = 3, layer = 0, direction = 1, end = Note.Good };
        Is(!Lane.At(n, 9.3, 18, 16, 0, ref b), "not there before its jump");
        Is(Lane.At(n, 10, 18, 16, 0, ref b) && Math.Abs(b.x - 0.9f) < 1e-4 && Math.Abs(b.y - 0.85f) < 1e-4 && Math.Abs(b.z - 0.65f) < 1e-4 && b.turn == 0 && b.what == Block.What.Arrow && b.size == 1, "at its own time it is at its place");
        Is(Lane.At(n, 9.75, 18, 16, 0, ref b) && Math.Abs(b.z - 4.65f) < 1e-3, "16 metres a second: " + b.z);
        Is(Lane.At(n, 10.05, 18, 16, 0, ref b) && b.what == Block.What.Flash && b.size < 0.8f, "a flash where it was cut");
        Is(!Lane.At(n, 10.2, 18, 16, 0, ref b), "then nothing");
        n.end = Note.Bad;
        Is(Lane.At(n, 10.05, 18, 16, 0, ref b) && b.what == Block.What.BadFlash, "a bad cut");
        n.end = Note.Miss; n.time = 10.15f;
        Is(Lane.At(n, 10.1, 18, 16, 0, ref b) && !b.faded && b.z < 0, "a missed one goes past");
        Is(Lane.At(n, 10.3, 18, 16, 0, ref b) && b.faded && b.size < 0.6f, "and fades");
        n.color = -1; n.end = Note.Bomb; n.time = 10;
        Is(Lane.At(n, 9.9, 18, 16, 0, ref b) && b.what == Block.What.Bomb, "a bomb");
        // "down" turned by the angle is where the arrow points
        foreach (var (d, x, y) in new[] { (0, 0, 1), (1, 0, -1), (2, -1, 0), (3, 1, 0), (4, -1, 1), (5, 1, 1), (6, -1, -1), (7, 1, -1) })
        {
            Is(Lane.Turn((short)d, out var a), "a direction");
            double r = a * Math.PI / 180, px = Math.Sin(r), py = -Math.Cos(r);
            Is(Math.Sign(Math.Round(px, 3)) == x && Math.Sign(Math.Round(py, 3)) == y, "direction " + d);
        }
        Is(!Lane.Turn(8, out _), "any direction");
        // no step that is not smooth, on the way in
        float z = 99, last = -999;
        n = new Note { noteTime = 10, time = 10, color = 0, line = 1, layer = 2, direction = 4 };
        for (var t = 9.4; t < 10; t += 1 / 90.0) if (Lane.At(n, t, 18, 16, 0, ref b)) { Is(b.z < z && (last == -999 || Math.Abs(b.turn - last) < 25), "smooth at " + t); z = b.z; last = b.turn; }
        for (var i = 1; i <= 4; i++) for (var k = 0; k < i; k++) { var s = Lane.At(k, i); Is(Math.Abs(Math.Sqrt(s.x * s.x + s.z * s.z) - 2.85) < 0.01 && Math.Abs(s.x) < 1.1, "a place for " + k + " of " + i); }
    }

    // ------------------------------------------------------------ the connection

    static bool Until(Func<bool> check, Action tick = null, double ms = 5000)
    {
        for (var end = Clock.Local + ms; Clock.Local < end; Thread.Sleep(5)) { tick?.Invoke(); if (check()) return true; }
        return false;
    }

    /// <summary>The whole way over a real connection, at the song's own speed; 1.5 seconds behind instead of 10.</summary>
    static void Connected()
    {
        var server = new Server();
        var w = new Watch(Watch.AddressOf(new Uri("ws://127.0.0.1:" + server.Port + "/mod/ws")), () => "of15_test", "m1") { Behind = 1.5, Waits = new[] { 100 } };
        w.Start();
        Is(Until(() => server.Said("watch")), "says what it wants to see");
        Is(server.Opened == "/mod/watch Bearer of15_test", "with the key in the header: " + server.Opened);
        var m = server.Last("watch");
        Is((string)m["matchId"] == "m1" && !m["have"].Any() && m["picture"] == null, "watch: " + m);
        Is(Until(() => server.Count("ping") > 4), "pings");
        server.Say(new { type = "watching", matchId = "m1", run = (object)null });
        server.Say(WatchingOf("p1", "p2", "p3"));
        server.Say(new { type = "numbers", at = 0, runId = RunId, players = new[] { new { playerId = "p3", songTime = 1, score = 5, maxSoFar = 10, combo = 3, misses = 1, health = 1, failed = false, paused = false } } });
        Is(Until(() => w.Now.Players.Length == 3 && w.Now.Players[2].Live != null), "who plays, and the numbers");
        Is(double.IsNaN(w.Frame()), "no picture yet");
        // 60 seconds are there already, then live
        var started = Server.Now - 60000;
        var songs = new[] { ("p1", Song(70, started)), ("p2", Song(70, started, seed: 5)) };
        var sent = new int[2];
        Action send = () => { for (var k = 0; k < 2; k++) while (sent[k] < songs[k].Item2.Count && Read(songs[k].Item2[sent[k]]).At <= Server.Now) server.Say(For(songs[k].Item1, songs[k].Item2[sent[k]++])); };
        var began = Clock.Local;
        send();
        Is(Until(() => !double.IsNaN(w.Frame()), send), "it begins");
        Console.WriteLine("    60 s of two players were here and shown after " + (Clock.Local - began).ToString("0") + " ms");
        double Song0() => (Server.Now - started) / 1000.0;
        Is(Math.Abs(Song0() - 1.5 - w.Frame()) < 0.3, "where it should be: " + w.Frame());
        // a line that is cut goes on where it was, and the picture does not notice
        server.Forget();
        server.Cut();
        double before = w.Frame(), worst = 0, at = Clock.Local;
        Action look = () => { var t = w.Frame(); var now = Clock.Local; worst = Math.Max(worst, Math.Abs(t - before - (now - at) / 1000)); before = t; at = now; };
        Is(Until(() => server.Said("watch"), look), "again");
        var have = (JArray)server.Last("watch")["have"];
        Is(have.Count == 3 && (int)have[0]["next"] == sent[0] && (int)have[1]["next"] == sent[1] && (int)have[2]["next"] == 0 && (string)have[0]["runId"] == RunId, "with what it has: " + have.ToString(Formatting.None));
        server.Say(WatchingOf("p1", "p2", "p3"));
        // broken ones in between do nothing
        foreach (var bad in Directory.GetFiles(Tests.examples, "play.bad.*.bin")) { server.Say(File.ReadAllBytes(bad)); server.Say(For("p1", File.ReadAllBytes(bad))); }
        server.Say(For("somebody", songs[0].Item2[0]));
        server.Say("{\"type\":");
        Is(!Until(() => false, () => { send(); look(); }, 3000), "");
        Is(worst < 0.02, "no frame was off by more than " + worst);
        Is(w.Now.Players[0].Line.Next >= sent[0] - 1 && Math.Abs(Song0() - 1.5 - w.Frame()) < 0.3, "all is well after it");
        // another run takes its place
        server.Say(WatchingOf("p1").Replace(RunId, "run_2"));
        Is(Until(() => w.Now.Run?.id == "run_2") && w.Now.Players.Length == 1 && double.IsNaN(w.Frame()) && w.Held == 0, "a new run begins with nothing");
        // what is said of it, as on Quest
        Is(w.Status(w.Frame()) == "Waiting", "nothing of it yet");
        server.Say(WatchingOf("p1").Replace(RunId, "run_2").Replace("\"phase\":\"playing\"", "\"phase\":\"done\""));
        Is(Until(() => w.Status(w.Frame()) == "Over"), "over without a picture, as with an old mod");
        server.Say(WatchingOf("p1").Replace(RunId, "run_3"));
        Is(Until(() => w.Status(w.Frame()) == "Waiting"), "the next");
        server.Forget();
        server.Cut();
        Is(Until(() => w.Status(w.Frame()) == "Reconnecting") && Until(() => server.Said("watch") && w.Status(w.Frame()) == "Waiting"), "gone and back");
        server.Forget();
        server.Close(4003);
        Is(Until(() => w.Status(w.Frame()) == "Over") && !Until(() => server.Said("watch"), null, 400), "the key was taken back: over, and not \"Reconnecting\" for ever");
        w.Stop();
        w.Stop();
        Is(w.Now.Players.Length == 0 && w.Held == 0 && double.IsNaN(w.Frame()) && !w.Open, "stopped: nothing is left");
        server.Forget();
        Thread.Sleep(600);
        Is(!server.Said("ping") && !server.Said("watch"), "and nothing is said any more");
    }

    static void EndsAnyTime()
    {
        new Watch(new Uri("ws://127.0.0.1:1/mod/watch"), () => "k", "m1").Stop();
        var random = new Random(5);
        var server = new Server();
        var song = Song(30, Server.Now - 30000);
        var slow = 0.0;
        for (var i = 0; i < 25; i++)
        {
            var w = new Watch(new Uri("ws://127.0.0.1:" + server.Port + "/mod/watch"), () => "k", "m1") { Waits = new[] { 10 } };
            w.Start();
            var stop = Clock.Local + random.Next(60);
            while (Clock.Local < stop) { w.Frame(); if (i % 2 == 0) { server.Say(WatchingOf("p1")); foreach (var b in song.Take(20)) server.Say(For("p1", b)); } }
            var t = Clock.Local;
            w.Stop();
            slow = Math.Max(slow, Clock.Local - t);
            Is(w.Now.Run == null && w.Held == 0, "stopped");
        }
        Is(slow < 5, "at once: " + slow + " ms");
        // an address without encryption never gets the key
        server.Opened = null;
        var warn = Log.Warn;
        string said = null;
        Log.Warn = s => said = s;
        new Watch(new Uri("ws://192.0.2.1/mod/watch"), () => { Is(false, "asked for the key"); return "k"; }, "m1").Start();
        Thread.Sleep(100);
        Log.Warn = warn;
        Is(said != null, "and it is said");
        Is(Watch.SoundFile("{\"_songFilename\":\"song.egg\"}") == "song.egg" && Watch.SoundFile("{\"version\":\"4.0.0\",\"audio\":{\"songFilename\":\"a b.ogg\"}}") == "a b.ogg" && Watch.SoundFile("{\"_songFilename\":\"../x\"}") == null && Watch.SoundFile("{\"_songFilename\":\"..\\\\x\"}") == null && Watch.SoundFile("{}") == null, "the sound's name");
    }

    // ------------------------------------------------------------ what it costs, and what it looks like

    static void Cost()
    {
        var songs = Enumerable.Range(0, 4).Select(i => Song(300, 0, seed: i + 1)).ToArray();
        var w = Stopwatch.StartNew();
        var lines = songs.Select(s => { var l = new Timeline(); foreach (var b in s) l.Add(Read(b), 0); return l; }).ToArray();
        Console.WriteLine("    reading 300 s of four players: " + w.Elapsed.TotalMilliseconds.ToString("0") + " ms, " + (songs.Sum(s => s.Sum(b => b.Length)) / 1024) + " KB as sent, " + (lines.Sum(l => l.Bytes) / 1024) + " KB held");
        var notes = new Note[128];
        var blocks = new Block[64];
        var f = default(Frame);
        int seen = 0, frames = 0;
        // what the stage asks for in one frame: blocks, the pose, seven more for each trail, the numbers
        Action<double> frame = t =>
        {
            foreach (var l in lines)
            {
                seen += Lane.All(l, t, 18, 16, notes, blocks);
                for (var k = 0; k < 8; k++) l.Pose(t - k * 0.016, ref f);
                l.Numbers(t, out _);
            }
            frames++;
        };
        for (var t = 0.0; t < 20; t += 1 / 90.0) frame(t);
        frames = seen = 0;
        var heap = GC.GetTotalMemory(true);
        var collections = GC.CollectionCount(0);
        w.Restart();
        for (var t = 20.0; t < 280; t += 1 / 90.0) frame(t);
        var ms = w.Elapsed.TotalMilliseconds / frames;
        var more = GC.GetTotalMemory(false) - heap;
        Console.WriteLine("    the sums of one frame of four players: " + ms.ToString("0.000") + " ms, " + (seen / (double)frames).ToString("0.0") + " blocks, " + more + " bytes of garbage in " + frames + " frames");
        Is(ms < 0.5, "quick enough: " + ms);
        Is(more < 100000 && GC.CollectionCount(0) == collections, "no garbage: " + more);
    }

    /// <summary>The stage at one moment as a flat picture, from a viewer's eyes and from the side. For looking at; pc/test.sh leaves it in build/test/stage.svg.</summary>
    static void Paper() => StagePaper.Draw(Enumerable.Range(0, 4).Select(i => { var l = new Timeline(); foreach (var b in Song(30, 0, seed: i + 11, colors: i == 2 ? "{\"left\":\"#e8e8e8\",\"right\":\"#1f9d55\"}" : "null")) l.Add(Read(b), 0); return l; }).ToArray(), 20.03, Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "stage.svg"));
}
