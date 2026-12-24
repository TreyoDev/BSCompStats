using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace OneFifteen.Core
{
    /// <summary>What a watched song was begun with, as far as the stage needs it.</summary>
    public sealed class Start
    {
        public string hash;
        public float height, jumpDistance;
        /// <summary>The player's own saber colours, or null: the map's.</summary>
        public string left, right;
    }

    /// <summary>
    /// One batch of somebody's picture, read. The writer is Batch in Picture.cs, the tables are in protocol/PROTOCOL.md, "The bytes". It is never
    /// changed once it is in a timeline. Poses stay as they came, for they are nearly all of it and only two of them are looked at each frame.
    /// </summary>
    public sealed class Piece
    {
        const int Head = 28, PoseSize = 44, NoteSize = 84, NumbersSize = 24;
        const double TimeUnit = 10000;
        const float Metre = 1f / 4000, Turn = 1f / 32767;
        static readonly Note[] NoNotes = new Note[0];
        static readonly Numbers[] NoNumbers = new Numbers[0];

        public string RunId;
        public int Seq, Fps;
        public bool Last;
        /// <summary>Server time when it was closed, in milliseconds.</summary>
        public double At;
        /// <summary>Song time in seconds.</summary>
        public double From, To;
        public Start Start;
        public string End;
        public Note[] Notes = NoNotes;
        public Numbers[] Numbers = NoNumbers;
        short[] poses;
        public int Poses => poses == null ? 0 : poses.Length / (PoseSize / 2);
        /// <summary>About what it takes in memory.</summary>
        public int Size;

        // how things stood when it began, so that a moment is found without going back through pieces that say nothing about it
        internal Frame posedBefore;
        internal Numbers before;
        internal bool anyPose, anyNumbers;

        /// <summary>False: nothing but the header can be used.</summary>
        public bool Whole;

        /// <summary>Null when there is not even a header.</summary>
        /// <summary>A whole play as /mod/plays has it: the length of a batch, the batch, and so on. Null when it is not that.</summary>
        public static List<Piece> All(byte[] b)
        {
            var all = new List<Piece>();
            for (var at = 0; at < b.Length;)
            {
                if (b.Length - at < 4) return null;
                var n = b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24;
                at += 4;
                if (n <= 0 || n > b.Length - at) return null;
                var p = Read(b, at, n);
                if (p == null || p.Seq != all.Count) return null;
                all.Add(p);
                at += n;
            }
            return all.Count > 0 && all[0].Start != null ? all : null;
        }
        public static Piece Read(byte[] b, int at, int length)
        {
            var p = Header(b, at, length);
            if (p == null) return null;
            try { p.Whole = p.Body(b, at + Head + b[at + 2], at + length); }
            // JSON that is none
            catch (Exception) { }
            return p;
        }

        static Piece Header(byte[] b, int at, int length)
        {
            if (length < Head || length > Batch.Most || b[at] != 1) return null;
            var n = b[at + 2];
            if (n < 1 || n > 64 || Head + n > length) return null;
            for (var i = 0; i < n; i++) if (b[at + Head + i] < 0x21 || b[at + Head + i] > 0x7e) return null;
            int from = I32(b, at + 16), to = I32(b, at + 20), seq = I32(b, at + 4);
            var when = BitConverter.ToDouble(b, at + 8);
            if (to < from || seq < 0 || !Real(when)) return null;
            return new Piece
            {
                RunId = Encoding.ASCII.GetString(b, at + Head, n), Seq = seq, Last = (b[at + 1] & 1) != 0, At = when,
                From = from / TimeUnit, To = to / TimeUnit, Fps = U16(b, at + 24), Size = 400,
            };
        }

        bool Body(byte[] b, int at, int end)
        {
            var kinds = 0;
            while (at < end)
            {
                if (at + 3 > end) return false;
                int kind = b[at], length = U16(b, at + 1), o = at + 3;
                at = o + length;
                if (at > end) return false;
                if (kind < 1 || kind > 8) continue;
                if ((kinds & 1 << kind) != 0) return false;
                kinds |= 1 << kind;
                switch (kind)
                {
                    case 1: Start = Begun(JObject.Parse(Encoding.UTF8.GetString(b, o, length))); if (Start == null) return false; break;
                    case 2:
                        if (length % PoseSize != 0) return false;
                        // (the bytes lie as this computer has its numbers: every one the game runs on is little-endian)
                        Buffer.BlockCopy(b, o, poses = new short[length / 2], 0, length);
                        Size += length;
                        break;
                    case 3:
                        if (length % NoteSize != 0) return false;
                        Notes = new Note[length / NoteSize];
                        for (var i = 0; i < Notes.Length; i++) if (!Note(b, o + i * NoteSize, ref Notes[i])) return false;
                        Size += Notes.Length * 104;
                        break;
                    case 4:
                        if (length % NumbersSize != 0) return false;
                        Numbers = new Numbers[length / NumbersSize];
                        for (var i = 0; i < Numbers.Length; i++)
                        {
                            var x = o + i * NumbersSize;
                            Numbers[i] = new Numbers
                            {
                                time = Time(b, x), score = I32(b, x + 4), maxSoFar = I32(b, x + 8), combo = U16(b, x + 12), misses = U16(b, x + 14), energy = U16(b, x + 16) / 65535f,
                                multiplier = b[x + 18], progress = b[x + 19] / 255f, failed = (b[x + 20] & 1) != 0,
                            };
                        }
                        Size += Numbers.Length * 40;
                        break;
                    // walls, heights and pauses are not drawn: only looked at for being what they should
                    case 5: if (length % 24 != 0 || !Floats(b, o, length, 24, 4, 8, 20)) return false; break;
                    case 6: if (length % 8 != 0 || !Floats(b, o, length, 8, 4)) return false; break;
                    case 7:
                        if (length % 16 != 0) return false;
                        for (var i = 0; i < length; i += 16) if (!Real(BitConverter.ToDouble(b, o + i))) return false;
                        break;
                    case 8:
                        End = (string)JObject.Parse(Encoding.UTF8.GetString(b, o, length))["end"];
                        if (End != "clear" && End != "fail" && End != "quit" && End != "stopped" && End != "full") return false;
                        break;
                }
            }
            return (Seq == 0) == (Start != null) && Last == (End != null);
        }

        static readonly Regex Hash = new Regex("^[0-9a-f]{40}$"), Colour = new Regex("^#[0-9a-f]{6}$");
        static Start Begun(JObject j)
        {
            var colors = j["colors"] as JObject;
            var s = new Start { hash = (string)j["hash"], height = (float)j["height"], jumpDistance = (float)j["jumpDistance"], left = (string)colors?["left"], right = (string)colors?["right"] };
            return s.hash != null && Hash.IsMatch(s.hash) && Real(s.height) && Real(s.jumpDistance) && (colors == null || s.left != null && Colour.IsMatch(s.left) && s.right != null && Colour.IsMatch(s.right)) ? s : null;
        }

        static bool Note(byte[] b, int o, ref Note n)
        {
            n.time = Time(b, o); n.noteTime = F32(b, o + 4);
            n.end = b[o + 8]; n.color = (sbyte)b[o + 9];
            n.line = I16(b, o + 10); n.layer = I16(b, o + 12); n.direction = I16(b, o + 14);
            n.scoring = (sbyte)b[o + 16]; n.gameplay = b[o + 17];
            if (n.end > Core.Note.Bomb || !Real(n.noteTime)) return false;
            if (!n.Cut) return true;
            n.saber = b[o + 18];
            var ok = b[o + 19];
            n.speedOk = (ok & 1) != 0; n.directionOk = (ok & 2) != 0; n.saberOk = (ok & 4) != 0; n.tooSoon = (ok & 8) != 0;
            n.speed = F32(b, o + 20); n.dirX = F32(b, o + 24); n.dirY = F32(b, o + 28); n.dirZ = F32(b, o + 32);
            n.timeDeviation = F32(b, o + 36); n.directionDeviation = F32(b, o + 40);
            n.pointX = F32(b, o + 44); n.pointY = F32(b, o + 48); n.pointZ = F32(b, o + 52);
            n.normalX = F32(b, o + 56); n.normalY = F32(b, o + 60); n.normalZ = F32(b, o + 64);
            n.distance = F32(b, o + 68); n.angle = F32(b, o + 72); n.before = F32(b, o + 76); n.after = F32(b, o + 80);
            for (var i = 20; i < NoteSize; i += 4) if (!Real(F32(b, o + i))) return false;
            return true;
        }

        static bool Floats(byte[] b, int o, int length, int size, params int[] at)
        {
            for (var i = 0; i < length; i += size) foreach (var a in at) if (!Real(F32(b, o + i + a))) return false;
            return true;
        }

        static int U16(byte[] b, int o) => b[o] | b[o + 1] << 8;
        static short I16(byte[] b, int o) => (short)U16(b, o);
        static int I32(byte[] b, int o) => U16(b, o) | U16(b, o + 2) << 16;
        static float F32(byte[] b, int o) => BitConverter.ToSingle(b, o);
        static float Time(byte[] b, int o) => (float)(I32(b, o) / TimeUnit);
        static bool Real(double v) => !double.IsNaN(v) && !double.IsInfinity(v);

        public double PoseTime(int i) => From + (ushort)poses[i * (PoseSize / 2)] / TimeUnit;

        public void Pose(int i, ref Frame f)
        {
            f.time = (float)PoseTime(i);
            var o = i * (PoseSize / 2) + 1;
            Place(o, ref f.head);
            Place(o + 7, ref f.left);
            Place(o + 14, ref f.right);
        }

        void Place(int o, ref Place p)
        {
            p.x = poses[o] * Metre; p.y = poses[o + 1] * Metre; p.z = poses[o + 2] * Metre;
            p.qx = poses[o + 3] * Turn; p.qy = poses[o + 4] * Turn; p.qz = poses[o + 5] * Turn; p.qw = poses[o + 6] * Turn;
        }
    }

    /// <summary>One player's song as far as it has come. One thread puts pieces in, the game's thread looks things up; neither keeps the other for longer than a few steps.</summary>
    public sealed class Timeline
    {
        readonly object gate = new object();
        readonly List<Piece> pieces = new List<Piece>(1024);
        // let go of, still to be taken off the front of the list
        int first;
        long bytes;
        Frame lastPose;
        Numbers lastNumbers;
        bool anyPose, anyNumbers;

        public Start Start { get; private set; }
        /// <summary>The next batch that is missing.</summary>
        public int Next { get; private set; }
        /// <summary>The last batch is in.</summary>
        public bool Ended { get; private set; }
        public long Bytes { get { lock (gate) return bytes; } }

        /// <summary>How far it goes: false when there is nothing yet. `at` is the server's time when that was closed, `came` when it came here (Clock.Local).</summary>
        public bool Reach(out double from, out double to, out double at, out double came)
        {
            lock (gate) { from = this.from; to = this.to; at = this.at; came = this.came; return any; }
        }
        double from, to, at, came;
        bool any;

        /// <summary>A lower number than the next one is a repeat and does nothing.</summary>
        public void Add(Piece p, double now)
        {
            lock (gate)
            {
                if (p.Seq < Next) return;
                Next = p.Seq + 1;
                Ended |= p.Last;
                // what cannot be read leaves a hole, and is not asked for again: it would be the same
                if (!p.Whole) return;
                if (p.Start != null) Start = p.Start;
                p.posedBefore = lastPose; p.anyPose = anyPose;
                p.before = lastNumbers; p.anyNumbers = anyNumbers;
                if (p.Poses > 0) { p.Pose(p.Poses - 1, ref lastPose); anyPose = true; }
                if (p.Numbers.Length > 0) { lastNumbers = p.Numbers[p.Numbers.Length - 1]; anyNumbers = true; }
                if (!any) from = p.From;
                any = true;
                to = Math.Max(to, p.To);
                if (pieces.Count == 0) to = p.To;
                at = p.At;
                came = now;
                bytes += p.Size;
                pieces.Add(p);
            }
        }

        /// <summary>Where the oldest piece ends; infinity when there is none that may go. The newest always stays.</summary>
        public double Oldest { get { lock (gate) return pieces.Count - first > 1 ? pieces[first].To : double.PositiveInfinity; } }

        /// <summary>Lets go of the oldest piece.</summary>
        public void Drop()
        {
            lock (gate)
            {
                if (pieces.Count - first < 2) return;
                bytes -= pieces[first].Size;
                pieces[first++] = null;
                // not one by one: that would move the whole list each time
                if (first >= 512) { pieces.RemoveRange(0, first); first = 0; }
            }
        }

        /// <summary>The piece this moment is in: the last one that begins before it, or the first there is.</summary>
        int Find(double t)
        {
            int low = first, high = pieces.Count - 1;
            while (low < high)
            {
                var m = (low + high + 1) / 2;
                if (pieces[m].From <= t) low = m; else high = m - 1;
            }
            return low;
        }

        // Longer than this between two poses and nothing is made up between them: the game stood still, or there is a hole
        const double Gap = 0.25;

        /// <summary>Head and hands at a moment, between the two poses around it. False when there is none.</summary>
        public bool Pose(double t, ref Frame f)
        {
            lock (gate)
            {
                if (pieces.Count == first) return false;
                var k = Find(t);
                var p = pieces[k];
                // the last pose at or before t
                int low = -1, high = p.Poses - 1;
                while (low < high) { var m = (low + high + 1) / 2; if (p.PoseTime(m) <= t) low = m; else high = m - 1; }
                var a = p.posedBefore;
                var any = p.anyPose;
                if (low >= 0) { p.Pose(low, ref a); any = true; }
                // the one after it, a piece or two on if need be
                var b = default(Frame);
                var next = false;
                if (low + 1 < p.Poses) { p.Pose(low + 1, ref b); next = true; }
                else for (var i = k + 1; i < pieces.Count && i < k + 3 && !next; i++) if (pieces[i].Poses > 0) { pieces[i].Pose(0, ref b); next = true; }
                if (!any && !next) return false;
                if (!any) f = b;
                else if (!next || b.time - a.time > Gap || b.time <= a.time) f = a;
                else
                {
                    var part = (float)Math.Min(1, Math.Max(0, (t - a.time) / (b.time - a.time)));
                    f.time = (float)t;
                    Between(a.head, b.head, part, ref f.head);
                    Between(a.left, b.left, part, ref f.left);
                    Between(a.right, b.right, part, ref f.right);
                }
                return true;
            }
        }

        static void Between(in Place a, in Place b, float t, ref Place o)
        {
            o.x = a.x + (b.x - a.x) * t; o.y = a.y + (b.y - a.y) * t; o.z = a.z + (b.z - a.z) * t;
            // the two are 1/60 s apart: straight between them is as good as round. The shorter way, as a turn has two names
            var s = a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw < 0 ? -t : t;
            float x = a.qx * (1 - t) + b.qx * s, y = a.qy * (1 - t) + b.qy * s, z = a.qz * (1 - t) + b.qz * s, w = a.qw * (1 - t) + b.qw * s;
            var l = (float)Math.Sqrt(x * x + y * y + z * z + w * w);
            if (l < 1e-4f) { o.qx = a.qx; o.qy = a.qy; o.qz = a.qz; o.qw = a.qw; return; }
            o.qx = x / l; o.qy = y / l; o.qz = z / l; o.qw = w / l;
        }

        /// <summary>The numbers as they stood at a moment. False before the first.</summary>
        public bool Numbers(double t, out Numbers n)
        {
            lock (gate)
            {
                n = default;
                if (pieces.Count == first) return false;
                var p = pieces[Find(t)];
                for (var i = p.Numbers.Length - 1; i >= 0; i--) if (p.Numbers[i].time <= t) { n = p.Numbers[i]; return true; }
                n = p.before;
                return p.anyNumbers;
            }
        }

        // A cut is told when its swing is over, up to a second after it, and is made or missed around the note's own time
        const double Early = 1, Late = 2;

        /// <summary>The notes whose own time lies between two moments, into `to`: how many. In no strict order.</summary>
        public int Notes(double after, double before, Note[] to)
        {
            var n = 0;
            lock (gate)
            {
                if (pieces.Count == first) return 0;
                for (var i = Find(after - Early); i < pieces.Count && pieces[i].From <= before + Late; i++)
                {
                    var list = pieces[i].Notes;
                    for (var k = 0; k < list.Length; k++)
                    {
                        if (list[k].noteTime < after || list[k].noteTime > before) continue;
                        if (n == to.Length) return n;
                        to[n++] = list[k];
                    }
                }
            }
            return n;
        }
    }

    /// <summary>
    /// The one song time that is shown, for all players: 10 seconds behind the newest that anybody who is playing has sent. It runs evenly, by at most
    /// 3% faster or slower, stands still when there is nothing left to show, and jumps only when it is far off.
    /// </summary>
    public sealed class PictureClock
    {
        public double Behind = 10;
        const double Jump = 3, Most = 0.03;
        // off by more than the first: put right, until it is off by less than the second
        const double Off = 0.15, Right = 0.02;

        double was = double.NaN, waitedFrom = double.NaN;
        bool started, putting, holding;

        /// <summary>Song time in seconds. NaN: nothing to show yet.</summary>
        public double Time { get; private set; } = double.NaN;
        /// <summary>How fast it runs just now; 0 while it stands still.</summary>
        public double Rate { get; private set; }
        /// <summary>Everybody's picture has ended and has been shown.</summary>
        public bool Over { get; private set; }

        /// <summary>Every frame. `now` is Clock.Local, `server` the server's time, both in milliseconds.</summary>
        public void Frame(double now, double server, Watched[] players)
        {
            var step = double.IsNaN(was) ? 0 : Math.Max(0, now - was) / 1000;
            was = now;
            double newest = double.NegativeInfinity, end = double.NegativeInfinity, first = double.PositiveInfinity;
            var fresh = false;
            var any = false;
            foreach (var p in players)
            {
                if (!p.Line.Reach(out var from, out var to, out var at, out var came)) continue;
                if (!any && double.IsNaN(waitedFrom)) waitedFrom = now;
                any = true;
                end = Math.Max(end, to);
                first = Math.Min(first, from);
                if (!p.Playing) continue;
                // The game wrote down when it closed the batch: from that the song's time now is known, however unevenly batches come
                // and however long the line was gone. Somebody's clock is wrong if that never gets near: then by when they came.
                var age = Math.Max(0, server - at) / 1000;
                if (!started && now - waitedFrom > 20000) byArrival = true;
                if (byArrival) age = Math.Max(0, now - came) / 1000;
                // near enough to now, or nothing more is coming
                if (age < 2 || now - came > 1500) fresh = true;
                newest = Math.Max(newest, to + age);
            }
            Rate = 0;
            if (!any) return;
            var going = newest > double.NegativeInfinity;
            if (!started)
            {
                // the song so far is still coming in, all at once
                if (going && !fresh) return;
                started = true;
                Time = going ? Math.Min(newest - Behind, end) : first;
                return;
            }

            if (going)
            {
                var off = newest - Behind - Time;
                // Stood at the end of what there was, and now it goes on: wait until there are 10 seconds again and nothing is shown twice.
                // Further back than that is somebody else's song, begun later.
                if (off < -Behind - 1 || off > Jump) { Time = Math.Min(newest - Behind, end); putting = holding = false; Over = false; return; }
                if (off < -Jump) holding = true;
                if (off >= 0) holding = false;
                if (holding) return;
                putting = Math.Abs(off) > (putting ? Right : Off);
                Rate = putting ? 1 + Math.Max(-Most, Math.Min(Most, off / 10)) : 1;
            }
            // nobody plays any more: the rest is shown as it is
            else Rate = 1;
            Time += step * Rate;
            Over = !going && Time >= end;
            if (Time >= end) { Time = end; Rate = 0; }
        }
        bool byArrival;
    }

    /// <summary>One block, bomb or flash on a lane: metres of the real game from the player's own origin, x right, y up, z ahead.</summary>
    public struct Block
    {
        public enum What : byte { Arrow, Dot, Link, Bomb, Flash, BadFlash }
        public What what;
        /// <summary>0 left, 1 right; a bomb has none.</summary>
        public byte side;
        /// <summary>Missed, and going away.</summary>
        public bool faded;
        /// <summary>Around z, anticlockwise from "cut downwards", in degrees.</summary>
        public float x, y, z, turn, size;
    }

    /// <summary>Where a lane stands in front of the viewer, in metres of their room, turned to them by `turn` degrees and its far end lifted by `tilt`.</summary>
    public struct Seat { public float x, y, z, turn, tilt; }

    /// <summary>The stage's sums, without the game: where blocks are at a moment, and where the lanes stand.</summary>
    public static class Lane
    {
        public const float Scale = 0.2f, Line = 0.6f;
        public const int Most = 4;
        /// <summary>The game's usual colours, for who uses the map's.</summary>
        public const string Left = "#c81414", Right = "#288ed2";
        /// <summary>When the map does not say.</summary>
        public const float Distance = 18, Speed = 16;
        /// <summary>The lane's floor, from behind the player to where blocks come from. The menu's screen is not far behind that.</summary>
        public const float Near = -0.5f, Far = 6.8f, Wide = 2.7f;
        public const float BlockSize = 0.44f, BlockDeep = 0.36f, HeadWide = 0.22f, HeadHigh = 0.27f, Blade = 1, BladeThick = 0.045f;
        /// <summary>Where the name is.</summary>
        public const float Name = 2.65f;
        /// <summary>A trail goes through this many moments, this far apart.</summary>
        public const int Trail = 7;
        public const double TrailStep = 0.014;
        // where a block is at its own time: in front of the player
        const float Hit = 0.65f;
        const double Flash = 0.12, Fade = 0.3;

        /// <summary>
        /// Lanes stand on a part of a circle around the viewer, so that everybody is seen from right behind. High and far enough for somebody standing to see the
        /// lower half of the menu's screen (4.35 m away) under them, and tilted so that somebody sitting still looks onto the floor.
        /// </summary>
        public static Seat At(int i, int count)
        {
            const float away = 2.85f, apart = 0.66f;
            var a = (i - (count - 1) / 2f) * apart / away;
            return new Seat { x = (float)Math.Sin(a) * away, y = 1.42f, z = (float)Math.Cos(a) * away, turn = (float)(a * 180 / Math.PI), tilt = 8 };
        }

        static readonly short[] Turns = { 180, 0, -90, 90, -135, 135, -45, 45 };
        /// <summary>How a cut direction is turned, "down" being 0. False: a dot, for any direction.</summary>
        public static bool Turn(short direction, out float degrees)
        {
            var known = direction >= 0 && direction < Turns.Length;
            degrees = known ? Turns[direction] : 0;
            return known;
        }

        static readonly float[] Row = { 0.25f, 0.85f, 1.45f }, Top = { 0.85f, 1.4f, 1.9f };

        /// <summary>
        /// A block at a moment: it comes at an even speed, rising to its place, and turns to its direction early on. False when there is nothing to be seen of it.
        /// `lift`: how much higher everything is for a tall player.
        /// </summary>
        public static bool At(in Note n, double t, float distance, float speed, float lift, ref Block b)
        {
            var bomb = n.color < 0 || n.end == Note.Bomb;
            var gone = t - n.time;
            var done = gone >= 0;
            if (done && gone >= (n.end == Note.Miss ? Fade : Flash)) return false;
            // cut: it stays where it was then, for as long as the flash
            var at = done && n.end != Note.Miss ? n.time : t;
            var ahead = n.noteTime - at;
            var half = distance / 2 / speed;
            if (ahead > half) return false;
            b.z = Hit + (float)(ahead * speed);
            // a missed one slows down: at its own speed it would be in the viewer's face
            if (done && n.end == Note.Miss) b.z = Hit + (float)((n.noteTime - n.time - gone * 0.3) * speed);
            if (b.z > Far) return false;
            var layer = Math.Max(0, Math.Min(2, (int)n.layer));
            // a curve through its highest point at its own time; from its own row, as which of two in one column starts lower is not told
            var u = (float)(ahead / half);
            b.y = Top[layer] + lift - (Top[layer] + lift - Row[layer]) * u * u;
            b.x = (Math.Max(-4, Math.Min(7, (int)n.line)) - 1.5f) * Line;
            b.side = (byte)(n.color == 1 ? 1 : 0);
            b.faded = done && n.end == Note.Miss;
            var arrow = Turn(n.direction, out var turn);
            b.what = bomb ? Block.What.Bomb : n.gameplay == 3 ? Block.What.Link : arrow ? Block.What.Arrow : Block.What.Dot;
            var early = Math.Min(1, (1 - u) / 0.4f);
            b.turn = bomb ? 0 : turn * early * (2 - early);
            // it grows out of nothing at the far end, where the lane is shorter than its way
            b.size = Math.Min(1, (Math.Min(Far, Hit + distance / 2) - b.z) / 0.6f + 0.05f);
            if (b.faded) b.size = (float)(1 - gone / Fade);
            else if (done)
            {
                b.what = n.end == Note.Good ? Block.What.Flash : Block.What.BadFlash;
                b.size = 0.8f * (float)(1 - gone / Flash);
            }
            return true;
        }

        /// <summary>In the map itself the players stand full size and side by side: their places are this far apart.</summary>
        public const float Apart = 3.6f;
        public static float FullX(int i, int count) => (i - (count - 1) / 2f) * Apart;
        /// <summary>How much higher everything is for this player than for one of 1.80 m.</summary>
        public static float Lift(Start s) => s == null || s.height <= 0 ? 0 : Math.Max(-0.2f, Math.Min(0.6f, (s.height - 1.8f) / 2));

        /// <summary>
        /// A block in full size, as the player had it: a missed one flies on past them, a cut one is gone at once (what is seen of the cut is the game's own sparks).
        /// </summary>
        public static bool Full(in Note n, double t, float distance, float speed, float lift, ref Block b)
        {
            var bomb = n.color < 0 || n.end == Note.Bomb;
            if (t >= n.time && n.end != Note.Miss) return false;
            var ahead = n.noteTime - t;
            var half = distance / 2 / speed;
            if (ahead > half || ahead < -0.6) return false;
            var u = (float)(ahead / half);
            var layer = Math.Max(0, Math.Min(2, (int)n.layer));
            b.z = Hit + (float)(ahead * speed);
            b.y = Top[layer] + lift - (Top[layer] + lift - Row[layer]) * u * u;
            // never in the next lane, wherever a map has it
            b.x = (Math.Max(0, Math.Min(3, (int)n.line)) - 1.5f) * Line;
            b.side = (byte)(n.color == 1 ? 1 : 0);
            b.faded = false;
            var arrow = Turn(n.direction, out var turn);
            b.what = bomb ? Block.What.Bomb : n.gameplay == 3 ? Block.What.Link : arrow ? Block.What.Arrow : Block.What.Dot;
            var early = Math.Min(1, (1 - u) / 0.4f);
            b.turn = bomb ? 0 : turn * early * (2 - early);
            b.size = Math.Min(1, (1 - u) / 0.08f + 0.05f);
            return true;
        }

        /// <summary>Everything on one lane at a moment, into `to`: how many. `some` is room to work in.</summary>
        public static int All(Timeline line, double t, float distance, float speed, Note[] some, Block[] to)
        {
            if (!(distance >= 2 && distance <= 100)) distance = Distance;
            if (!(speed >= 2 && speed <= 60)) speed = Speed;
            var lift = Lift(line.Start);
            var n = line.Notes(t - 1, t + Math.Min(distance / 2, Far) / speed, some);
            var k = 0;
            for (var i = 0; i < n && k < to.Length; i++) if (At(some[i], t, distance, speed, lift, ref to[k])) k++;
            return k;
        }
    }
}
