using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using OneFifteen.Core;
using UnityEngine;

namespace OneFifteen
{
    // What the screens say and in which colour, worked out from the state alone. No game objects in here: pc/paper.sh draws the screens without the game.

    public static class Look
    {
        public static readonly Color Ink = Hex("#f4f4f4"), Muted = Hex("#c4c4c4"), Out = Hex("#9a9a9a"), OutWord = Hex("#a8a8a8"),
            Panel = Hex("#151515"), Card = Hex("#242424"), Raised = Hex("#303030"), Edge = Hex("#4a4a4a"), Track = Hex("#3c3c3c"),
            Good = Hex("#5fd787"), Warn = Hex("#ffa06b"), WarnGround = Hex("#3a2418"), Bad = Hex("#ff8088"), Dark = Hex("#141414");

        public static Color Hex(string s)
        {
            if (s != null && s.Length == 7 && s[0] == '#' && int.TryParse(s.Substring(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var n))
                return new Color((n >> 16) / 255f, (n >> 8 & 255) / 255f, (n & 255) / 255f);
            return new Color(0.53f, 0.53f, 0.53f);
        }
        public static string Hex(Color c) => "#" + Byte(c.r) + Byte(c.g) + Byte(c.b);
        static string Byte(float v) => ((int)(v * 255 + 0.5f)).ToString("x2");
        public static float Light(Color c) => 0.299f * c.r + 0.587f * c.g + 0.114f * c.b;
        public static Color White(Color c, float t) => Color.Lerp(c, Color.white, t);

        /// <summary>Whether two teams could be taken for each other: the distance in CIELAB, as the site has it.</summary>
        public static bool Alike(Color a, Color b)
        {
            Vector3 A = Lab(a), B = Lab(b);
            return Math.Sqrt((A.x - B.x) * (A.x - B.x) + (A.y - B.y) * (A.y - B.y) + (A.z - B.z) * (A.z - B.z)) < 40;
        }
        static Vector3 Lab(Color c)
        {
            double L(float v) => v <= 0.04045f ? v / 12.92 : Math.Pow((v + 0.055) / 1.055, 2.4);
            double F(double t) => t > 0.008856 ? Math.Pow(t, 1 / 3.0) : 7.787 * t + 16 / 116.0;
            double r = L(c.r), g = L(c.g), b = L(c.b), x = F((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = F(0.2126 * r + 0.7152 * g + 0.0722 * b), z = F((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
            return new Vector3((float)(116 * y - 16), (float)(500 * (x - y)), (float)(200 * (y - z)));
        }
    }

    /// <summary>One team as it is drawn. The first one's note points down, the second one's up.</summary>
    public sealed class Side
    {
        public readonly Team Team;
        public readonly bool First;
        /// <summary>The team's colour, its thin pale edge, its dark foot, what is written on it, its name on black, and a thin line of it.</summary>
        public readonly Color Fill, Edge, Foot, On, Name, Line;

        Side(Team team, Color c, bool first)
        {
            Team = team; First = first;
            Fill = c;
            Edge = Look.White(c, 0.3f);
            Foot = Color.Lerp(c, Color.black, 0.45f);
            On = Look.Light(c) > 0.55f ? Look.Dark : Color.white;
            Line = Look.Light(c) < 0.3f ? Look.White(c, 0.12f) : c;
            Color.RGBToHSV(c, out var h, out var s, out var v);
            Name = Color.HSVToRGB(h, Mathf.Min(s, 0.65f), Mathf.Max(v, 0.9f));
        }

        /// <summary>Your own team, with no match to be in.</summary>
        public static Side Alone(You y) => new Side(new Team { name = y.teamName }, Look.Hex(y.teamColor), true);

        public static Side[] Of(Match m) => Of(m.teams);
        public static Side[] Of(List<Team> t)
        {
            Color a = Look.Hex(t[0].color), b = Look.Hex(t[1].color);
            if (Look.Alike(a, b)) b = Look.Hex(t[1].color2);
            if (Look.Alike(a, b)) b = Look.Light(a) > 0.6f ? Look.Hex("#4db8ff") : Look.Hex("#f5f5f5");
            return new[] { new Side(t[0], a, true), new Side(t[1], b, false) };
        }
    }

    /// <summary>One line of words, which may begin with a team's name in its own colour.</summary>
    public struct Line
    {
        public Side Who;
        public string Text;
        public Line(string text) { Who = null; Text = text; }
        public Line(Side who, string text) { Who = who; Text = text; }
        public override string ToString() => Who == null ? Text : Who.Team.name + " " + Text;
    }

    /// <summary>What the centre screen shows. From Out on it is a match, the player's own or the one that is open.</summary>
    public enum Scene { Code, Asked, Connecting, TooOld, Other, NoMatch, Typing, Trust, Opening, Gone, Home, Tournament, Watching, Out, Run, Pool, Between, Over }

    /// <summary>Everything the screens show. Made from the session, or by a test.</summary>
    public sealed class View
    {
        public bool linked, connected, steppedOut;
        public string tooOld, code, askedBy;
        /// <summary>The map whose result has just come in, for as long as it is worth showing.</summary>
        public string news;
        public State state;

        // ---- since 3
        /// <summary>The site in use, what it says of itself (null: an older server), and all there are.</summary>
        public string host = "bs.treyo.dev";
        public Site site;
        public List<string> sites = new List<string>();
        /// <summary>The site that is being forgotten.</summary>
        public string removing;
        /// <summary>A run of ours is on: nothing else opens.</summary>
        public bool busy;
        public Open open = new Open();
        public Page page;
        public WatchNow watch;
        public bool sound, acting;
        public string actError;
        /// <summary>Whether the player's logs are sent: "on", "off", "ask" (never answered), or null: this site takes none.</summary>
        public string logs;
        /// <summary>Whether the others are shown beside the player while they play: "off", "scores", "lanes", or null: this site cannot.</summary>
        public string beside;
        /// <summary>The game's own player options are on the left.</summary>
        public bool setup;
        /// <summary>Whether this mod updates itself: "on", "off", "ask" (never answered), or null: it cannot.</summary>
        public string updates;
        /// <summary>This one, a newer one there is, and the one the next start will have.</summary>
        public string version = "", newest, ready;
        /// <summary>"now": the newer one is being fetched. "failed": it was asked for and did not come.</summary>
        public string updating;
        public bool CanUpdate => updates != null && newest != null && ready == null && updating != "now" && !busy;
        /// <summary>The question is on the left: asked for, or once by itself.</summary>
        public bool AskLogs => logs != null && (open.log || (logs == "ask" && linked && tooOld == null && state?.you != null && !busy && !open.sites));

        /// <summary>The same for updates. One question at a time: after that about the logs.</summary>
        public bool AskUpdates => updates != null && !AskLogs && (open.update || (updates == "ask" && linked && tooOld == null && state?.you != null && !busy && !open.sites));

        public bool Has(string what) => site?.can != null && site.can.Contains(what);
        /// <summary>Older servers get the screens they know: nothing about sites, unless there is more than ours.</summary>
        public bool HasSites => site != null || host != "bs.treyo.dev" || sites.Count > 1;
        /// <summary>Something else than the player's own match is open.</summary>
        public bool Away => open.path.Count > 0;
        public Page Opened => Away ? page : null;
        /// <summary>What an organiser may press in the match that is open, or a captain in their own when it is their turn.</summary>
        public Manage Manage => !Has("manage") ? null : Away ? (page?.match != null ? page.manage : null) : !busy && state?.active == true ? state.manage : null;
        string At => Away ? Open.For(page) : Open.For(state?.manage, state?.run);
        public bool CanLook => linked && tooOld == null && Has("look") && !busy && !Away;
        /// <summary>The game's player options can be changed: in the player's own match, or with none, and for as long as no song has begun.</summary>
        public bool CanSetup => !Away && !open.sites && (Scene == Scene.NoMatch || Scene >= Scene.Out);
        /// <summary>The player in the run that waits for its players, with the map there: Ready can be pressed, or taken back. Null: it cannot.</summary>
        public RunPlayer Readying => Away || !Has("ready") || Scene != Scene.Run || !Run.mine || Run.phase != "loading" ? null : Run.players.FirstOrDefault(p => p.id == You && p.state == "loaded" && p.readied != null);
        public bool CanWatch => Opened?.match != null && Has("watch") && !busy && page.run?.phase == "playing";

        /// <summary>The map that is over and would be watched: the one pointed out, else the last one. An organiser's buttons are for the next, so for them only one pointed out.</summary>
        public MatchMap Play
        {
            get
            {
                if (Opened?.match == null || busy || Now != null) return null;
                bool has(MatchMap m) => m?.plays?.Count > 0 && m.matchMapId != null;
                if (Map(open.map) is MatchMap own && open.mapFor == At && has(own)) return own;
                return Manage == null && has(Last) ? Last : null;
            }
        }

        /// <summary>
        /// The map an organiser's buttons go for: the one chosen, for as long as it has any and nothing else has happened, else the one that is
        /// waited for or next. While a map is on, only that one, for no other is on screen, and only when chosen: the players come first then.
        /// </summary>
        public MatchMap Chosen
        {
            get
            {
                if (Manage == null) return null;
                bool offered(MatchMap m) => m != null && Manage.can.Any(c => c.mapId == m.id);
                if (Map(open.map) is MatchMap own && open.mapFor == At && offered(own) && (Now == null || Now == own)) return own;
                if (Now != null) return null;
                return new[] { Map(Match.turn?.waitingForMapId), Next }.FirstOrDefault(offered);
            }
        }
        /// <summary>The press that is asked about, as the page has it now: who is late, for one, may have changed since. Null when it is not there any more.</summary>
        public Can Asked => open.sure == null || Manage == null || Manage.after != open.after ? null
            : Manage.can.FirstOrDefault(c => c.action == open.sure.action && c.mapId == open.sure.mapId && c.runId == open.sure.runId);

        State other;
        Page otherOf;
        /// <summary>The match that is open as if it were the player's own, so that the same screens show it.</summary>
        State Shown
        {
            get
            {
                if (!Away) return state;
                if (page?.match == null) return null;
                if (otherOf == page) return other;
                otherOf = page;
                var on = page.run != null && page.run.phase != "done" && page.run.phase != "stopped";
                return other = new State { active = true, @event = page.tournament, match = page.match, run = on ? page.run : null, you = new You { name = state?.you?.name } };
            }
        }
        public Match Match => Shown?.match;
        public Run Run => Shown?.run;
        public string Event => Away ? page?.tournament?.name : state?.@event?.name;
        /// <summary>The player and their team, in their own match only.</summary>
        public string You => Shown?.you?.id;
        public string Mine => Shown?.you?.teamId;

        public Scene Scene
        {
            get
            {
                if (open.trust != null) return Scene.Trust;
                if (open.typed != null) return Scene.Typing;
                var s = Story;
                // an organiser needs the maps to press
                return s == Scene.Between && Manage != null ? Scene.Pool : s;
            }
        }

        /// <summary>What is going on.</summary>
        public Scene Story
        {
            get
            {
                if (tooOld != null) return Scene.TooOld;
                if (!linked) return askedBy != null ? Scene.Asked : code != null ? Scene.Code : Scene.Connecting;
                if (Away)
                {
                    if (page == null) return Scene.Opening;
                    if (page.page == "home") return Scene.Home;
                    if (page.page == "tournament" && page.tournament != null) return Scene.Tournament;
                    if (page.match == null || page.match.teams.Count < 2) return Scene.Gone;
                    if (open.watching) return Scene.Watching;
                }
                else
                {
                    if (state == null) return Scene.Connecting;
                    if (!state.active) return Scene.Other;
                }
                var m = Match;
                if (m == null || m.teams == null || m.teams.Count < 2) return Scene.NoMatch;
                if (Now != null) return steppedOut && !Away ? Scene.Out : Scene.Run;
                if (m.state == "COMPLETE") return Scene.Over;
                if (Map(News) != null) return Scene.Between;
                if (m.state == "SETUP" || (m.turn != null && Map(m.turn.waitingForMapId) == null)) return Scene.Pool;
                return Last != null || Next != null ? Scene.Between : Scene.Pool;
            }
        }

        /// <summary>Of the player's own match only. Matches of one tournament have the same maps.</summary>
        string News => Away ? null : news;
        public MatchMap Map(string id) => id == null ? null : Match?.maps.FirstOrDefault(m => m.id == id);
        public static bool Done(MatchMap m) => m.winnerId != null || m.played;
        /// <summary>The map of the run that is on.</summary>
        public MatchMap Now => Run == null ? null : Map(Run.mapId);
        public MatchMap Last => Map(News) ?? Match.maps.Where(m => Done(m) && m.order != null).OrderByDescending(m => m.order).FirstOrDefault();
        public MatchMap Next => (Map(Match.turn?.waitingForMapId) is MatchMap w && !Done(w) ? w : null) ?? Match.maps.Where(m => !Done(m) && m.order != null).OrderBy(m => m.order).FirstOrDefault();
        /// <summary>Watching goes on changing in the same objects: that is never the same.</summary>
        public bool Same(View v) => v != null && v.state == state && v.linked == linked && v.connected == connected && v.steppedOut == steppedOut && v.tooOld == tooOld && v.code == code && v.askedBy == askedBy && v.news == news
            && v.host == host && v.site == site && v.sites.SequenceEqual(sites) && v.removing == removing && v.busy == busy && v.open == open && v.page == page && watch == null && v.watch == null && v.sound == sound && v.acting == acting && v.actError == actError && v.logs == logs && v.updates == updates && v.version == version && v.newest == newest && v.ready == ready && v.updating == updating && v.beside == beside && v.setup == setup;
    }

    /// <summary>Notices a map's result when it comes in. What was known before the first state is no news.</summary>
    public sealed class News
    {
        string match;
        Dictionary<string, string> known;
        State seen;

        /// <summary>The map that has just been won or drawn, or null.</summary>
        public string Hear(State s)
        {
            if (s == seen || s?.match == null) return null;
            seen = s;
            var now = s.match.maps.ToDictionary(m => m.id, m => View.Done(m) ? m.winnerId ?? "" : null);
            var before = match == s.match.id ? known : null;
            match = s.match.id;
            known = now;
            if (before == null) return null;
            return s.match.maps.Where(m => now[m.id] != null && !(before.TryGetValue(m.id, out var b) && b == now[m.id])).OrderByDescending(m => m.order ?? 0).FirstOrDefault()?.id;
        }
    }

    public static class Words
    {
        /// <summary>The plain difficulty: the mapper's own name for it is too long here, and has signs the game's letters lack.</summary>
        public static string Difficulty(MatchMap m) => m.difficulty == "ExpertPlus" ? "Expert+" : m.difficulty ?? "";
        public static string Length(double seconds) => (int)seconds / 60 + ":" + ((int)seconds % 60).ToString("00");
        public static string Facts(MatchMap m) => string.Join("   ", new[] { Difficulty(m), m.category, Length(m.duration) }.Where(s => !string.IsNullOrWhiteSpace(s)));
        public static string Percent(double accuracy, string sign = "%") => (accuracy * 100).ToString("0.00", CultureInfo.InvariantCulture) + sign;

        public static Line Status(View v, Side[] sides, DateTime now)
        {
            var m = v.Match;
            Side who(string id) => sides.FirstOrDefault(s => s.Team.id == id);
            switch (v.Story)
            {
                case Scene.Out: return new Line("Waiting for you");
                case Scene.Run: return new Line(Waiting(v.Run, v.You));
                case Scene.Over: return who(m.winnerId) is Side w ? new Line(w, "won the match") : new Line("Match over");
                case Scene.Between:
                    var last = v.Last;
                    // where only the pool is on screen, the map has to be named
                    if (last == null) return new Line(v.Scene == Scene.Pool && v.Next != null ? "Next: " + v.Next.name : "Next");
                    return who(last.winnerId) is Side won ? new Line(won, "won map " + last.order) : new Line("Map " + last.order + " drawn");
                default:
                    if (m.state == "SETUP") return new Line(m.scheduledAt is long at ? "Starts " + Time(at, now) : "Not started");
                    return m.turn != null && who(m.turn.teamId) is Side t ? new Line(t, Step(m.turn)) : new Line("");
            }
        }

        public static string Step(Turn t) => t.action == "BAN" ? "to ban" : "to pick";

        /// <summary>What stands before a match in a list.</summary>
        public static string When(Card c, DateTime now, out Color tint)
        {
            tint = c.live ? Look.Good : c.state == "COMPLETE" ? Look.Muted : Look.Ink;
            if (c.live) return "Live";
            if (c.state == "COMPLETE") return "Over";
            if (c.state != "SETUP") return "Now";
            return c.scheduledAt is long at ? Time(at, now) : "Not started";
        }

        public static string Matches(Tournament t, out Color tint)
        {
            tint = t.live > 0 ? Look.Good : Look.Muted;
            return t.live > 0 ? t.live + " live" : t.matches == 0 ? "No matches" : t.matches == 1 ? "1 match" : t.matches + " matches";
        }

        /// <summary>How many of those who are waited for are ready.</summary>
        public static string Ready(Run run)
        {
            var all = run.players.Where(p => p.waived != true).ToList();
            return all.Count(p => Player(p, out _) == "Ready") + " of " + all.Count + " ready";
        }

        static string Time(long at, DateTime now)
        {
            var t = DateTimeOffset.FromUnixTimeMilliseconds(at).ToLocalTime().DateTime;
            return t.ToString(t.Date == now.Date ? "h:mm tt" : "MMM d, h:mm tt", CultureInfo.InvariantCulture);
        }

        public static string Waiting(Run run, string you)
        {
            if (run.phase == "playing") return "Playing now";
            // an older server does not say who is no longer waited for, only that nobody is
            if (run.waitingFor == null && run.players.All(p => p.waived == null)) return "Starting";
            var late = run.players.Where(p => p.waived != true && (!p.online || !(p.state == "ready" || (run.phase == "loading" && p.state == "loaded" && p.readied != false)))).ToList();
            if (late.Count == 0) return run.phase == "loading" ? "Everyone ready" : "Starting";
            // their own game is still settling: nothing they could do about it
            if (run.phase == "entering" && late.Count == 1 && late[0].id == you && late[0].online) return "Getting ready";
            if (late.Count > 2) return "Waiting for " + late.Count + " players";
            return "Waiting for " + string.Join(" and ", late.OrderBy(p => p.id != you).Select(p => p.id == you ? "you" : p.name));
        }

        public static string Player(RunPlayer p, out Color c)
        {
            c = Look.Ink;
            if (p.state == "failed") { c = Look.Bad; return "No map"; }
            // done is done, whether the game is still there or not
            if (p.state == "finished") return "Done";
            if (!p.online || p.state == "lost") { c = Look.Warn; return "Offline"; }
            switch (p.state)
            {
                case "downloading": return p.percent != null ? p.percent + "%" : "Loading";
                case "loaded" when p.readied == false: return "Loaded";
                case "loaded": case "ready": c = Look.Good; return "Ready";
                case "playing": return "Playing";
                case "left": return "Left";
                default: return "Loading";
            }
        }

        /// <summary>What became of a map: "Maroon won", or "Won" where the name does not fit.</summary>
        public static Line Map(MatchMap m, Side[] sides, out string alone)
        {
            alone = null;
            Side by = sides.FirstOrDefault(s => s.Team.id == m.teamId), won = sides.FirstOrDefault(s => s.Team.id == m.winnerId);
            if (won != null) { alone = "Won"; return new Line(won, "won"); }
            if (m.played) return new Line("Drawn");
            if (m.status == "tiebreaker") return new Line("Tiebreaker");
            if (by != null && m.status == "picked") { alone = "Pick"; return new Line(by, "pick"); }
            if (by != null && m.status == "banned") { alone = "Ban"; return new Line(by, "ban"); }
            return new Line(m.status == "picked" ? "Pick" : m.status == "banned" ? "Ban" : "Open");
        }

        /// <summary>
        /// Other people's words made fit to show: what the game has no letter for is left out, so that no empty box stands there. Fancy letters
        /// made of mathematical signs, which names are fond of, become the plain ones they stand for.
        /// </summary>
        public static string Clean(string s, Func<char, bool> has)
        {
            if (string.IsNullOrEmpty(s)) return "";
            try { s = s.Normalize(); } catch (ArgumentException) { } // half a sign in it: taken as it is
            var t = new StringBuilder(s.Length);
            // two spaces with nothing left between them become one
            var gap = false;
            for (var i = 0; i < s.Length; i++)
            {
                var c = s[i];
                if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
                {
                    var n = char.ConvertToUtf32(c, s[++i]);
                    if (n >= 0x1D400 && n < 0x1D6A4) t.Append("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[(n - 0x1D400) % 52]);
                    else if (n >= 0x1D7CE && n < 0x1D800) t.Append((char)('0' + (n - 0x1D7CE) % 10));
                    else gap = true;
                    continue;
                }
                if (char.IsWhiteSpace(c)) { if (!(gap && t.Length > 0 && t[t.Length - 1] == ' ')) t.Append(' '); gap = false; }
                else if (!char.IsControl(c) && char.GetUnicodeCategory(c) != UnicodeCategory.Format && has(c)) { t.Append(c); gap = false; }
                else gap = true;
            }
            var clean = t.ToString().Trim();
            return clean == "" && s.Trim() != "" ? "?" : clean;
        }

        /// <summary>What stands for someone without a picture: the first letter or number of their name. Nothing when it has none.</summary>
        public static string Initial(string name, Func<char, bool> has)
        {
            foreach (var c in Clean(name, has))
            {
                if (c >= 'a' && c <= 'z') return ((char)(c - 32)).ToString();
                if (c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 0xC0 && !(c >= 0x2000 && c < 0x3040)) return c.ToString();
            }
            return "";
        }
    }
}
