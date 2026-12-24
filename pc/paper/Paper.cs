using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using OneFifteen.Core;
using UnityEngine;

namespace OneFifteen
{
    // The same parts as Game/Parts.cs, drawing SVG: the screens as the game shows them, near enough to see what is cut off or on top of what.

    public abstract class Part
    {
        protected float X, Y, W, H;
        protected Part(Group g) { g?.Inside.Add(this); }
        public bool On { get; set; } = true;
        protected void Put(float x, float y, float w, float h) { X = x; Y = y; W = w; H = h; }
        internal abstract void Draw(StringBuilder to);
        /// <summary>What it is, for the tables in design/NOTES.md. Null: not worth a line.</summary>
        internal abstract string Tell();
        internal string Where(float x, float y) => N(x + X) + ", " + N(y + Y) + " | " + N(W) + " x " + N(H);
        protected static string N(float v) => v.ToString("0.###", CultureInfo.InvariantCulture);
    }

    public sealed class Group : Part
    {
        internal readonly List<Part> Inside = new List<Part>();
        readonly float scale = 1;
        public Group(float x, float y, float scale) : base(null) { Put(x, y, 0, 0); this.scale = scale; }
        public Group(Group parent, float x = 0, float y = 0) : base(parent) { Put(x, y, 0, 0); }
        public void At(float x, float y) => Put(x, y, 0, 0);
        internal override void Draw(StringBuilder to)
        {
            to.Append("<g transform=\"translate(" + N(X) + " " + N(Y) + ") scale(" + N(scale) + ")\">");
            float x = atX, y = atY;
            // the screens themselves begin at 0, 0: their tables are in their own units, before the side ones are made smaller
            if (scale != 1 || Paper.Screens.ContainsKey(this)) { atX = atY = 0; } else { atX += X; atY += Y; }
            if (Paper.Screens.TryGetValue(this, out var name)) Paper.Table = Paper.Tables[name] = new List<string>();
            foreach (var p in Inside)
            {
                if (!p.On) continue;
                p.Draw(to);
                if (p is Group) continue;
                var what = p.Tell();
                if (what != null) Paper.Table?.Add("| " + what.Replace("@", p.Where(atX, atY)) + " |");
            }
            atX = x; atY = y;
            to.Append("</g>\n");
        }
        static float atX, atY;
        internal override string Tell() => null;
    }

    [Flags] public enum Corners { Top = 1, Bottom = 2, Left = 4, Right = 8, All = 15, Lower = 14, AtLeft = 7 }

    public class Box : Part
    {
        readonly Corners corners;
        public Color Color { get; set; }
        public float Round { get; set; }
        public Box(Group g, float x, float y, float w, float h, Color c, float round = 0, Corners corners = Corners.All) : base(g) { Put(x, y, w, h); Color = c; Round = round; this.corners = corners; }
        public Box(Group g, Corners corners = Corners.All) : this(g, 0, 0, 0, 0, Color.white, 0, corners) { }
        public void At(float x, float y, float w, float h) => Put(x, y, w, h);
        protected string Path()
        {
            float R(Corners a, Corners b) => (corners & a) != 0 && (corners & b) != 0 ? Math.Min(Round, Math.Min(W, H) / 2) : 0;
            float a1 = R(Corners.Top, Corners.Left), b1 = R(Corners.Top, Corners.Right), c1 = R(Corners.Bottom, Corners.Right), d1 = R(Corners.Bottom, Corners.Left);
            string A(float r, float dx, float dy) => "a" + N(r) + " " + N(r) + " 0 0 1 " + N(dx) + " " + N(dy);
            return "M" + N(X + a1) + " " + N(Y) + "H" + N(X + W - b1) + A(b1, b1, b1) + "V" + N(Y + H - c1) + A(c1, -c1, c1) + "H" + N(X + d1) + A(d1, -d1, -d1) + "V" + N(Y + a1) + A(a1, a1, -a1) + "Z";
        }
        internal override string Tell() => Color.a == 0 ? null : "box | @ | " + Look.Hex(Color) + (Color.a < 1 ? " at " + N(Color.a * 100) + "%" : "") + (Round > 0 ? ", corner " + N(Round) : "") + (corners == Corners.All ? "" : ", " + corners);
        internal override void Draw(StringBuilder to) => to.Append("<path d=\"" + Path() + "\" fill=\"" + Look.Hex(Color) + "\" opacity=\"" + N(Color.a) + "\"/>\n");
    }

