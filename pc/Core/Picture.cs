using System;
using System.Collections.Generic;
using System.Text;
using Newtonsoft.Json;

namespace OneFifteen.Core
{
    /// <summary>
    /// The batches of one song's live picture, all of them from the first, so a gap can always be filled. Says which goes out next;
    /// the server says where to go on. Used from the recorder's thread and the connection's.
    /// </summary>
    public sealed class Picture
    {
        public const int Window = 32, MostBytes = 8 * 1024 * 1024;
        const int Block = 256 * 1024;

        readonly object gate = new object();
        readonly List<ArraySegment<byte>> batches = new List<ArraySegment<byte>>(1024);
        byte[] block = new byte[Block];
        int used;
        long bytes;
        int next = -1, have;

        public readonly string RunId;
        /// <summary>There may be something to send now.</summary>
        public Action Wake = () => { };
        public Picture(string runId) => RunId = runId;

        public int Count { get { lock (gate) return batches.Count; } }
        /// <summary>The last batch is in.</summary>
        public bool Closed { get; private set; }
        public bool AlmostFull => bytes > MostBytes - 2 * Batch.Most;

        internal void Add(byte[] from, int length, bool last)
        {
            lock (gate)
            {
                if (used + length > Block) { block = new byte[Block]; used = 0; }
                Buffer.BlockCopy(from, 0, block, used, length);
                batches.Add(new ArraySegment<byte>(block, used, length));
                used += length;
                bytes += length;
                Closed = last;
            }
            Wake();
        }

        /// <summary>A new connection: nothing is asked for yet.</summary>
        public void NewLine() { lock (gate) { next = -1; have = 0; } }

        /// <summary>live.send</summary>
        public void Send(int? from)
        {
            lock (gate) { next = from ?? -1; if (from is int n) have = n; }
            Wake();
        }

        /// <summary>live.have: only ever lets more go out.</summary>
        public void Have(int upTo)
        {
            lock (gate) have = Math.Max(have, upTo);
            Wake();
        }

        public bool TryNext(out ArraySegment<byte> batch)
        {
            lock (gate)
            {
                batch = default;
                if (next < 0 || next >= batches.Count || next >= have + Window) return false;
                batch = batches[next++];
                return true;
            }
        }
    }

    /// <summary>Writes batches one after the other, in the same few buffers. The tables are in protocol/PROTOCOL.md, "The bytes".</summary>
    public sealed class Batch
    {
        public const int Most = 16 * 1024;
        const double TimeUnit = 10000, Metre = 4000, Turn = 32767;

        readonly byte[] runId, begin;
        readonly Bytes o = new Bytes(Most);
        // one buffer for each kind of record, 2 to 7
        readonly Bytes[] parts = new Bytes[8];
        int seq, from, to, poseSlot = int.MinValue;

        public Batch(string runId, About a) : this(runId, BeginJson(a), a.songTime, 0) { }

        /// <summary>From some later batch on: for tests.</summary>
        public Batch(string runId, string begin, double from, int seq)
        {
            this.runId = Encoding.ASCII.GetBytes(runId);
            this.begin = Encoding.UTF8.GetBytes(begin ?? "");
            this.from = to = Time(from);
            this.seq = seq;
            for (var k = 2; k < 8; k++) parts[k] = new Bytes(6 * 1024);
        }

        public static string BeginJson(About a) => JsonConvert.SerializeObject(new
        {
            mod = new { a.version, a.platform, a.gameVersion },
            a.hash, a.difficulty, a.mode, a.modifiers, a.startedAt, a.leftHanded,
            height = Plain(a.height), jumpDistance = Plain(a.jumpDistance), a.environment,
            colors = a.colorLeft == null || a.colorRight == null ? null : new { left = a.colorLeft, right = a.colorRight },
        });
        static double Plain(float f) => float.IsNaN(f) || float.IsInfinity(f) ? 0 : Math.Round(f, 4);

        static int Time(double seconds) => Bytes.Round(seconds * TimeUnit, int.MinValue, int.MaxValue);

        /// <summary>A pose tells its time by two bytes past the batch's beginning.</summary>
        public bool Reaches(float time) => Time(time) - from <= ushort.MaxValue;

        /// <summary>The batch goes up to here, or to the last pose when that is as far as it got.</summary>
        internal void UpTo(float time, bool lastPose) { if (!lastPose) to = Math.Max(to, Time(time)); }

        /// <summary>The first frame of each 1/60 second. False for the others.</summary>
        public bool Add(in Frame f)
        {
            var t = Math.Max(Time(f.time), to);
            to = t;
            var slot = (int)Math.Floor(t * 60 / TimeUnit);
            if (slot == poseSlot) return false;
            poseSlot = slot;
            var p = parts[2];
            p.I16(t - from);
            Put(p, f.head);
            Put(p, f.left);
            Put(p, f.right);
            return true;
        }

