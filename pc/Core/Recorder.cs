using System;
using System.Collections.Generic;
using System.Threading;

namespace OneFifteen.Core
{
    // What is seen of a song. Metres and quaternions in Unity's axes, relative to the player's own origin; song times in seconds.
    public struct Place { public float x, y, z, qx, qy, qz, qw; }
    public struct Frame { public float time; public int fps; public Place head, left, right; }
    public struct Note
    {
        public const byte Good = 0, Bad = 1, Miss = 2, Bomb = 3;
        public float time, noteTime;
        public byte end, gameplay;
        public sbyte color, scoring;
        public short line, layer, direction;
        // the cut; nothing for a miss or a bomb
        public byte saber;
        public bool speedOk, directionOk, saberOk, tooSoon;
        public float speed, dirX, dirY, dirZ, timeDeviation, directionDeviation, pointX, pointY, pointZ, normalX, normalY, normalZ, distance, angle, before, after;
        public bool Cut => end < Miss;
    }
    public struct Numbers
    {
        public float time, energy, progress;
        public int score, maxSoFar, combo, misses, multiplier;
        public bool failed;
        public bool Same(in Numbers o) => score == o.score && maxSoFar == o.maxSoFar && combo == o.combo && misses == o.misses && multiplier == o.multiplier
            && failed == o.failed && energy == o.energy && progress == o.progress;
    }
    public struct Wall { public float time, wallTime, duration, energy; public short line, layer, width, height; }
    public struct Height { public float time, height; }
    public struct Pause { public double at; public float time; public bool paused; }

    /// <summary>What a song was begun with.</summary>
    public sealed class About
    {
        public string version, platform, gameVersion;
        public string hash, difficulty, mode, environment, songName, mapper, colorLeft, colorRight;
        public string playerId, playerName, store, tracking, headset, controller;
        public List<string> modifiers = new List<string>();
        public long startedAt;
        public bool leftHanded;
        public float height, jumpDistance, songTime;
    }

    /// <summary>One side puts in, one side takes out, and neither ever waits or allocates.</summary>
    public sealed class Ring<T> where T : struct
    {
        readonly T[] items;
        int head, tail;
        public int Lost { get; private set; }
        public Ring(int size) => items = new T[size];

        public void Put(in T item)
        {
            var h = head;
            if (h - Volatile.Read(ref tail) == items.Length) { Lost++; return; }
            items[h % items.Length] = item;
            Volatile.Write(ref head, h + 1);
        }
        public bool Peek(out T item)
        {
            var t = tail;
            if (t == Volatile.Read(ref head)) { item = default; return false; }
            item = items[t % items.Length];
            return true;
        }
        public void Next() => Volatile.Write(ref tail, tail + 1);
    }

    /// <summary>
    /// Takes down one song. The game's thread only copies numbers into room that was set aside before the song; a thread of ours makes the
    /// live picture's batches of them, and the replay file when the song is over.
    /// </summary>
    public sealed class Recorder
    {
        const int EveryMs = 250;
        // no more than this of each in one batch, which keeps it under 16 KB whatever happens; more goes into the next
        const int Poses = 120, NotesMost = 56, NumbersMost = 110, Walls = 20, Heights = 110, Pauses = 8;

        readonly Ring<Frame> frames = new Ring<Frame>(4096);
        readonly Ring<Note> notes = new Ring<Note>(2048);
        readonly Ring<Numbers> numbers = new Ring<Numbers>(4096);
        readonly Ring<Wall> walls = new Ring<Wall>(512);
        readonly Ring<Height> heights = new Ring<Height>(4096);
        readonly Ring<Pause> pauses = new Ring<Pause>(64);
        readonly AutoResetEvent signal = new AutoResetEvent(false);
        readonly Func<double> serverTime;
        readonly Action<string, Bsor> save;
        volatile About about;
        volatile Result result;
        volatile bool dropped;
        int drawn;
        int frameSlot = int.MinValue;
        float heightWas = float.MinValue;
        Numbers numbersWas = new Numbers { score = -1 };

        public readonly Picture Picture;

        /// <summary>`save` gets the whole replay, on the recorder's own thread.</summary>
        public Recorder(string runId, Func<double> serverTime, Action<string, Bsor> save)
        {
            Picture = new Picture(runId);
            this.serverTime = serverTime;
            this.save = save;
            new Thread(Work) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "One Fifteen recorder" }.Start();
        }