    public sealed class Art : Box
    {
        internal override string Tell() => "picture | @ | " + name + (Color == Color.white ? "" : " " + Look.Hex(Color)) + (upsideDown ? ", upside down" : "");
        readonly string name;
        readonly bool upsideDown;
        public Art(Group g, string name, float x, float y, float w, float h, Color? c = null, bool upsideDown = false) : base(g, x, y, w, h, c ?? Color.white) { this.name = name; this.upsideDown = upsideDown; }
        static int made;
        internal override void Draw(StringBuilder to)
        {
            var id = "t" + ++made;
            to.Append("<filter id=\"" + id + "\" color-interpolation-filters=\"sRGB\" x=\"0\" y=\"0\" width=\"1\" height=\"1\"><feColorMatrix values=\"" + N(Color.r) + " 0 0 0 0 0 " + N(Color.g) + " 0 0 0 0 0 " + N(Color.b) + " 0 0 0 0 0 1 0\"/></filter>");
            to.Append("<image preserveAspectRatio=\"none\" href=\"" + Paper.Data("Game/art/" + name + ".png") + "\" filter=\"url(#" + id + ")\" width=\"" + N(W) + "\" height=\"" + N(H) + "\" transform=\"translate(" + N(X) + " " + N(upsideDown ? Y + H : Y) + ") scale(1 " + (upsideDown ? -1 : 1) + ")\"/>\n");
        }
    }

    public sealed class Cover : Box
    {
        internal override string Tell() => "cover | @ | the map's cover, corner " + N(Round) + (dark ? ", 28%" : "");
        string hash;
        bool dark;
        static int made;
        public Cover(Group g, float x = 0, float y = 0, float w = 0, float h = 0) : base(g, x, y, w, h, Look.Raised, 1) { }
        public void Show(string hash, bool dark = false) { this.hash = hash; this.dark = dark; }
        internal override void Draw(StringBuilder to)
        {
            base.Draw(to);
            var file = Path_(hash);
            if (!File.Exists(file)) return;
            var id = "c" + ++made;
            to.Append("<clipPath id=\"" + id + "\"><path d=\"" + Path() + "\"/></clipPath><g clip-path=\"url(#" + id + ")\"><path d=\"" + Path() + "\" fill=\"#000\"/><image preserveAspectRatio=\"xMidYMid slice\" opacity=\"" + (dark ? "0.28" : "1") + "\" href=\"" + Paper.Data(file) + "\" x=\"" + N(X) + "\" y=\"" + N(Y) + "\" width=\"" + N(W) + "\" height=\"" + N(H) + "\"/></g>\n");
        }
        static string Path_(string hash) => System.IO.Path.Combine(Paper.Covers, hash ?? "none");
    }

    public sealed class Photo : Box
    {
        internal override string Tell() => "photo | @ | corner " + N(Round);
        string id;
        static int made;
        public Photo(Group g) : base(g) { }
        public void Show(string id) { this.id = id; On = File.Exists(System.IO.Path.Combine(Paper.Covers, "../pictures", id ?? "none")); }
        internal override void Draw(StringBuilder to)
        {
            var file = System.IO.Path.Combine(Paper.Covers, "../pictures", id ?? "none");
            if (!File.Exists(file)) return;
            var clip = "p" + ++made;
            to.Append("<clipPath id=\"" + clip + "\"><path d=\"" + Path() + "\"/></clipPath><image clip-path=\"url(#" + clip + ")\" href=\"" + Paper.Data(file) + "\" x=\"" + N(X) + "\" y=\"" + N(Y) + "\" width=\"" + N(W) + "\" height=\"" + N(H) + "\"/>\n");
        }
    }

    public enum Align { Left, Center, Right }

