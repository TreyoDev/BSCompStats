using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace OneFifteen.Core
{
    /// <summary>A replay in the open BSOR format, as protocol/PROTOCOL.md lays it out ("What goes into the file").</summary>
    public sealed class Bsor
    {
        const int FrameBytes = 92, FramesInBlock = 2048;
        readonly About about;
        readonly List<Bytes> frames = new List<Bytes>();
        int count;
        public readonly List<Note> Notes = new List<Note>(4096);
        public readonly List<Wall> Walls = new List<Wall>();
        public readonly List<Height> Heights = new List<Height>(1024);
        public readonly List<Pause> Pauses = new List<Pause>();
        public Result Result;

        public Bsor(About about) => this.about = about;

        public void Add(in Frame f)
        {
            if (count % FramesInBlock == 0) frames.Add(new Bytes(FrameBytes * FramesInBlock));
            count++;
            var o = frames[frames.Count - 1];
            o.F32(f.time);
            o.I32(f.fps);
            Put(o, f.head);
            Put(o, f.left);
            Put(o, f.right);
        }

        static void Put(Bytes o, in Place p) { o.F32(p.x); o.F32(p.y); o.F32(p.z); o.F32(p.qx); o.F32(p.qy); o.F32(p.qz); o.F32(p.qw); }

        /// <summary>Not on the game's thread.</summary>
        public void Write(Stream to)
        {
            var o = new Bytes(64 * 1024);
            o.I32(0x442D3D69);
            o.U8(1);

            o.U8(0);
            // NF is only listed when it was needed: that is how other tools read these files
            var modifiers = about.modifiers.Where(m => m != "NF" || Result.failed);
            foreach (var s in new[] { about.version, about.gameVersion, (about.startedAt / 1000).ToString(), about.playerId, about.playerName, about.store, about.tracking,
                about.headset, about.controller, about.hash.ToUpperInvariant(), about.songName, about.mapper, about.difficulty }) o.Text(s);
            o.I32(Result.shownScore);
            o.Text(about.mode);
            o.Text(about.environment);
            o.Text(string.Join(",", modifiers));
            o.Room(32);
            o.F32(about.jumpDistance);
            o.Bool(about.leftHanded);
            o.F32(about.height);
            o.F32(0);
            o.F32(Result.end == "fail" ? (float)Result.songTime : 0);
            o.F32(0);

            o.U8(1);
            o.I32(count);
            Flush(o, to);
            foreach (var f in frames) to.Write(f.Buffer, 0, f.At);

            o.U8(2);
            // a cut is only known once its swing is over; in the file they are in the order they were made
            var sorted = Notes.OrderBy(n => n.time).ToList();
            o.I32(sorted.Count);
            foreach (var n in sorted)
            {
                o.Room(96);
                var bomb = n.color < 0;
                o.I32((n.scoring + 2) * 10000 + n.line * 1000 + n.layer * 100 + (bomb ? 3 : n.color) * 10 + (bomb ? 9 : n.direction));
                o.F32(n.time);
                o.F32(n.noteTime);
                o.I32(n.end);
                if (!n.Cut) continue;
                o.Bool(n.speedOk); o.Bool(n.directionOk); o.Bool(n.saberOk); o.Bool(n.tooSoon);
                o.F32(n.speed); o.F32(n.dirX); o.F32(n.dirY); o.F32(n.dirZ);
                o.I32(n.saber);
                o.F32(n.timeDeviation); o.F32(n.directionDeviation);
                o.F32(n.pointX); o.F32(n.pointY); o.F32(n.pointZ);
                o.F32(n.normalX); o.F32(n.normalY); o.F32(n.normalZ);
                o.F32(n.distance); o.F32(n.angle); o.F32(n.before); o.F32(n.after);
            }

            o.Room(5);
            o.U8(3);
            o.I32(Walls.Count);
            foreach (var w in Walls) { o.Room(16); o.I32(w.line * 100 + w.layer * 10 + w.width); o.F32(w.energy); o.F32(w.time); o.F32(w.wallTime); }

            o.Room(5);
            o.U8(4);
            o.I32(Heights.Count);
            foreach (var h in Heights) { o.Room(8); o.F32(h.height); o.F32(h.time); }

            // how long each lasted
            var lasted = new List<(long seconds, float time)>();
            for (var i = 0; i < Pauses.Count; i++)
                if (Pauses[i].paused) lasted.Add((i + 1 < Pauses.Count ? (long)Math.Round((Pauses[i + 1].at - Pauses[i].at) / 1000) : 0, Pauses[i].time));
            o.Room(5);
            o.U8(5);
            o.I32(lasted.Count);
            foreach (var p in lasted) { o.Room(12); o.I64(p.seconds); o.F32(p.time); }
            Flush(o, to);
        }

        static void Flush(Bytes o, Stream to) { to.Write(o.Buffer, 0, o.At); o.At = 0; }
    }
}
