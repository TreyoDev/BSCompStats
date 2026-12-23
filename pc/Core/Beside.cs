using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace OneFifteen.Core
{
    /// <summary>Who is where, and which team leads: always of one moment of the song, the same for everybody.</summary>
    public static class Standing
    {
        /// <summary>What counts: No Fail halves the whole score once it was needed.</summary>
        public static int Score(WatchPlayer p) => p.failed ? p.score / 2 : p.score;

        /// <summary>1 is the best, and the same score is the same place. 0: nothing of theirs yet, nobody to be compared with, or nobody has hit anything.</summary>
        public static int Rank(IReadOnlyList<WatchPlayer> all, int i)
        {
            if (all[i].waiting) return 0;
            int rank = 1, others = 0, most = Score(all[i]);
            for (var k = 0; k < all.Count; k++)
            {
                if (k == i || all[k].waiting) continue;
                others++;
                most = Math.Max(most, Score(all[k]));
                if (Score(all[k]) > Score(all[i])) rank++;
            }
            return others == 0 || most == 0 ? 0 : rank;
        }

        public static string Place(int rank) => rank <= 0 ? "" : rank == 1 ? "1st" : rank == 2 ? "2nd" : rank == 3 ? "3rd" : rank + "th";

        /// <summary>By how much the first team is ahead (less than 0: the second). Null while somebody of either is not known.</summary>
        public static int? Lead(IReadOnlyList<WatchPlayer> all, string first, string second)
        {
            int a = 0, b = 0, ofA = 0, ofB = 0;
            for (var i = 0; i < all.Count; i++)
            {
                var p = all[i];
                if (p.teamId != first && p.teamId != second) continue;
                if (p.waiting) return null;
                if (p.teamId == first) { a += Score(p); ofA++; } else { b += Score(p); ofB++; }
            }
            return ofA == 0 || ofB == 0 ? (int?)null : a - b;
        }

        public static string Points(int n) => n.ToString("#,0", CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// The others of the player's own run beside them while they play. Off until the player turns it on. The song knows nothing of it: it is made before
    /// the first moment, everything that comes is read on other threads, and when it is lost the song is as without it.
    /// </summary>
    public sealed class Beside
    {
        /// <summary>Cuts are known once the swing is over, and blocks have to be known while they still come.</summary>
        public const double Behind = 2;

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
            struct One { public double time; public int score, most, misses; public bool failed; }
            readonly One[] all = new One[4096];
            int n;
            public void Add(double time, int score, int most, int misses, bool failed)
            {
                all[n % all.Length] = new One { time = time, score = score, most = most, misses = misses, failed = failed };
                n++;
            }
            public void Clear() => n = 0;
            /// <summary>The last known at that moment. False: it is before all of them.</summary>
            public bool At(double time, WatchPlayer to)
            {
                for (var i = n - 1; i >= 0 && i > n - all.Length; i--)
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