    public sealed class Label : Part
    {
        internal override string Tell()
        {
            var t = ((line.Who == null ? "" : line.Who.Team.name + " ") + line.Text).Replace("|", "/").Replace("@", "");
            return t.Trim() == "" ? null : "text | @ | \"" + t + "\" " + N(size) + (min > 0 ? " down to " + N(min) : "") + (lines > 1 ? ", " + lines + " lines" : "") + " " + side.ToString().ToLowerInvariant() + " " + Look.Hex(Color);
        }
        readonly Align side;
        float size, min;
        int lines;
        Line line;
        public Color Color { get; set; }
        public float Space { get; set; }
        public Label(Group g, float x, float y, float w, float h, float size, Align side = Align.Left, Color? c = null, float min = 0, int lines = 1) : base(g) { this.side = side; Color = c ?? Look.Ink; At(x, y, w, h, size, min, lines); }
        public Label(Group g, Align side = Align.Left, Color? c = null) : this(g, 0, 0, 1, 1, 4, side, c) { }
        public void At(float x, float y, float w, float h, float size, float min = 0, int lines = 1) { Put(x, y, w, h); this.size = size; this.min = min; this.lines = lines; }
        public string Text { set => line = new Line(value); }
        public Line Line { set => line = value; }
        public static bool Has(char c) => Paper.Letters.ContainsKey(c) || c >= 0x3000 && c < 0xA000;
        public static string Initial(string name) => Words.Initial(name, Has);
        public static float Width(string s, float size) => Words.Clean(s, Has).Sum(c => Paper.Letters.TryGetValue(c, out var w) ? w : 1) * size;

        internal override void Draw(StringBuilder to)
        {
            var name = line.Who == null ? "" : Words.Clean(line.Who.Team.name, Has) + " ";
            var all = name + Words.Clean(line.Text, Has);
            if (all.Trim() == "") return;
            var fs = size;
            List<string> rows;
            while (true)
            {
                rows = Rows(all, fs);
                if (rows.Count <= lines && rows.All(r => Width(r, fs) + Space / 100 * fs * r.Length <= W + 0.01f)) break;
                if (min > 0 && fs > min) { fs = Math.Max(min, fs - 0.05f); continue; }
                rows = rows.Take(lines).ToList();
                var end = rows[rows.Count - 1] + (rows.Count < Rows(all, fs).Count ? " " : "");
                while (end.Length > 0 && Width(end + "…", fs) > W) end = end.Substring(0, end.Length - 1);
                rows[rows.Count - 1] = end + "…";
                Paper.Cut.Add(all + " (" + N(fs) + ")");
                break;
            }
            if (fs < 3.5f) Paper.Wrong.Add("too small: " + all + " " + N(fs));
            for (var i = 0; i < rows.Count; i++)
            {
                var y = lines > 1 ? Y + size * (0.92f + 0.64f) / 2 + i * fs * 0.92f - (size - fs) * 0.96f : Y + H / 2 + fs * 0.32f;
                var x = side == Align.Left ? X : side == Align.Right ? X + W : X + W / 2;
                var t = Escape(rows[i]);
                if (i == 0 && name != "" && rows[0].StartsWith(name)) t = "<tspan fill=\"" + Look.Hex(line.Who.Name) + "\">" + Escape(name) + "</tspan>" + Escape(rows[0].Substring(name.Length));
                to.Append("<text xml:space=\"preserve\" x=\"" + N(x) + "\" y=\"" + N(y) + "\" font-family=\"Teko, Noto Sans CJK JP\" font-weight=\"500\" font-size=\"" + N(fs) + "\" letter-spacing=\"" + N(Space / 100 * fs) + "\" text-anchor=\"" + (side == Align.Left ? "start" : side == Align.Right ? "end" : "middle") + "\" fill=\"" + Look.Hex(Color) + "\">" + t + "</text>\n");
            }
        }
        List<string> Rows(string s, float fs)
        {
            if (lines == 1) return new List<string> { s };
            var rows = new List<string>();
            var row = "";
            foreach (var word in s.Split(' '))
            {
                var more = row == "" ? word : row + " " + word;
                if (row == "" || Width(more, fs) <= W) { row = more; continue; }
                rows.Add(row);
                row = word;
            }
            rows.Add(row);
            return rows;
        }
        internal static string Escape(string s) => s.Replace("&", "&amp;").Replace("<", "&lt;");
    }

