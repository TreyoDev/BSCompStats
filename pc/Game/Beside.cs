using System;
using System.Linq;
using OneFifteen.Core;
using UnityEngine;

namespace OneFifteen
{
    /// <summary>What Core.Beside says, in the map: their lanes next to the player's own and over each lane how they stand, or only how they stand. Nothing here is asked for by the song.</summary>
    sealed class Neighbours
    {
        const string Choice = "OneFifteen.Beside";
        /// <summary>The scores until something else is asked for; kept from then on.</summary>
        public static Core.Beside.Shown Shown
        {
            get { var n = PlayerPrefs.GetInt(Choice, 2); return n == 0 || n == 1 ? (Core.Beside.Shown)n : Core.Beside.Shown.Scores; }
            set => PlayerPrefs.SetInt(Choice, (int)value);
        }

        readonly Watch watch;
        readonly Hall hall;
        readonly Side[] sides;
        readonly Deciding by;
        readonly Beside.Spot[] spots;
        readonly WatchPlayer[] then;
        readonly Core.Beside.Past past = new Core.Beside.Past();
        readonly int me;
        readonly bool scores = Shown == Core.Beside.Shown.Scores;
        readonly Core.Beside.Together together = new Core.Beside.Together();
        readonly Core.Beside.Late late = new Core.Beside.Late();
        readonly Core.Beside.Past[] told;
        readonly bool[] playing;
        readonly double[] newest;
        Watch.Show show;
        const int Rehearsed = 60;
        int drawn;
        /// <summary>For the first moments, before the player is ready: see Core.Beside.Rehearsal. Ends by itself.</summary>
        public bool Rehearsing => drawn < Rehearsed;
        float tellAt;

        /// <summary>Before the song begins, for it takes a while. Null: nobody to show.</summary>
        public static Neighbours Make(Run run, Match match, string you, Uri server, Func<string> key, ColorScheme colors, float speed, float distance)
        {
            var spots = Core.Beside.Spots(run.players, you);
            return match == null || spots.Length < 2 ? null : new Neighbours(spots, match, Deciding.Of(match, run.mapId), server, key, colors, speed, distance);
        }

        Neighbours(Core.Beside.Spot[] spots, Match match, Deciding by, Uri server, Func<string> key, ColorScheme colors, float speed, float distance)
        {
            this.spots = spots;
            this.by = by;
            me = Array.FindIndex(spots, s => s.at == 0);
            sides = match.teams.Count == 2 ? Side.Of(match) : null;
            then = spots.Select(s => new WatchPlayer { id = s.who.id, name = s.who.name, teamId = s.who.teamId, waiting = true }).ToArray();
            hall = Hall.Make(spots.Select(s => Core.Beside.Rehearsal(s.who)).ToArray(), sides, new[] { colors.saberAColor, colors.saberBColor }, speed, distance, Frame, TimeOf, spots.Select(s => s.at * Lane.Apart).ToArray(), me, scores);
            told = new Core.Beside.Past[spots.Length]; playing = new bool[spots.Length]; newest = new double[spots.Length];
            hall.Small(true);
            watch = new Watch(Watch.AddressOf(server), key, match.id) { Behind = Core.Beside.Behind, Beside = true, ScoresOnly = scores };
            watch.Start();
        }

        /// <summary>The song is over, or left. The connection goes first: the result comes now.</summary>
        public void End()
        {
            watch.Stop();
            if (scores) Plugin.Log.Info("Everybody's scores: " + late.Tell());
            if (hall != null) hall.End();
        }

        double TimeOf(Watched p) => p.Line.Reach(out _, out var to, out _, out _) ? Math.Min(Rehearsing ? drawn / (double)Rehearsed * 1.9 : watch.Now.Clock?.Time ?? double.NaN, to) : double.NaN;

        /// <summary>At every moment of Together, from the song.</summary>
        public void Mine(double time, int score, int most, int misses, bool failed)
        {
            past.Add(time, score, most, misses, failed);
            if (scores && !Rehearsing) late.Known(Core.Beside.Together.Slot(time), Clock.Local);
        }

        double Frame()
        {
            if (Rehearsing)
            {
                var at = drawn / (double)Rehearsed * 1.9;
                Mine(at, drawn * 98765, drawn * 123456, drawn / 9, false);
                Tell(at);
                if (++drawn < Rehearsed) return at;
                // and now for real
                past.Clear();
                for (var i = 0; i < spots.Length; i++) hall.Cast(i, new Watched(spots[i].who, null), true);
                hall.Small(false);
                Tell(double.NaN);
            }
            if (scores) return Scores();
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

        /// <summary>Everybody's as soon as they are here, and all of the same moment.</summary>
        double Scores()
        {
            var s = watch.Now;
            if (s != show)
            {
                show = s;
                for (var i = 0; i < spots.Length; i++)
                {
                    var w = i == me ? null : s.Players.FirstOrDefault(p => p.Who.id == spots[i].who.id);
                    if (w == null) { if (i != me) playing[i] = false; continue; }
                    told[i] = w.Told;
                    playing[i] = w.Who.state == "playing";
                }
            }
            for (var i = 0; i < newest.Length; i++) newest[i] = playing[i] && told[i] != null ? told[i].Newest : double.NaN;
            if (!together.Step(past.Newest, newest)) return double.NaN;
            var end = Core.Beside.Together.End(together.At);
            for (var i = 0; i < then.Length; i++)
            {
                if (i == me) { then[i].waiting = !past.At(end, then[i]); continue; }
                then[i].waiting = told[i] == null || !together.Has(told[i].Newest, playing[i]) || !told[i].At(end, then[i]);
            }
            Said();
            late.Showed(together.At, Clock.Local);
            return double.NaN;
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
            Said();
        }

        void Said()
        {
            // the player's own too as they were then, or the places would look wrong: what they have now the game itself says
            for (var i = 0; i < then.Length; i++) hall.Say(i, Standing.Rank(then, i, by), then[i]);
            hall.Lead(then, by);
        }
    }
}
