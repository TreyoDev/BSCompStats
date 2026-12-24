using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace OneFifteen.Core
{
    /// <summary>
    /// What a map is decided on, as in PROTOCOL.md, "Who leads": scores added up, or match points, where every player's accuracy goes through a curve before a team's are
    /// averaged. The team with more score can then be the one behind.
    /// </summary>
    public sealed class Deciding
    {
        /// <summary>For an older server, which does not say.</summary>
        public static readonly Deciding Scores = new Deciding();
        public bool Points { get; private set; }
        /// <summary>A failed run counts in full.</summary>
        public bool DoubleFails { get; private set; }
        double padding, slope, none, scale;

        public static Deciding Of(Match match, string mapId)
        {
            var s = match?.scoring;
            if (s == null) return Scores;
            var d = new Deciding { DoubleFails = s.doubleFails };
            if (s.mode != "MATCH_POINTS" || !(s.padding > 0) || !(s.slope >= 0) || !(s.perfectPoints > 0)) return d;
            d.padding = s.padding; d.slope = s.slope;
            d.none = d.Curve(0);
            // without a perfect accuracy 100% is taken for it: who leads is the same
            var perfect = match.maps.FirstOrDefault(m => m.id == mapId)?.perfectAcc is double p && p > 0 && p <= 1 ? p : 1;
            d.scale = s.perfectPoints / (d.Curve(perfect) - d.none);
            d.Points = true;
            return d;
        }
        double Curve(double accuracy) => 1 / (1 + padding - accuracy) + slope * accuracy;
        /// <summary>Match points for an accuracy from 0 to 1.</summary>
        public double Worth(double accuracy) => scale * (Curve(Math.Max(0, Math.Min(1, accuracy))) - none);
    }

    /// <summary>Who is where, and which team leads: always of one moment of the song, the same for everybody.</summary>
    public static class Standing
    {
        static bool Halved(WatchPlayer p, Deciding by) => p.failed && !by.DoubleFails;
        /// <summary>What counts: No Fail halves the whole score once it was needed, unless the match counts it in full.</summary>
        public static int Score(WatchPlayer p, Deciding by) => Halved(p, by) ? p.score / 2 : p.score;

        /// <summary>1 is the best, and the same score is the same place. 0: nothing of theirs yet, nobody to be compared with, or nobody has hit anything.</summary>
        public static int Rank(IReadOnlyList<WatchPlayer> all, int i, Deciding by)
        {
            if (all[i].waiting) return 0;
            int rank = 1, others = 0, most = Score(all[i], by);
            for (var k = 0; k < all.Count; k++)
            {
                if (k == i || all[k].waiting) continue;
                others++;
                most = Math.Max(most, Score(all[k], by));
                if (Score(all[k], by) > Score(all[i], by)) rank++;
            }
            return others == 0 || most == 0 ? 0 : rank;
        }

        public static string Place(int rank) => rank <= 0 ? "" : rank == 1 ? "1st" : rank == 2 ? "2nd" : rank == 3 ? "3rd" : rank + "th";

        /// <summary>
        /// By how much the first team is ahead (less than 0: the second): score, or hundredths of a match point, and then never 0 unless they are level.
        /// Null while somebody of either is not known.
        /// </summary>
        public static int? Lead(IReadOnlyList<WatchPlayer> all, string first, string second, Deciding by)
        {
            double a = 0, b = 0;
            int ofA = 0, ofB = 0;
            for (var i = 0; i < all.Count; i++)
            {
                var p = all[i];
                if (p.teamId != first && p.teamId != second) continue;
                if (p.waiting) return null;
                var worth = by.Points ? by.Worth(Halved(p, by) ? p.accuracy / 2 : p.accuracy) : Score(p, by);
                if (p.teamId == first) { a += worth; ofA++; } else { b += worth; ofB++; }
            }
            if (ofA == 0 || ofB == 0) return null;
            if (!by.Points) return (int)(a - b);
            var ahead = (a / ofA - b / ofB) * 100;
            if (Math.Abs(ahead) < 1e-6) return 0;
            return Math.Sign(ahead) * (int)Math.Max(1, Math.Min(1e9, Math.Round(Math.Abs(ahead))));
        }

        public static string Points(int n) => n.ToString("#,0", CultureInfo.InvariantCulture);
        /// <summary>A lead in words, whoever has it: "12,345", or "0.60 pts".</summary>
        public static string Ahead(int lead, Deciding by)
        {
            var n = Math.Abs(lead);
            return by.Points ? Points(n / 100) + "." + (n % 100).ToString("00", CultureInfo.InvariantCulture) + " pts" : Points(n);
        }
    }

    /// <summary>
    /// The others of the player's own run beside them while they play. Their scores unless the player wants more or nothing. The song knows nothing of it: it is made before
    /// the first moment, everything that comes is read on other threads, and when it is lost the song is as without it.
    /// </summary>
    public sealed class Beside
    {
        /// <summary>Cuts are known once the swing is over, and blocks have to be known while they still come.</summary>
        public const double Behind = 2;

        /// <summary>What a player has asked for. Kept as these numbers. Scores: only how everybody stands, over the player's own lane, and nothing else is drawn.</summary>
        public enum Shown { Off = 0, Lanes = 1, Scores = 2 }
        /// <summary>What the button does: from the least to the most, and around.</summary>
        public static Shown Next(Shown s) => s == Shown.Off ? Shown.Scores : s == Shown.Scores ? Shown.Lanes : Shown.Off;
        public static string Word(Shown s) => s == Shown.Lanes ? "lanes" : s == Shown.Scores ? "scores" : "off";

        /// <summary>Lets go of the others when the headset does not keep up: for two seconds in a row less than 85 of 100 frames came. Not in the first seconds, where the game itself is uneven.</summary>
        public sealed class Guard
        {
            const double Begins = 6000, Window = 1000, Least = 0.85;
            readonly double rate;
            double all, now;
            int frames, slow;
            /// <param name="rate">Of the headset, in a second. 0: not known, and then nothing is ever let go of.</param>
            public Guard(double rate) { this.rate = rate; }
            /// <summary>Every frame, how long it took. True: enough.</summary>
            public bool Slow(double ms)
            {
                all += ms;
                if (rate <= 0 || all < Begins) return false;
                now += ms;
                frames++;
                if (now < Window) return false;
                slow = frames * 1000 / now < rate * Least ? slow + 1 : 0;
                now = 0;
                frames = 0;
                return slow >= 2;
            }
        }

        /// <summary>The player's own numbers so far, for the moment the others are at. Room for them is made before the song.</summary>
        public sealed class Past
        {
            // (told on the connection's thread, looked at on the game's)
            struct One { public double time; public int score, most, misses; public bool failed; }
            readonly One[] all = new One[4096];
            int n;
            public void Add(double time, int score, int most, int misses, bool failed)
            {
                lock (all) all[n++ % all.Length] = new One { time = time, score = score, most = most, misses = misses, failed = failed };
            }
            public void Clear() { lock (all) n = 0; }
            /// <summary>The newest moment told. NaN: none yet.</summary>
            public double Newest { get { lock (all) return n == 0 ? double.NaN : all[(n - 1) % all.Length].time; } }
            /// <summary>The last known at that moment. False: it is before all of them.</summary>
            public bool At(double time, WatchPlayer to)
            {
                lock (all) for (var i = n - 1; i >= 0 && i > n - all.Length; i--)
                {
                    ref var o = ref all[i % all.Length];
                    if (o.time > time) continue;
                    to.score = o.score; to.misses = o.misses; to.failed = o.failed;
                    to.accuracy = o.most > 0 ? (double)o.score / o.most : 0;
                    return true;
                }
                return false;
            }
        }

        /// <summary>
        /// Which moment to show when only the scores are: the newest that everybody's are known of. Every game tells its own at the same moments of the song, ten in a
        /// second, so nobody's are ever set against another moment of somebody else's. Who is further behind than Patience is not waited for, and comes back once they have
        /// caught up. It never goes back.
        /// </summary>
        public sealed class Together
        {
            public const int PerSecond = 10;
            public const double Patience = 1.5;
            /// <summary>The moment a song time belongs to.</summary>
            public static int Slot(double time) => (int)Math.Floor(time * PerSecond + 1e-6);
            /// <summary>The end of a moment: what was told last before this is of it.</summary>
            public static double End(int slot) => (slot + 1 - 1e-5) / PerSecond;

            /// <summary>-1: none yet.</summary>
            public int At { get; private set; } = -1;
            /// <summary>With the player's own newest and that of each other who still plays (NaN: nothing yet, or they do not play). True: it has gone on.</summary>
            public bool Step(double own, IReadOnlyList<double> others)
            {
                if (double.IsNaN(own)) return false;
                var to = Slot(own);
                for (var i = 0; i < others.Count; i++) if (others[i] >= own - Patience) to = Math.Min(to, Slot(others[i]));
                if (to <= At) return false;
                At = to;
                return true;
            }
            /// <summary>Whether theirs of this moment are known. Who does not play any more stands where they ended.</summary>
            public bool Has(double newest, bool playing) => !double.IsNaN(newest) && (!playing || Slot(newest) >= At);
        }

        /// <summary>For the log: how long after the player's own game knew a moment everybody's scores of it were shown.</summary>
        public sealed class Late
        {
            readonly double[] known = new double[64];
            readonly int[] of = Enumerable.Repeat(-1, 64).ToArray(), tens = new int[200];
            int n;
            public void Known(int slot, double ms) { if (slot < 0 || of[slot % 64] == slot) return; of[slot % 64] = slot; known[slot % 64] = ms; }
            public void Showed(int slot, double ms)
            {
                if (slot < 0 || of[slot % 64] != slot) return;
                tens[(int)Math.Max(0, Math.Min(tens.Length - 1, (ms - known[slot % 64]) / 10))]++;
                n++;
            }
            int Under(double part) { int sum = 0, i = 0; while (i < tens.Length - 1 && (sum += tens[i]) < n * part) i++; return (i + 1) * 10; }
            public string Tell() => n == 0 ? "never shown" : "shown " + n + " times, half within " + Under(0.5) + " ms, 95 of 100 within " + Under(0.95) + " ms";
        }

        /// <summary>
        /// Two seconds of nobody, with everything in them that a song can have. Shown once before the player is ready: whatever is slow the first time (the game's
        /// shaders, letters, code that runs for the first time) has then been slow before the song and not in it.
        /// </summary>
        public static Watched Rehearsal(RunPlayer as_)
        {
            var b = new Batch("rehearsal", new About { hash = new string('0', 40), height = 1.8f, jumpDistance = 18, modifiers = new List<string>() });
            for (var i = 0; i < 118; i++)
            {
                var hand = new Place { x = 0.3f, y = 1 + i % 20 * 0.02f, z = 0.3f, qw = 1 };
                b.Add(new Frame { time = i / 60f, fps = 90, head = new Place { y = 1.7f, qw = 1 }, left = hand, right = hand });
            }
            for (var i = 0; i < 24; i++)
                b.Add(new Note
                {
                    time = 0.5f + i * 0.05f, noteTime = 0.5f + i * 0.05f, end = (byte)(i % 8 == 5 ? Note.Miss : i % 8 == 6 ? Note.Bomb : i % 8 == 7 ? Note.Bad : Note.Good),
                    color = (sbyte)(i % 8 == 6 ? -1 : i % 2), gameplay = (byte)(i % 8 == 4 ? 3 : 0), line = (short)(i % 4), layer = (short)(i % 3), direction = (short)(i % 9), before = 1, after = 1,
                });
            for (var i = 0; i < 16; i++) b.Add(new Numbers { time = i / 8f, score = 1234567 * i, maxSoFar = 1534567 * i + 1, combo = i, misses = i / 4, energy = 1, multiplier = 8 });
            var w = new Watched(as_, null);
            var bytes = b.Whole(0, 90, 2, null);
            w.Line.Add(Piece.Read(bytes, 0, bytes.Length), 0);
            return w;
        }

        /// <summary>One lane: whose, and how many lanes from the player's own. Left is less than 0.</summary>
        public struct Spot { public RunPlayer who; public int at; }

        /// <summary>The player's own team on their left and the other on their right, so nobody is further away than needed. The player themselves is at 0.</summary>
        public static Spot[] Spots(IEnumerable<RunPlayer> run, string you)
        {
            var all = run.ToList();
            var me = all.FirstOrDefault(p => p.id == you);
            if (me == null) return new Spot[0];
            var spots = new List<Spot> { new Spot { who = me } };
            int left = 0, right = 0;
            foreach (var p in all.Where(p => p != me && p.teamId == me.teamId)) if (left > -(Lane.Most / 2 - 1)) spots.Insert(0, new Spot { who = p, at = --left });
            foreach (var p in all.Where(p => p.teamId != me.teamId)) if (right < Lane.Most / 2) spots.Add(new Spot { who = p, at = ++right });
            return spots.ToArray();
        }
    }
}
