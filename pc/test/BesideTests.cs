using System;
using System.Collections.Generic;
using System.Linq;
using OneFifteen.Core;

/// <summary>Who is where beside a player, who leads, and the player's own numbers of a moment that has gone by.</summary>
static class BesideTests
{
    static WatchPlayer P(string team, int score, bool failed = false, bool waiting = false) => new WatchPlayer { teamId = team, score = score, failed = failed, waiting = waiting };
    static string Ranks(params WatchPlayer[] all) => string.Join(" ", all.Select((p, i) => Standing.Rank(all, i, Deciding.Scores)));
    static string Spots(string you, params string[] run) => string.Join(" ", Beside.Spots(run.Select(r => new RunPlayer { id = r, teamId = r.Substring(0, 1) }), you).Select(s => s.who.id + s.at));

    public static void Run()
    {
        Tests.Is(Ranks(P("a", 10), P("a", 30), P("b", 20), P("b", 5)) == "3 1 2 4", "by score");
        Tests.Is(Ranks(P("a", 10), P("b", 10), P("b", 5)) == "1 1 3", "the same score is the same place");
        Tests.Is(Ranks(P("a", 10), P("b", 90, waiting: true), P("b", 5)) == "1 0 2", "who is not known has none and takes none");
        Tests.Is(Ranks(P("a", 10), P("b", 0, waiting: true)) == "0 0", "alone is not first");
        Tests.Is(Ranks(P("a", 100, true), P("b", 60)) == "2 1", "No Fail halves it");
        Tests.Is(string.Join(" ", new[] { Beside.Shown.Off, Beside.Shown.Scores, Beside.Shown.Lanes }.Select(s => Beside.Word(s) + ">" + Beside.Word(Beside.Next(s)))) == "off>scores scores>lanes lanes>off", "the button goes off, scores, lanes, off");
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
        Tests.Is(Standing.Lead(new[] { P("a", 10), P("a", 30), P("b", 20), P("b", 5) }, "a", "b", Deciding.Scores) == 15 && Standing.Lead(new[] { P("a", 10), P("b", 10) }, "a", "b", Deciding.Scores) == 0, "ahead, and level");
        Tests.Is(Standing.Lead(new[] { P("a", 10), P("b", 25) }, "a", "b", Deciding.Scores) == -15 && Standing.Lead(new[] { P("a", 10), P("b", 25, waiting: true) }, "a", "b", Deciding.Scores) == null && Standing.Lead(new[] { P("a", 10) }, "a", "b", Deciding.Scores) == null, "behind, not known, nobody there");
        // the numbers of a real match, whose fails count in full: "Count down 321". By score with fails halved the first team would be 551,968 ahead, and it lost
        Match Real(string mode, bool full, double? perfect) => new Match { scoring = new Scoring { mode = mode, doubleFails = full, padding = 0.03, slope = 80, perfectPoints = 10 }, maps = new List<MatchMap> { new MatchMap { id = "m", perfectAcc = perfect }, new MatchMap { id = "other", perfectAcc = 0.5 } } };
        WatchPlayer R(string team, int score, double accuracy, bool failed = false) => new WatchPlayer { teamId = team, score = score, accuracy = accuracy, failed = failed };
        var map = new[] { R("a", 912784, 0.6522518, true), R("a", 1315894, 0.9403038), R("b", 1184460, 0.8463844, true), R("b", 1256176, 0.8976308, true) };
        string Leads(WatchPlayer[] all, Match m) { var by = Deciding.Of(m, "m"); var n = Standing.Lead(all, "a", "b", by); return n + " " + Standing.Ahead(n.Value, by); }
        Tests.Is(Leads(map, null) == "551968 551,968", "an older server: scores, fails halved");
        Tests.Is(Leads(map, Real("ACCURACY", true, null)) == "-211958 211,958", "fails in full");
        Tests.Is(Leads(map, Real("MATCH_POINTS", true, 0.9741418)) == "-60 0.60 pts", "match points: " + Leads(map, Real("MATCH_POINTS", true, 0.9741418)));
        Tests.Is(Standing.Lead(map, "a", "b", Deciding.Of(Real("MATCH_POINTS", true, null), "m")) < 0 && Standing.Lead(map, "a", "b", Deciding.Of(Real("MATCH_POINTS", false, 0.9741418), "m")) > 0, "without a perfect accuracy the same leads; with fails halved the other");
        Tests.Is(string.Join(" ", map.Select((p, i) => Standing.Rank(map, i, Deciding.Of(Real("MATCH_POINTS", true, null), "m")))) == "4 1 3 2", "places with fails in full");
        var top = new[] { R("a", 930, 0.93), R("a", 930, 0.93), R("b", 990, 0.99), R("b", 865, 0.865) };
        Tests.Is(Leads(top, null) == "5 5" && Leads(top, Real("MATCH_POINTS", true, 0.98)) == "-55 0.55 pts", "more score and still behind: " + Leads(top, Real("MATCH_POINTS", true, 0.98)));
        Tests.Is(Leads(new[] { R("a", 9, 0.9), R("b", 9, 0.9) }, Real("MATCH_POINTS", true, 0.98)) == "0 0.00 pts" && Leads(new[] { R("a", 9, 0.90001), R("b", 9, 0.9) }, Real("MATCH_POINTS", true, 0.98)) == "1 0.01 pts", "level only when level");
        Tests.Is(new[] { 0, -1.0, double.NaN }.All(x => { var m = Real("MATCH_POINTS", true, 0.98); m.scoring.padding = x; return !Deciding.Of(m, "m").Points; }) && !Deciding.Of(Real("SOMETHING", true, 0.98), "m").Points, "a curve that is none: by score");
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
        // everybody's scores of one moment
        double none = double.NaN;
        string Steps(params (double own, double[] others)[] all) { var g = new Beside.Together(); return string.Join(" ", all.Select(a => (g.Step(a.own, a.others) ? "" : "=") + g.At)); }
        Tests.Is(Beside.Together.Slot(0.3) == 3 && Beside.Together.Slot(1.1) == 11 && Beside.Together.Slot(0.299) == 2 && Beside.Together.Slot(-0.05) == -1, "moments");
        Tests.Is(Steps((5.0, new[] { 4.9, 4.8 }), (5.1, new[] { 4.9, 4.9 }), (5.2, new[] { 5.0, 4.9 })) == "48 49 =49", "the newest that everybody's are known of");
        Tests.Is(Steps((5.0, new[] { 4.8, 3.6 }), (5.2, new[] { 5.0, 3.6 }), (5.3, new[] { 5.1, 4.9 }), (5.4, new[] { 5.2, 5.2 })) == "36 50 =50 52", "who is far behind is not waited for, and it never goes back");
        Tests.Is(Steps((5.0, new[] { none, none }), (5.1, new[] { none, 4.9 }), (none, new[] { 9.0 })) == "50 =50 =50", "nobody known");
        var tg = new Beside.Together();
        tg.Step(5, new[] { 4.9 });
        Tests.Is(tg.Has(4.9, true) && !tg.Has(4.8, true) && tg.Has(3, false) && !tg.Has(none, false), "whose are known, and who has ended");
        var fast = new Beside.Past();
        Tests.Is(double.IsNaN(fast.Newest), "none told yet");
        for (var i = 0; i < 100; i++) fast.Add(i * 0.1 + 0.007, i, 100, 0, false);
        var same = true;
        for (var i = 0; i < 100; i++) same &= fast.At(Beside.Together.End(i), o) && o.score == i;
        Tests.Is(same && Beside.Together.Slot(fast.Newest) == 99, "each moment gives what was told in it");
        var late = new Beside.Late();
        Tests.Is(late.Tell() == "never shown", "nothing to tell of");
        for (var i = 0; i < 200; i++) { late.Known(i, i * 100); late.Known(i, i * 100 + 50); if (i >= 2) late.Showed(i - 1, (i - 1) * 100 + (i % 10 == 0 ? 155 : 95)); }
        late.Showed(3, 99999);
        Tests.Is(late.Tell() == "shown 198 times, half within 100 ms, 95 of 100 within 160 ms", "how late: " + late.Tell());
        var r = Beside.Rehearsal(new RunPlayer { id = "a1" });
        var some = new Note[64];
        Tests.Is(r.Line.Start != null && r.Line.Notes(0, 2, some) == 24 && some.Take(24).Select(n => n.end).Distinct().Count() == 4 && r.Line.Reach(out _, out var to, out _, out _) && to == 2, "the rehearsal has all there is");
    }
}