        static void Put(Bytes p, in Place a)
        {
            const int m = 32767;
            p.I16(Bytes.Round(a.x * Metre, -m, m));
            p.I16(Bytes.Round(a.y * Metre, -m, m));
            p.I16(Bytes.Round(a.z * Metre, -m, m));
            p.I16(Bytes.Round(a.qx * Turn, -m, m));
            p.I16(Bytes.Round(a.qy * Turn, -m, m));
            p.I16(Bytes.Round(a.qz * Turn, -m, m));
            p.I16(Bytes.Round(a.qw * Turn, -m, m));
        }

        public void Add(in Note n)
        {
            var p = parts[3];
            p.I32(Time(n.time));
            p.F32(n.noteTime);
            p.U8(n.end);
            p.U8(n.color);
            p.I16(n.line);
            p.I16(n.layer);
            p.I16(n.direction);
            p.U8(n.scoring);
            p.U8(n.gameplay);
            if (!n.Cut) { p.Zeros(66); return; }
            p.U8(n.saber);
            p.U8((n.speedOk ? 1 : 0) | (n.directionOk ? 2 : 0) | (n.saberOk ? 4 : 0) | (n.tooSoon ? 8 : 0));
            p.F32(n.speed); p.F32(n.dirX); p.F32(n.dirY); p.F32(n.dirZ);
            p.F32(n.timeDeviation); p.F32(n.directionDeviation);
            p.F32(n.pointX); p.F32(n.pointY); p.F32(n.pointZ);
            p.F32(n.normalX); p.F32(n.normalY); p.F32(n.normalZ);
            p.F32(n.distance); p.F32(n.angle); p.F32(n.before); p.F32(n.after);
        }

        public void Add(in Numbers n)
        {
            var p = parts[4];
            p.I32(Time(n.time));
            p.I32(n.score);
            p.I32(n.maxSoFar);
            p.I16(Bytes.Round(n.combo, 0, 65535));
            p.I16(Bytes.Round(n.misses, 0, 65535));
            p.I16(Bytes.Round(n.energy * 65535.0, 0, 65535));
            p.U8(n.multiplier);
            p.U8(Bytes.Round(n.progress * 255.0, 0, 255));
            p.Bool(n.failed);
            p.Zeros(3);
        }

        public void Add(in Wall w)
        {
            var p = parts[5];
            p.I32(Time(w.time)); p.F32(w.wallTime); p.F32(w.duration);
            p.I16(w.line); p.I16(w.layer); p.I16(w.width); p.I16(w.height);
            p.F32(w.energy);
        }

        public void Add(in Height h) { parts[6].I32(Time(h.time)); parts[6].F32(h.height); }

        public void Add(in Pause x)
        {
            var p = parts[7];
            p.F64(x.at); p.I32(Time(x.time)); p.Bool(x.paused); p.Zeros(3);
        }

        /// <summary>Finishes this batch and begins the next. `end` is said in the last one; past 8 MB "full" ends the picture early.</summary>
        public void Close(Picture into, double at, int fps, string end)
        {
            if (!into.Closed)
            {
                if (end == null && into.AlmostFull) end = "full";
                Write(at, fps, end);
                into.Add(o.Buffer, o.At, end != null);
                seq++;
            }
            from = to;
            for (var k = 2; k < 8; k++) parts[k].At = 0;
        }

        /// <summary>For tests: this batch's bytes, with a song time to close at.</summary>
        public byte[] Whole(double at, int fps, double to, string end)
        {
            this.to = Time(to);
            Write(at, fps, end);
            var b = new byte[o.At];
            Buffer.BlockCopy(o.Buffer, 0, b, 0, o.At);
            return b;
        }

        void Write(double at, int fps, string end)
        {
            o.At = 0;
            o.U8(1);
            o.Bool(end != null);
            o.U8(runId.Length);
            o.U8(0);
            o.I32(seq);
            o.F64(at);
            o.I32(from);
            o.I32(to);
            o.I16(Bytes.Round(fps, 0, 65535));
            o.I16(0);
            o.Raw(runId);
            if (seq == 0) Section(1, begin, begin.Length);
            for (var k = 2; k < 8; k++) if (parts[k].At > 0) Section(k, parts[k].Buffer, parts[k].At);
            if (end != null) { var e = Encoding.ASCII.GetBytes("{\"end\":\"" + end + "\"}"); Section(8, e, e.Length); }
        }

        void Section(int kind, byte[] b, int length)
        {
            o.U8(kind);
            o.I16(length);
            Buffer.BlockCopy(b, 0, o.Buffer, o.At, length);
            o.At += length;
        }
    }
}