        // ---- on the game's thread

        public void Begin(About a) { about = a; signal.Set(); }

        /// <summary>Every frame drawn. True when this one is to be kept: 120 a second at most.</summary>
        public bool Drawn(float songTime)
        {
            Volatile.Write(ref drawn, drawn + 1);
            var slot = (int)(songTime * 120);
            if (slot == frameSlot) return false;
            frameSlot = slot;
            return true;
        }
        public void Add(in Frame f) => frames.Put(f);
        public void Add(in Note n) => notes.Put(n);
        public void Add(in Wall w) => walls.Put(w);
        public void Add(in Pause p) => pauses.Put(p);
        public void Add(in Numbers n)
        {
            if (n.Same(numbersWas)) return;
            numbersWas = n;
            numbers.Put(n);
        }
        /// <summary>Automatic height drifts all the time: a millimetre is worth telling.</summary>
        public void Add(in Height h)
        {
            if (Math.Abs(h.height - heightWas) < 0.001f) return;
            heightWas = h.height;
            heights.Put(h);
        }
        /// <summary>Nothing can be added after this.</summary>
        public void End(Result r) { result = r; signal.Set(); }
        /// <summary>The song never began: there is nothing to keep.</summary>
        public void Drop() { dropped = true; signal.Set(); }

        // ---- on our own

        void Work()
        {
            try
            {
                while (about == null) { if (dropped) return; signal.WaitOne(); }
                var bsor = new Bsor(about);
                var batch = new Batch(Picture.RunId, about);
                var closedAt = Clock.Local;
                var next = closedAt + EveryMs;
                var drawnBefore = 0;
                while (true)
                {
                    var wait = next - Clock.Local;
                    if (wait > 0 && result == null) { signal.WaitOne((int)wait + 1); continue; }
                    // looked at before taking everything out: what came before the end is then in
                    var end = result;
                    var now = Clock.Local;
                    var d = Volatile.Read(ref drawn);
                    var fps = (int)Math.Round((d - drawnBefore) * 1000 / Math.Max(1, now - closedAt));
                    drawnBefore = d;
                    closedAt = now;
                    next = Math.Max(next + EveryMs, now);
                    bool more;
                    do
                    {
                        more = Fill(batch, bsor);
                        batch.Close(Picture, serverTime(), fps, more ? null : end?.end);
                    } while (more);
                    if (end == null) continue;
                    var lost = frames.Lost + notes.Lost + numbers.Lost + walls.Lost + heights.Lost + pauses.Lost;
                    if (lost > 0) Log.Warn("The recording of this song lacks " + lost + " pieces");
                    bsor.Result = end;
                    save(Picture.RunId, bsor);
                    return;
                }
            }
            catch (ThreadAbortException) { /* the game is closing */ }
            catch (Exception e) { Log.Warn("The recording of this song broke off: " + e); }
        }

        /// <summary>Takes out what has come, for the replay and one batch. True when there is more than one batch holds.</summary>
        bool Fill(Batch b, Bsor r)
        {
            int n = 0;
            var more = false;
            while (frames.Peek(out var f))
            {
                if (n == Poses || !b.Reaches(f.time)) { more = true; b.UpTo(f.time, n == Poses); break; }
                if (b.Add(f)) n++;
                r.Add(f);
                frames.Next();
            }
            for (n = 0; notes.Peek(out var x); n++, notes.Next()) { if (n == NotesMost) { more = true; break; } b.Add(x); r.Notes.Add(x); }
            for (n = 0; numbers.Peek(out var x); n++, numbers.Next()) { if (n == NumbersMost) { more = true; break; } b.Add(x); }
            for (n = 0; walls.Peek(out var x); n++, walls.Next()) { if (n == Walls) { more = true; break; } b.Add(x); r.Walls.Add(x); }
            for (n = 0; heights.Peek(out var x); n++, heights.Next()) { if (n == Heights) { more = true; break; } b.Add(x); r.Heights.Add(x); }
            for (n = 0; pauses.Peek(out var x); n++, pauses.Next()) { if (n == Pauses) { more = true; break; } b.Add(x); r.Pauses.Add(x); }
            return more;
        }
    }
}