    public sealed class Push : Part
    {
        internal override string Tell() => "button | @ | the game's " + (main ? "blue" : "plain") + " button \"" + Text + "\"" + (Enabled ? "" : ", off");
        readonly bool main;
        public string Text { get; set; }
        public bool Enabled { get; set; } = true;
        public Push(Group g, string words, float x, float y, float w, float h, bool main, Action pressed) : base(g) { Put(x, y, w, h); Text = words; this.main = main; }
        public void At(float x, float y, float w, float h) => Put(x, y, w, h);
        public static float Size(string words, float w) => Mathf.Clamp((w - 5) / Mathf.Max(0.1f, Label.Width(words.ToUpperInvariant(), 1)), 3.5f, 5.2f);
        internal override void Draw(StringBuilder to)
        {
            var fs = Size(Text, W);
            if (Label.Width(Text.ToUpperInvariant(), fs) > W - 4) Paper.Wrong.Add("a button's words are too long: " + Text);
            to.Append("<g opacity=\"" + (Enabled ? "1" : "0.4") + "\" transform=\"translate(" + N(X + W / 2) + " " + N(Y + H / 2) + ") skewX(-10)\"><rect x=\"" + N(-W / 2) + "\" y=\"" + N(-H / 2) + "\" width=\"" + N(W) + "\" height=\"" + N(H) + "\" rx=\"1.5\" fill=\"" + (main ? "#0f62e6" : "#3c3c3c") + "\"/><text y=\"" + N(fs * 0.32f) + "\" font-family=\"Teko, Noto Sans CJK JP\" font-weight=\"500\" font-size=\"" + N(fs) + "\" text-anchor=\"middle\" fill=\"#fff\">" + Label.Escape(Words.Clean(Text, Label.Has).ToUpperInvariant()) + "</text></g>\n");
        }
    }

    public sealed class Touch : Part
    {
        internal override string Tell() => "touch | @ | pressed here; white at 14% while pointed at, corner " + N(round);
        readonly float round;
        public Touch(Group g, float round, Action pressed) : base(g) { this.round = round; }
        public void At(float x, float y, float w, float h) => Put(x, y, w, h);
        internal override void Draw(StringBuilder to)
        {
            if (++Paper.Touches == Paper.Pointed) to.Append("<rect x=\"" + N(X) + "\" y=\"" + N(Y) + "\" width=\"" + N(W) + "\" height=\"" + N(H) + "\" rx=\"" + N(round) + "\" fill=\"#fff\" opacity=\"0.14\"/>\n");
        }
    }

    sealed class NoDesk : IDesk { public void Look(Seen how) { } public void Look(int who) { } public void Hold() { } public void Wind(double by) { } public void Leave() { } }

    sealed class Nobody : IRoom
    {
        public void Back() { } public void GoIn() { } public void Take() { } public void Unlink() { } public void ReadyUp(bool on) { } public void Setup() { }
        public void Home() { } public void Tournament(string id) { } public void Match(string id) { } public void Scroll(int first) { }
        public void Watch() { } public void Sound() { } public void Inside() { }
        public void Choose(string map) { } public void Press(Can what) { } public void Yes() { } public void No() { }
        public void ShowSites(bool on) { } public void ScrollSites(int first) { } public void Use(string host) { } public void AskRemove(string host) { } public void Remove() { }
        public void StartTyping() { } public void Type(string what) { } public void Erase() { } public void Typed() { } public void Trust() { }
        public void AskLogs() { } public void Logs(bool on) { } public void AskUpdates() { } public void Updates(bool on) { } public void UpdateNow() { } public void Beside() { }
    }

    static class Paper
    {
        public static Dictionary<char, float> Letters;
        public static string Covers;
        public static readonly Dictionary<Group, string> Screens = new Dictionary<Group, string>();
        public static readonly Dictionary<string, List<string>> Tables = new Dictionary<string, List<string>>();
        public static List<string> Table;
        public static readonly List<string> Cut = new List<string>(), Wrong = new List<string>();
        static readonly Dictionary<string, string> files = new Dictionary<string, string>();
        public static string Data(string file) => files.TryGetValue(file, out var s) ? s : files[file] = "data:image/" + (File.ReadAllBytes(file)[0] == 0xFF ? "jpeg" : "png") + ";base64," + Convert.ToBase64String(File.ReadAllBytes(file));

#pragma warning disable 649
        sealed class Shown { public string name; public bool sure; public int pointed; public View view; }
        /// <summary>Which of the things that can be pressed is pointed at, counted as they are drawn.</summary>
        public static int Touches, Pointed;

