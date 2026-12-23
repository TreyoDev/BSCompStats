using System;
using System.Linq;
using OneFifteen.Core;
using UnityEngine;

namespace OneFifteen
{
    /// <summary>What Core.Beside says, in the map: their lanes next to the player's own, and over each lane how they stand. Nothing here is asked for by the song.</summary>
    sealed class Neighbours
    {
        const string Choice = "OneFifteen.Beside";
        /// <summary>Off until it is asked for; kept from then on.</summary>
        public static bool On { get => PlayerPrefs.GetInt(Choice, 0) == 1; set => PlayerPrefs.SetInt(Choice, value ? 1 : 0); }

        readonly Watch watch;
        readonly Hall hall;
        readonly Side[] sides;
        readonly Beside.Spot[] spots;
        readonly WatchPlayer[] then;
        readonly Core.Beside.Past past = new Core.Beside.Past();
        readonly int me;
        Watch.Show show;
        const int Rehearsed = 60;
        int shown;
        /// <summary>For the first moments, before the player is ready: see Core.Beside.Rehearsal. Ends by itself.</summary>
        public bool Rehearsing => shown < Rehearsed;
        float tellAt;

        /// <summary>Before the song begins, for it takes a while. Null: nobody to show.</summary>
        public static Neighbours Make(Run run, Match match, string you, Uri server, Func<string> key, ColorScheme colors, IReadonlyBeatmapData map, float speed, float distance)
        {
            var spots = Core.Beside.Spots(run.players, you);
            return match == null || spots.Length < 2 ? null : new Neighbours(spots, match, you, server, key, colors, map, speed, distance);
        }

        Neighbours(Core.Beside.Spot[] spots, Match match, string you, Uri server, Func<string> key, ColorScheme colors, IReadonlyBeatmapData map, float speed, float distance)
        {
            this.spots = spots;
            me = Array.FindIndex(spots, s => s.at == 0);
            sides = match.teams.Count == 2 ? Side.Of(match) : null;
            then = spots.Select(s => new WatchPlayer { id = s.who.id, name = s.who.name, teamId = s.who.teamId, waiting = true }).ToArray();
            hall = Hall.Make(spots.Select(s => Core.Beside.Rehearsal(s.who)).ToArray(), sides, new[] { colors.saberAColor, colors.saberBColor }, map, speed, distance, Frame, TimeOf, spots.Select(s => s.at * Lane.Apart).ToArray(), me);
            hall.Small(true);
            watch = new Watch(Watch.AddressOf(server), key, match.id) { Behind = Core.Beside.Behind, Beside = true };
            watch.Start();
        }

        /// <summary>The song is over, or left. The connection goes first: the result comes now.</summary>
        public void End()
        {
            watch.Stop();
            if (hall != null) hall.End();
        }

        double TimeOf(Watched p) => p.Line.Reach(out _, out var to, out _, out _) ? Math.Min(Rehearsing ? shown / (double)Rehearsed * 1.9 : watch.Now.Clock?.Time ?? double.NaN, to) : double.NaN;

        /// <summary>Four times a second, from the song.</summary>
        public void Mine(double time, int score, int most, int misses, bool failed) => past.Add(time, score, most, misses, failed);

        double Frame()
        {
            if (Rehearsing)
            {
                var at = shown / (double)Rehearsed * 1.9;
                Mine(at, shown * 98765, shown * 123456, shown / 9, false);
                Tell(at);
                if (++shown < Rehearsed) return at;
                // and now for real
                past.Clear();
                for (var i = 0; i < spots.Length; i++) hall.Cast(i, new Watched(spots[i].who, null), true);
                hall.Small(false);
                Tell(double.NaN);
            }
            var t = watch.Frame();
            var s = watch.Now;
            if (s != show)
            {
                show = s;
                for (var i = 0; i < spots.Length; i++) if (s.Players.FirstOrDefault(p => p.Who.id == spots[i].who.id) is Watched w) hall.Cast(i, w);
            }
            if (Time.unscaledTime < tellAt) return t;
            tellAt = Time.unscaledTime + 0.5f;
            Tell(t);
            return t;
        }

        void Tell(double t)
        {
            for (var i = 0; i < then.Length; i++)
            {
                var o = then[i];
                if (i == me) { o.waiting = double.IsNaN(t); if (!o.waiting && !past.At(t, o)) { o.score = o.misses = 0; o.failed = false; o.accuracy = 0; } continue; }
                var line = hall.Who(i).Line;
                o.waiting = !line.Reach(out _, out var to, out _, out _) || double.IsNaN(t);
                if (o.waiting) continue;
                line.Numbers(Math.Min(t, to), out var n);
                o.score = n.score; o.misses = n.misses; o.failed = n.failed; o.accuracy = n.maxSoFar > 0 ? (double)n.score / n.maxSoFar : 0;
            }
            // the player's own too as they were then, or the places would look wrong: what they have now the game itself says
            for (var i = 0; i < then.Length; i++) hall.Say(i, Standing.Rank(then, i), then[i]);
            hall.Lead(then);
        }
    }
}
