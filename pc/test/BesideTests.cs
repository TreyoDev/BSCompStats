using System.Collections.Generic;
using System.Linq;
using OneFifteen.Core;

/// <summary>Who is where beside a player, who leads, and the player's own numbers of a moment that has gone by.</summary>
static class BesideTests
{
    static WatchPlayer P(string team, int score, bool failed = false, bool waiting = false) => new WatchPlayer { teamId = team, score = score, failed = failed, waiting = waiting };
    static string Ranks(params WatchPlayer[] all) => string.Join(" ", all.Select((p, i) => Standing.Rank(all, i)));
    static string Spots(string you, params string[] run) => string.Join(" ", Beside.Spots(run.Select(r => new RunPlayer { id = r, teamId = r.Substring(0, 1) }), you).Select(s => s.who.id + s.at));

    public static void Run()
    {
        Tests.Is(Ranks(P("a", 10), P("a", 30), P("b", 20), P("b", 5)) == "3 1 2 4", "by score");
        Tests.Is(Ranks(P("a", 10), P("b", 10), P("b", 5)) == "1 1 3", "the same score is the same place");
        Tests.Is(Ranks(P("a", 10), P("b", 90, waiting: true), P("b", 5)) == "1 0 2", "who is not known has none and takes none");
        Tests.Is(Ranks(P("a", 10), P("b", 0, waiting: true)) == "0 0", "alone is not first");
        Tests.Is(Ranks(P("a", 100, true), P("b", 60)) == "2 1", "No Fail halves it");
        Tests.Is(Ranks(P("a", 0), P("b", 0)) == "0 0" && Ranks(P("a", 0), P("b", 5)) == "2 1", "nobody is first before anybody has hit anything");
        // 90 a second: when a guard lets go, in seconds, of a song whose frames take `ms` from second 20 on for so many seconds
        double Lets(double rate, double before, double ms, double seconds)
        {
            var g = new Beside.Guard(rate);
            for (double t = 0; t < 60000;) { var f = t >= 20000 && t < 20000 + seconds * 1000 ? ms : before; t += f; if (g.Slow(f)) return t / 1000; }
            return -1;
        }
        Tests.Is(Lets(90, 11.1, 11.1, 40) == -1 && Lets(90, 11.1, 12.5, 40) == -1, "a headset that keeps up, or nearly");
        Tests.Is(Lets(90, 11.1, 22.2, 40) is double at && at > 21.5 && at < 24, "half the frames: after two seconds");
        Tests.Is(Lets(90, 11.1, 22.2, 0.8) == -1 && Lets(90, 11.1, 60, 0.12) == -1, "a hitch is not enough");
        Tests.Is(Lets(90, 22.2, 22.2, 0) is double early && early >= 7 && early < 9.1, "slow from the start: not in the first seconds");
        Tests.Is(Lets(0, 40, 40, 40) == -1, "no headset, nothing to compare with");
        Tests.Is(string.Join(" ", new[] { 0, 1, 2, 3, 4 }.Select(Standing.Place)) == " 1st 2nd 3rd 4th", "in words");
        Tests.Is(Standing.Lead(new[] { P("a", 10), P("a", 30), P("b", 20), P("b", 5) }, "a", "b") == 15 && Standing.Lead(new[] { P("a", 10), P("b", 10) }, "a", "b") == 0, "ahead, and level");
        Tests.Is(Standing.Lead(new[] { P("a", 10), P("b", 25) }, "a", "b") == -15 && Standing.Lead(new[] { P("a", 10), P("b", 25, waiting: true) }, "a", "b") == null && Standing.Lead(new[] { P("a", 10) }, "a", "b") == null, "behind, not known, nobody there");
        Tests.Is(Standing.Points(1234567) == "1,234,567" && Standing.Points(0) == "0", "points");

        Tests.Is(Spots("a1", "a1", "a2", "b1", "b2") == "a2-1 a10 b11 b22", "own team on the left, the other on the right");
        Tests.Is(Spots("b2", "a1", "a2", "b1", "b2") == "b1-1 b20 a11 a22", "for the second team too");
        Tests.Is(Spots("a1", "a1", "b1") == "a10 b11" && Spots("a1", "a1") == "a10" && Spots("x", "a1", "b1") == "", "one against one, alone, not in it");
        Tests.Is(Spots("a1", "a1", "a2", "a3", "b1", "b2", "b3") == "a2-1 a10 b11 b22", "no more than there is room for");

        var past = new Beside.Past();
        var o = new WatchPlayer();
        Tests.Is(!past.At(5, o), "nothing yet");
        for (var i = 0; i < 5000; i++) past.Add(i * 0.25, i * 100, i * 200, i / 10, i > 4990);
        Tests.Is(past.At(1200.1, o) && o.score == 480000 && o.accuracy == 0.5 && o.misses == 480 && !o.failed, "the last known before that moment");
        Tests.Is(past.At(9999, o) && o.score == 499900 && o.failed, "the newest");
        Tests.Is(!past.At(1, o), "so long ago that it is not kept");
        past.Clear();
        Tests.Is(!past.At(9999, o), "from the beginning again");
        var r = Beside.Rehearsal(new RunPlayer { id = "a1" });
        var some = new Note[64];
        Tests.Is(r.Line.Start != null && r.Line.Notes(0, 2, some) == 24 && some.Take(24).Select(n => n.end).Distinct().Count() == 4 && r.Line.Reach(out _, out var to, out _, out _) && to == 2, "the rehearsal has all there is");
    }
}