        static int Main(string[] a)
        {
            var bad = Check.All();
            Letters = JsonConvert.DeserializeObject<Dictionary<string, float>>(File.ReadAllText(a[2])).ToDictionary(p => p.Key[0], p => p.Value);
            Covers = Path.Combine(Path.GetDirectoryName(a[0]), "covers");
            Group all = new Group(0, 0, 1), mid = new Group(all, 142, 0), l = new Group(all, 22), r = new Group(all, 302);
            var no = new Nobody();
            // one set of screens for all of them, as in the game: what one leaves behind shows up in the next
            var centre = new CentreScreen(mid, no);
            var lg = new Group(59, 10, 0.75f); l.Inside.Add(lg);
            var rg = new Group(2.5f, 10, 0.75f); r.Inside.Add(rg);
            var left = new LeftScreen(lg, no);
            var right = new RightScreen(rg, no);
            Screens[mid] = "centre"; Screens[lg] = "left"; Screens[rg] = "right";
            var n = 0;
            foreach (var s in Json.Read<List<Shown>>(File.ReadAllText(a[0])))
            {
                centre.Show(s.view); left.Show(s.view); right.Show(s.view); left.Ask(s.sure);
                var to = new StringBuilder("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"77 -3 290 86\" width=\"1740\" height=\"516\"><rect x=\"77\" y=\"-3\" width=\"290\" height=\"86\" fill=\"#000\"/>\n");
                Touches = 0; Pointed = s.pointed;
                all.Draw(to);
                File.WriteAllText(Path.Combine(a[1], (++n).ToString("00") + "-" + s.name + ".svg"), to.Append("</svg>").ToString());
                File.WriteAllText(Path.Combine(a[1], n.ToString("00") + "-" + s.name + ".tables.json"), JsonConvert.SerializeObject(Tables));
                Tables.Clear(); Table = null;
                foreach (var c in Cut) Console.WriteLine(s.name + ": cut: " + c);
                foreach (var c in Wrong) { bad++; Console.WriteLine(s.name + ": " + c); }
                Cut.Clear(); Wrong.Clear();
            }
            // what a viewer in a map has in front of them
            var teams = new Match { teams = { new Team { id = "A", name = "Maroon", color = "#7a0019" }, new Team { id = "B", name = "White", color = "#e8e8e8" } } };
            WatchPlayer Who(string name, string team, double accuracy, int misses, bool failed = false, bool waiting = false) => new WatchPlayer { name = name, teamId = team, accuracy = accuracy, misses = misses, score = 1, failed = failed, waiting = waiting };
            var four = new List<WatchPlayer> { Who("Trey", "A", 0.9512, 0), Who("A Player With A Very Long Name", "A", 1, 112), Who("Kaiden", "B", 0.8034, 1, true), Who("Žofie 音", "B", 0, 0, false, true) };
            var g = new Group(0, 0, 1);
            var desk = new Desk(g, new NoDesk());
            Screens[g] = "desk";
            foreach (var (name, now) in new[] {
                ("desk-past", new HallNow { players = four, song = "A Song With Quite A Long Name To It", seen = Seen.Behind, who = 1, time = 83, length = 215 }),
                ("desk-stopped", new HallNow { players = four.Take(2).ToList(), song = "Song", seen = Seen.All, still = true, time = 0, length = 215 }),
                ("desk-live", new HallNow { players = four, song = "A Song With Quite A Long Name To It And More", seen = Seen.Place, who = 3, live = true }),
                ("desk-waiting", new HallNow { players = four.Take(3).ToList(), song = "Song", seen = Seen.Side, who = 0, live = true, status = "Reconnecting" }) })
            {
                desk.Show(now, Side.Of(teams));
                var to = new StringBuilder("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"-3 -3 166 54\" width=\"1660\" height=\"540\"><rect x=\"-3\" y=\"-3\" width=\"166\" height=\"54\" fill=\"#000\"/>\n");
                Touches = Pointed = 0;
                g.Draw(to);
                File.WriteAllText(Path.Combine(a[1], name + ".svg"), to.Append("</svg>").ToString());
                File.WriteAllText(Path.Combine(a[1], name + ".tables.json"), JsonConvert.SerializeObject(Tables));
                Tables.Clear(); Table = null;
                foreach (var c in Cut) Console.WriteLine(name + ": cut: " + c);
                foreach (var c in Wrong) { bad++; Console.WriteLine(name + ": " + c); }
                Cut.Clear(); Wrong.Clear();
                n++;
            }
            Console.WriteLine(n + " screens, " + bad + " wrong");
            return bad == 0 ? 0 : 1;
        }
    }

    /// <summary>The words and the choice of screen, checked without looking.</summary>
    static class Check
    {
        static int bad;
        static void Is(object got, object want, string what) { if (Equals(got, want)) return; bad++; Console.WriteLine("WRONG " + what + ": " + got + ", not " + want); }

        public static int All()
        {
            Func<char, bool> has = c => c < 0x250 || c == '音';
            Is(Words.Clean("𝕱𝖆𝖓𝖈𝖞 🎉 𝟙𝟝", has), "Fancy 15", "fancy letters");
            Is(Words.Clean("🎉", has), "?", "nothing left");
            Is(Words.Clean("Žofie 音\u200B\n", has), "Žofie 音", "other letters");
            Is(Words.Clean("\uD83C", has), "?", "half a sign");
            Is(Words.Clean(null, has), "", "no name");
            Is(Words.Initial("trey", has), "T", "an initial"); Is(Words.Initial("<b> 7up", has), "B", "an initial after signs"); Is(Words.Initial("_- 音", has), "音", "another letter");
            Is(Words.Initial("𝕱𝖆𝖓", has), "F", "a fancy initial"); Is(Words.Initial("🎉", has), "", "no initial"); Is(Words.Initial(null, has), "", "no name, no initial");

            RunPlayer P(string id, string state, bool online = true, bool? waived = null) => new RunPlayer { id = id, name = id, teamId = "A", state = state, online = online, waived = waived };
            var a = new MatchMap { id = "1", status = "picked", teamId = "A", order = 1 };
            var b = new MatchMap { id = "2", status = "picked", teamId = "B", order = 2 };
            var m = new Match { id = "m", state = "PICKBAN", maps = { a, b }, teams = { new Team { id = "A", name = "Maroon", color = "#7a0019" }, new Team { id = "B", name = "White", color = "#e8e8e8" } } };
            var s = new State { active = true, you = new You { id = "me", name = "Me" }, match = m };
            var v = new View { linked = true, connected = true, state = s };
            var now = new DateTime(2026, 1, 1);
            string Says() => Words.Status(v, Side.Of(m), now).ToString();
            void Players(string phase, string waiting, params RunPlayer[] p) => s.run = new Run { mapId = "1", phase = phase, waitingFor = waiting, players = p.ToList() };

            Players("loading", "x", P("me", "loaded"), P("Trey", "loading")); Is(Says(), "Waiting for Trey", "one late"); Is(v.Scene, Scene.Run, "a run");
            Players("loading", "x", P("Trey", "loading"), P("me", "loading")); Is(Says(), "Waiting for you and Trey", "two late");
            Players("loading", "x", P("a", "failed"), P("b", "loading"), P("c", "loaded", false)); Is(Says(), "Waiting for 3 players", "three late");
            Players("loading", "x", P("a", "loaded"), P("b", "ready")); Is(Says(), "Everyone ready", "all loaded");
            RunPlayer R(string id, bool readied) { var p = P(id, "loaded"); p.readied = readied; return p; }
            Players("loading", "x", R("me", false), R("b", true)); Is(Says(), "Waiting for you", "one has not pressed Ready"); Is(Words.Player(R("b", false), out _), "Loaded", "not ready yet"); Is(Words.Ready(s.run), "1 of 2 ready", "how many pressed");
            Players("loading", "x", R("a", true), R("b", true)); Is(Says(), "Everyone ready", "all pressed Ready");
            Players("entering", "x", P("a", "loaded"), P("b", "ready")); Is(Says(), "Waiting for a", "going in");
            Players("entering", "x", P("me", "entering"), P("b", "ready")); Is(Says(), "Getting ready", "going in, only this one still is");
            Players("entering", null, P("a", "loaded"), P("b", "ready")); Is(Says(), "Starting", "started without one, older server");
            Players("entering", "x", P("a", "loaded", false, true), P("b", "ready", true, false)); Is(Says(), "Starting", "started without one");
            Players("entering", "x", P("a", "loaded", false, true), P("b", "entering", true, false)); Is(Says(), "Waiting for b", "started without one, another late");
            Players("playing", null, P("a", "playing")); Is(Says(), "Playing now", "playing");
            v.steppedOut = true; Is(v.Scene, Scene.Out, "stepped out"); Is(Says(), "Waiting for you", "stepped out"); v.steppedOut = false;
            s.run = null;

            m.turn = new Turn { teamId = "B", action = "BAN" }; Is(v.Scene, Scene.Pool, "a turn"); Is(Says(), "White to ban", "a turn");
            m.turn = new Turn { teamId = "B", action = "BAN", waitingForMapId = "1" }; Is(v.Scene, Scene.Between, "a map is next"); Is(Says(), "Next", "none played yet"); Is(v.Next, a, "next");
            var news = new News();
            Is(news.Hear(s), null, "the first state is no news"); Is(news.Hear(s), null, "nor is the same one");
            a.winnerId = "A"; a.played = true;
            s = v.state = new State { active = true, you = s.you, match = m };
            Is(v.news = news.Hear(s), "1", "a map won"); Is(Says(), "Maroon won map 1", "a map won"); Is(v.Next, b, "the one after it");
            m.turn = new Turn { teamId = "A", action = "PICK" }; Is(v.Scene, Scene.Between, "won, shown before the next turn"); v.news = null; Is(v.Scene, Scene.Pool, "and then the turn");
            a.winnerId = null; m.turn = null; Is(Says(), "Map 1 drawn", "a draw");
            m.state = "COMPLETE"; Is(Says(), "Match over", "no winner"); m.winnerId = "B"; Is(Says(), "White won the match", "the end");
            m.state = "SETUP"; m.maps.Clear(); Is(Says(), "Not started", "not started"); Is(v.Scene, Scene.Pool, "not started");
            m.scheduledAt = new DateTimeOffset(new DateTime(2026, 1, 1, 19, 30, 0)).ToUnixTimeMilliseconds(); Is(Says(), "Starts 7:30 PM", "today");
            m.scheduledAt = new DateTimeOffset(new DateTime(2026, 1, 3, 19, 30, 0)).ToUnixTimeMilliseconds(); Is(Says(), "Starts Jan 3, 7:30 PM", "another day");
            s.active = false; Is(v.Scene, Scene.Other, "another game");
            v.tooOld = "x"; Is(v.Scene, Scene.TooOld, "too old");
            Is(new View { code = "ABC123" }.Scene, Scene.Code, "a code"); Is(new View { code = "ABC123", askedBy = "x" }.Scene, Scene.Asked, "asked"); Is(new View().Scene, Scene.Connecting, "nothing yet");

            // looking around: another match on the same screens, nothing of the player's own in it
            var mine = new State { active = true, you = new You { id = "me", teamId = "A", name = "Me" }, @event = new Tournament { id = "e", name = "Cup" } };
            var cup = new Tournament { id = "e", name = "Cup" };
            var theirs = new Match { id = "n", state = "PICKBAN", maps = { new MatchMap { id = "7", name = "Seventh", status = "picked", teamId = "A", order = 1 } }, teams = m.teams, turn = new Turn { waitingForMapId = "7" } };
            var can = new Site { name = "x", can = new List<string> { "look", "watch", "manage" } };
            View Off(string page, Page p, Action<Open> more = null, Action<View> also = null)
            {
                var o = new Open();
                o.path.Add(new Step { at = new At { page = page, id = "n" } });
                more?.Invoke(o);
                var w = new View { linked = true, connected = true, state = mine, site = can, sites = { "bs.treyo.dev" }, open = o, page = p };
                also?.Invoke(w);
                return w;
            }
            var here = new View { linked = true, connected = true, state = mine, site = can };
            Is(here.CanLook, true, "looking around"); here.busy = true; Is(here.CanLook, false, "not with a run on"); here.busy = false;
            here.site = null; Is(here.CanLook, false, "an old server"); Is(here.HasSites, false, "an old server, only ours"); here.sites = new List<string> { "bs.treyo.dev", "example.org" }; Is(here.HasSites, true, "an old server and another site");
            Is(Off("home", null).Scene, Scene.Opening, "on its way"); Is(Off("home", new Page { page = "home" }).Scene, Scene.Home, "home");
            Is(Off("tournament", new Page { page = "tournament", tournament = cup }).Scene, Scene.Tournament, "a tournament"); Is(Off("tournament", new Page { page = "tournament" }).Scene, Scene.Gone, "one that is gone");
            Is(Off("match", new Page { page = "match" }).Scene, Scene.Gone, "a match that is gone");
            var p1 = new Page { page = "match", match = theirs };
            Is(Off("match", p1).Scene, Scene.Between, "another match"); Is(Off("match", p1).You, null, "nobody is you there"); Is(Off("match", p1).Manage, null, "no buttons, nothing to run");
            p1.manage = new Manage { can = new List<Can>() }; Is(Off("match", p1).Scene, Scene.Pool, "organisers have the maps"); Is(Words.Status(Off("match", p1), Side.Of(theirs), now).ToString(), "Next: Seventh", "and the next one's name");
            Is(Off("match", p1, null, w => w.site = null).Manage, null, "not without the site saying so");
            p1.run = new Run { mapId = "7", phase = "loading" }; Is(Off("match", p1).Scene, Scene.Run, "their run"); Is(Off("match", p1).CanWatch, false, "nothing to watch yet");
            p1.run = new Run { mapId = "7", phase = "playing" }; Is(Off("match", p1).CanWatch, true, "watching"); Is(Off("match", p1, null, w => w.busy = true).CanWatch, false, "not with a run of ours on");
            Is(Off("match", p1, o => o.watching = true).Scene, Scene.Watching, "watched"); Is(Off("match", p1, o => o.typed = "").Scene, Scene.Typing, "typing"); Is(Off("match", p1, o => { o.typed = "x"; o.trust = "x"; }).Scene, Scene.Trust, "the question");
            p1.run = new Run { mapId = "7", phase = "done" }; Is(Off("match", p1).Scene, Scene.Pool, "a run that is over");
            // what an organiser's buttons go for
            var pool = new Match { id = "o", state = "PICKBAN", teams = m.teams, maps = { new MatchMap { id = "7", name = "Seventh", status = "picked", order = 1, played = true }, new MatchMap { id = "8", name = "Eighth", status = "picked", order = 2 }, new MatchMap { id = "9", name = "Ninth", status = "open" } } };
            Can B(string what, string map = null, string run = null, string sure = null) => new Can { action = what, mapId = map, runId = run, label = what, sure = sure };
            var p2 = new Page { page = "match", match = pool, manage = new Manage { after = 2, can = new List<Can> { B("load", "8"), B("reopen", "7"), B("undo", null, null, "Undo?") } } };
            string Chosen(string map = null, string on = "2 ") => Off("match", p2, o => { o.map = map; o.mapFor = on; }).Chosen?.id;
            Is(Chosen(), "8", "the next one by itself"); Is(Chosen("7"), "7", "another by hand"); Is(Chosen("7", "1 "), "8", "chosen before the last pick"); Is(Chosen("9"), "8", "one with nothing to press");
            pool.turn = new Turn { waitingForMapId = "7" }; Is(Chosen(), "7", "the one waited for"); pool.turn = new Turn { teamId = "A", action = "PICK" }; p2.manage.can[0] = B("pick", "9"); Is(Chosen(), null, "none to be picked by itself");
            p2.run = new Run { id = "r", mapId = "8", phase = "loading" }; p2.manage.can.Add(B("restart", "8")); Is(Chosen(), null, "the players come first"); Is(Chosen("8", "2 r"), "8", "the one that is on"); Is(Chosen("7", "2 r"), null, "none that is not on screen");
            string Asked(Can c, int after = 2) => Off("match", p2, o => { o.sure = c; o.after = after; }).Asked?.sure;
            Is(Asked(B("undo", null, null, "Undo?")), "Undo?", "asked"); Is(Asked(B("undo", null, null, "Undo?"), 1), null, "not about the ban before"); Is(Asked(B("stop", null, "r", "Stop?")), null, "nor what is not offered any more");
            p2.manage.can.Add(B("anyway", null, "r", "Without b and c?")); Is(Asked(B("anyway", null, "r", "Without b?")), "Without b and c?", "who is late by now");
            Is(Off("match", new Page { page = "match", match = pool }, null, w => w.news = "9").Scene, Scene.Pool, "news of our own match is none of another");
            Card C(string state, bool live = false, long? at = null) => new Card { id = "c", state = state, live = live, scheduledAt = at };
            Is(Words.When(C("PICKBAN", true), now, out _), "Live", "live"); Is(Words.When(C("PICKBAN"), now, out _), "Now", "going on"); Is(Words.When(C("COMPLETE"), now, out _), "Over", "over");
            Is(Words.When(C("SETUP"), now, out _), "Not started", "no time"); Is(Words.When(C("SETUP", false, m.scheduledAt), now, out _), "Jan 3, 7:30 PM", "its time");
            Is(Words.Matches(new Tournament { live = 2, matches = 12 }, out _), "2 live", "live ones"); Is(Words.Matches(new Tournament { matches = 1 }, out _), "1 match", "one"); Is(Words.Matches(new Tournament(), out _), "No matches", "none");
            Is(Words.Ready(new Run { players = { P("a", "ready"), P("b", "loaded", false, true), P("c", "loading") } }), "1 of 2 ready", "how many");

            Is(Look.Hex(Look.Hex("#7a0019")), "#7a0019", "a colour"); Is(Look.Hex(Look.Hex("nonsense")), "#878787", "no colour");
            Is(Look.Alike(Look.Hex("#123bff"), Look.Hex("#1a40f0")), true, "two blues"); Is(Look.Alike(Look.Hex("#7a0019"), Look.Hex("#e8e8e8")), false, "maroon and white");
            return bad;
        }
    }
}
