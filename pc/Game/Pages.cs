using System;
using System.Collections.Generic;
using System.Linq;
using OneFifteen.Core;
using UnityEngine;

namespace OneFifteen
{
    // What is on the screens besides the player's own match: lists, other sites, the organisers' panel and the board under what is watched.
    // As in Screens.cs everything is made once, though the parts of this file only when they are first needed.

    /// <summary>Where the parts of a long list begin, so that Up and Down always show whole ones.</summary>
    static class Parts
    {
        /// <param name="room">Whether these many items from here on fit together.</param>
        public static List<int> Of(int count, Func<int, int, bool> room)
        {
            var starts = new List<int> { 0 };
            for (int at = 0, n = 1; at + n <= count; n++) if (n > 1 && !room(at, n)) { at += n - 1; n = 0; starts.Add(at); }
            return starts;
        }
        public static int At(List<int> starts, int first) => Math.Max(0, starts.FindLastIndex(s => s <= first));
    }

    /// <summary>A live match: both scores and names, and what the match is called.</summary>
    sealed class LiveCard
    {
        readonly Group g;
        readonly TeamNote a, b;
        readonly Label nameA, nameB, name;
        string shown;
        public const float High = 20, Wide = 48.6f;
        public LiveCard(Group on, IRoom room)
        {
            g = new Group(on);
            new Box(g, 0, 0, Wide, High, Look.Card, 1.6f);
            a = new TeamNote(g, true); b = new TeamNote(g, true);
            nameA = new Label(g, 10.4f, 1.8f, 36.2f, 6.2f, 5.6f, min: 3.8f); nameB = new Label(g, 10.4f, 8.8f, 36.2f, 6.2f, 5.6f, min: 3.8f);
            name = new Label(g, 2.4f, 15.2f, 44, 3.6f, 3.8f, c: Look.Muted, min: 3.6f);
            new Touch(g, 1.6f, () => room.Match(shown)).At(0, 0, Wide, High);
        }
        public bool On { set => g.On = value; }
        public void Show(Card c, float x, float y)
        {
            g.At(x, y);
            shown = c.id;
            var sides = Side.Of(c.teams);
            a.Show(sides[0], 2, 1.8f, 5.8f); b.Show(sides[1], 2, 8.8f, 5.8f);
            nameA.Text = c.teams[0].name; nameA.Color = sides[0].Name;
            nameB.Text = c.teams[1].name; nameB.Color = sides[1].Name;
            name.Text = c.name;
        }
    }

    /// <summary>A tournament in the list.</summary>
    sealed class TournamentRow
    {
        readonly Group g;
        readonly Face face;
        readonly Label name, matches;
        string shown;
        public const float High = 7.5f;
        public TournamentRow(Group on, IRoom room)
        {
            g = new Group(on);
            new Box(g, 0, 0, 150, High, Look.Card, 1.4f);
            face = new Face(g);
            name = new Label(g, 10, 0, 106, High, 5.6f, min: 3.8f);
            matches = new Label(g, 118, 0, 29, High, 5, Align.Right, min: 3.8f);
            new Touch(g, 1.4f, () => room.Tournament(shown)).At(0, 0, 150, High);
        }
        public bool On { set => g.On = value; }
        public void Show(Tournament t, float x, float y)
        {
            g.At(x, y);
            shown = t.id;
            face.Show(t.name, t.picture, 1.8f, 0.9f, 5.7f, 1.2f);
            name.Text = t.name;
            matches.Text = Words.Matches(t, out var tint); matches.Color = tint;
        }
    }

    /// <summary>A match of a tournament: when, who, and what it is called.</summary>
    sealed class MatchRow
    {
        readonly Group g;
        readonly TeamNote a, b;
        readonly Label when, nameA, nameB, name;
        string shown;
        public const float High = 8.5f;
        public MatchRow(Group on, IRoom room)
        {
            g = new Group(on);
            new Box(g, 0, 0, 150, High, Look.Card, 1.4f);
            when = new Label(g, 3, 0, 27, High, 5, min: 3.8f);
            a = new TeamNote(g, true); b = new TeamNote(g, true);
            nameA = new Label(g, 31, 0, 35.4f, High, 5.6f, Align.Right, min: 3.8f); nameB = new Label(g, 83.6f, 0, 35.4f, High, 5.6f, min: 3.8f);
            name = new Label(g, 121, 0, 26, High, 4.4f, Align.Right, Look.Muted, 3.6f);
            new Touch(g, 1.4f, () => room.Match(shown)).At(0, 0, 150, High);
        }
        public bool On { set => g.On = value; }
        public void Show(Card c, float x, float y, DateTime now)
        {
            g.At(x, y);
            shown = c.id;
            var sides = Side.Of(c.teams);
            when.Text = Words.When(c, now, out var tint); when.Color = tint;
            // no scores before there are any
            var scores = c.state != "SETUP";
            a.Show(sides[0], 68.2f, 0.95f, 6.2f, scores); b.Show(sides[1], 75.6f, 0.95f, 6.2f, scores);
            var lost = c.winnerId;
            nameA.Text = c.teams[0].name; nameA.Color = lost != null && lost != c.teams[0].id ? Look.Muted : sides[0].Name;
            nameB.Text = c.teams[1].name; nameB.Color = lost != null && lost != c.teams[1].id ? Look.Muted : sides[1].Name;
            name.Text = c.name;
        }
    }

    /// <summary>A player on the board under what is watched.</summary>
    sealed class WatchRow
    {
        readonly Group g;
        readonly Box strip, card;
        readonly Face face;
        readonly Label name, accuracy, misses, last;
        public WatchRow(Group on)
        {
            g = new Group(on);
            strip = new Box(g, Corners.AtLeft); strip.Round = 1.2f;
            card = new Box(g); card.Round = 1.2f; card.Color = Look.Card;
            face = new Face(g);
            name = new Label(g); accuracy = new Label(g, Align.Right); misses = new Label(g, Align.Right); last = new Label(g, Align.Right);
        }
        public bool On { set => g.On = value; }
        /// <summary>The right edges of the three numbers.</summary>
        public const float Accuracy = 45.6f, Misses = 55.6f, Last = 71.8f;
        public void Show(WatchPlayer p, Side s, float x, float y, float w, float h)
        {
            g.At(x, y);
            var size = Mathf.Clamp(h * 0.72f, 3.6f, 5.6f);
            strip.At(0, 0, 3, h); strip.Color = s.Line;
            card.At(1.4f, 0, w - 1.4f, h);
            var d = Mathf.Min(6, h - 0.8f);
            face.Show(p.name, s.Team.players.FirstOrDefault(q => q.id == p.id)?.picture, 3, (h - d) / 2, d);
            var left = d + 4.6f;
            name.At(left, 0, 29.6f - left, h, size, 3.6f); name.Text = p.name; name.Color = s.Name;
            var tint = p.playing && !p.waiting ? Look.Ink : Look.Muted;
            accuracy.At(29.6f, 0, Accuracy - 29.6f, h, size, 3.6f); accuracy.Text = Words.Percent(p.accuracy); accuracy.Color = tint;
            misses.At(46, 0, Misses - 46, h, size, 3.6f); misses.Text = p.misses.ToString(); misses.Color = tint;
            last.At(57, 0, Last - 57, h, size, 3.6f);
            last.Text = p.failed ? "Failed" : p.waiting ? "Waiting" : p.combo.ToString();
            last.Color = p.failed ? Look.Bad : p.waiting ? Look.Warn : tint;
        }
    }

    /// <summary>The board of who is watched. Only as high as it needs, at the lower edge: what is watched stands above it.</summary>
    sealed class Board
    {
        readonly Group g;
        readonly Box panel;
        readonly Group top;
        readonly Label name, status;
        readonly Label[] heads = new Label[6];
        readonly Push sound, silent, inside;
        readonly WatchRow[] rows = new WatchRow[12];
        public Board(Group on, IRoom room)
        {
            g = new Group(on);
            panel = new Box(g); panel.Color = Look.Panel; panel.Round = 4;
            top = new Group(g);
            new Push(top, "Back", 5, 4, 14, 10, false, room.Back);
            inside = new Push(top, "Go in", 21, 4, 20, 10, true, room.Inside);
            name = new Label(top, 43, 3.6f, 74, 6.4f, 7, Align.Center, min: 4.4f);
            status = new Label(top, 43, 10.4f, 74, 4.4f, 4.6f, Align.Center, min: 3.8f);
            sound = new Push(top, "Sound on", 129, 4, 26, 10, false, room.Sound);
            silent = new Push(top, "Sound off", 129, 4, 26, 10, false, room.Sound);
            for (var i = 0; i < 6; i++)
            {
                var right = 5 + i / 3 * 76.4f + new[] { WatchRow.Accuracy, WatchRow.Misses, WatchRow.Last }[i % 3];
                heads[i] = new Label(top, right - 16, 15.6f, 16, 4, 3.8f, Align.Right, Look.Muted);
                heads[i].Text = new[] { "Accuracy", "Misses", "Combo" }[i % 3];
            }
            for (var i = 0; i < rows.Length; i++) rows[i] = new WatchRow(g);
        }
        public bool On { set => g.On = value; }

        public void Show(View v)
        {
            var sides = Side.Of(v.Match);
            var now = v.watch;
            var columns = sides.Select(s => (now?.players ?? new List<WatchPlayer>()).Where(p => p.teamId == s.Team.id).Take(6).ToList()).ToArray();
            int n = columns.Max(c => c.Count);
            float h = n <= 2 ? 7.6f : n <= 4 ? 5.6f : 4.2f, gap = n <= 4 ? 1.2f : 0.7f, all = n == 0 ? 0 : n * (h + gap) - gap;
            float high = 20.2f + all + (n == 0 ? -1.6f : 4), y = 80 - high;
            panel.At(0, y, 160, high);
            top.At(0, y);
            name.Text = (now?.map ?? v.Now)?.name ?? "";
            var word = now == null ? "Connecting" : now.going ?? now.status;
            status.Text = !string.IsNullOrEmpty(word) ? word : now.map == null ? "" : Words.Facts(now.map);
            status.Color = now?.trouble == true ? Look.Bad : word == "Waiting" || word == "Reconnecting" ? Look.Warn : Look.Muted;
            var past = now?.past == true;
            sound.On = v.sound && !past; silent.On = !v.sound && !past;
            inside.On = now?.map != null && !past && now.status != "Over"; inside.Enabled = now?.going == null || now.trouble;
            for (var i = 0; i < 6; i++) heads[i].On = columns[i / 3].Count > 0;
            for (var i = 0; i < 12; i++)
            {
                var c = columns[i / 6];
                rows[i].On = i % 6 < c.Count;
                if (i % 6 < c.Count) rows[i].Show(c[i % 6], sides[i / 6], 5 + i / 6 * 76.4f, y + 20.2f + i % 6 * (h + gap), 73.6f, h);
            }
        }
    }

    /// <summary>For the name of a site: just what such a name can have in it. The game's ":" is a single dot, so its key says what it is for. The game's own keyboard has no hyphen to rely on.</summary>
    sealed class Keys
    {
        readonly Group g;
        readonly Label typed, note;
        public Keys(Group on, IRoom room)
        {
            g = new Group(on);
            note = new Label(g, 76, 5, 79, 11, 5.4f, Align.Right, Look.Bad, 3.8f);
            new Box(g, 5, 20, 100, 11, Look.Edge, 1.6f);
            new Box(g, 5.3f, 20.3f, 99.4f, 10.4f, Look.Card, 1.4f);
            typed = new Label(g, 8, 20, 94, 11, 7, min: 3.6f);
            new Push(g, "Delete", 107, 20, 22, 11, false, room.Erase);
            new Push(g, "Add", 131, 20, 24, 11, true, room.Typed);
            var rows = new[] { "1234567890", "qwertyuiop", "asdfghjkl-", "zxcvbnm.:" };
            for (var r = 0; r < rows.Length; r++)
                for (var i = 0; i < rows[r].Length; i++)
                {
                    var key = rows[r][i].ToString();
                    new Push(g, key == ":" ? "Port" : key, 80 - (rows[r].Length * 15.1f - 1.4f) / 2 + i * 15.1f, 34.6f + r * 10.5f, 13.7f, 9.3f, false, () => room.Type(key));
                }
        }
        public bool On { set => g.On = value; }
        public void Show(View v)
        {
            typed.Text = v.open.typed == "" ? "Site, such as example.org" : v.open.typed;
            typed.Color = v.open.typed == "" ? Look.Muted : Look.Ink;
            note.Text = v.open.note ?? "";
        }
    }

    /// <summary>All of the centre screen that is neither a match nor the player's own business.</summary>
    sealed class Pages
    {
        readonly Group on, bar, list, trust;
        readonly IRoom room;
        readonly Label empty, place, live, all, title, host;
        readonly Face picture;
        readonly Push up, down;
        readonly LiveCard[] cards = new LiveCard[6];
        readonly TournamentRow[] tournaments = new TournamentRow[6];
        readonly MatchRow[] matches = new MatchRow[6];
        Keys keys;
        Board board;
        int before, after;

        const float Top = 19, Bottom = 76, Heading = 5, Gap = 1;

        public Pages(Group g, IRoom room)
        {
            on = g;
            this.room = room;
            empty = new Label(g, 5, 34, 150, 12, 12, Align.Center);
            bar = new Group(g);
            place = new Label(bar, 104, 5, 13.5f, 11, 4.8f, Align.Right, Look.Muted, 3.6f);
            up = new Push(bar, "Up", 119.6f, 5, 17, 11, false, () => room.Scroll(before));
            down = new Push(bar, "Down", 138, 5, 17, 11, false, () => room.Scroll(after));
            title = new Label(g); picture = new Face(g);
            list = new Group(g);
            live = new Label(list, c: Look.Muted); live.Text = "Playing now";
            all = new Label(list, c: Look.Muted); all.Text = "Tournaments";
            trust = new Group(g);
            host = new Label(trust, 5, 22, 150, 12, 12, Align.Center, min: 5);
            new Label(trust, 20, 39.5f, 120, 12, 5.8f, Align.Center, Look.Muted, 5, 3).Text = "This site will see your player name and what you play in its matches. Add it only if you trust the people who run it.";
            new Push(trust, "No", 49, 62, 28, 12, false, room.No);
            new Push(trust, "Add", 83, 62, 28, 12, true, room.Trust);
        }

        public void Show(View v, Scene scene)
        {
            var home = scene == Scene.Home;
            var one = scene == Scene.Tournament;
            var bare = scene == Scene.Opening || scene == Scene.Gone || (home && v.page.tournaments.Count + v.page.live.Count == 0) || (one && v.page.matches.Count == 0);
            empty.On = bare;
            if (bare) empty.Text = scene == Scene.Opening ? "Loading" : scene == Scene.Gone ? "Not here any more" : home ? "No tournaments" : "No matches";
            list.On = home || one;
            bar.On = false;
            trust.On = scene == Scene.Trust;
            if (trust.On) host.Text = v.open.trust;
            title.On = one;
            if (!one) picture.Off();
            if (!home) { live.On = all.On = false; foreach (var c in cards) if (c != null) c.On = false; foreach (var t in tournaments) if (t != null) t.On = false; }
            if (!one) foreach (var m in matches) if (m != null) m.On = false;
            if (home) Home(v);
            if (one) Tournament(v);

            if (scene == Scene.Typing) (keys ?? (keys = new Keys(on, room))).Show(v);
            if (keys != null) keys.On = scene == Scene.Typing;
            if (scene == Scene.Watching) (board ?? (board = new Board(on, room))).Show(v);
            if (board != null) board.On = scene == Scene.Watching;
        }

        /// <summary>Which part of the list is on screen, and the arrows to the others.</summary>
        int Part(View v, List<int> starts)
        {
            var at = Parts.At(starts, v.open.Last?.first ?? 0);
            bar.On = starts.Count > 1;
            up.On = at > 0; down.On = at < starts.Count - 1;
            before = at > 0 ? starts[at - 1] : 0; after = at < starts.Count - 1 ? starts[at + 1] : 0;
            place.Text = at + 1 + " / " + starts.Count;
            return at;
        }

        void Home(View v)
        {
            // first the live ones, three in a row, then a row for each tournament
            var lives = v.page.live.Where(c => c.teams.Count > 1).ToList();
            int rows = (lives.Count + 2) / 3, count = rows + v.page.tournaments.Count;
            float High(int from, int n)
            {
                int a = Math.Max(0, Math.Min(n, rows - from)), b = n - a;
                return (a > 0 ? Heading + a * (LiveCard.High + Gap * 1.4f) - Gap * 1.4f : 0) + (a > 0 && b > 0 ? 2.4f : 0) + (b > 0 ? Heading + b * (TournamentRow.High + Gap) - Gap : 0);
            }
            var starts = Parts.Of(count, (from, n) => High(from, n) <= Bottom - Top + 0.01f);
            var at = Part(v, starts);
            int first = starts[at], end = at + 1 < starts.Count ? starts[at + 1] : count, card = 0, row = 0;
            var y = Top;
            live.On = first < rows; all.On = end > rows;
            if (live.On) { live.At(6, y, 60, Heading - 0.8f, 4.8f); y += Heading; }
            for (var i = first; i < Math.Min(end, rows); i++, y += LiveCard.High + Gap * 1.4f)
                foreach (var c in lives.Skip(i * 3).Take(3))
                {
                    var x = 5 + card % 3 * (LiveCard.Wide + 2.1f);
                    var here = cards[card] ?? (cards[card] = new LiveCard(list, room));
                    here.On = true;
                    here.Show(c, x, y);
                    card++;
                }
            if (live.On) y += 2.4f - Gap * 1.4f;
            if (all.On) { all.At(6, y, 60, Heading - 0.8f, 4.8f); y += Heading; }
            for (var i = Math.Max(first, rows); i < end; i++, y += TournamentRow.High + Gap)
            {
                var here = tournaments[row] ?? (tournaments[row] = new TournamentRow(list, room));
                here.On = true;
                here.Show(v.page.tournaments[i - rows], 5, y);
                row++;
            }
            for (; card < cards.Length; card++) if (cards[card] != null) cards[card].On = false;
            for (; row < tournaments.Length; row++) if (tournaments[row] != null) tournaments[row].On = false;
        }

        void Tournament(View v)
        {
            var t = v.page.tournament;
            var all = v.page.matches.Where(c => c.teams.Count > 1).ToList();
            var starts = Parts.Of(all.Count, (from, n) => n <= matches.Length);
            var at = Part(v, starts);
            picture.Show(t.name, t.picture, 23, 5.5f, 10, 1.8f);
            title.At(36, 5, (!v.connected ? 75 : starts.Count > 1 ? 103 : 155) - 36, 11, 9, 5);
            title.Text = t.name;
            for (var i = 0; i < matches.Length; i++)
            {
                var c = all.ElementAtOrDefault(starts[at] + i);
                if (c == null) { if (matches[i] != null) matches[i].On = false; continue; }
                var here = matches[i] ?? (matches[i] = new MatchRow(list, room));
                here.On = true;
                here.Show(c, 5, Top + i * (MatchRow.High + 1.2f), DateTime.Now);
            }
        }
    }

    /// <summary>What an organiser can do, and who is there. The buttons are those the server names, and nothing is worked out here.</summary>
    sealed class Organiser
    {
        readonly Group g, ask;
        readonly Label title, ready, error, map, question, choose;
        readonly PlayerRow[] players = new PlayerRow[12];
        readonly Push[] buttons = new Push[12];
        readonly Can[] what = new Can[12];
        public Organiser(Group on, IRoom room)
        {
            g = new Group(on);
            new Box(g, 0, 0, 78, 80, Look.Panel, 4);
            title = new Label(g, 5, 5, 30, 7, 7);
            ready = new Label(g, 36, 5, 37, 7, 5, Align.Right, Look.Muted);
            error = new Label(g, 5, 13.4f, 68, 9, 4.6f, Align.Left, Look.Bad, 3.8f, 2);
            for (var i = 0; i < players.Length; i++) players[i] = new PlayerRow(g);
            map = new Label(g);
            choose = new Label(g, 5, 33, 68, 12, 9, Align.Center);
            choose.Text = "Choose a map";
            for (var i = 0; i < buttons.Length; i++) { var n = i; buttons[i] = new Push(g, "", 0, 0, 10, 9, false, () => room.Press(what[n])); }
            ask = new Group(g);
            question = new Label(ask, 5, 39.8f, 68, 22, 5.6f, Align.Center, Look.Ink, 3.8f, 5);
            new Push(ask, "Yes", 9, 65, 28, 11, false, room.Yes);
            new Push(ask, "No", 41, 65, 28, 11, false, room.No);
        }
        public bool On { set => g.On = value; }

        const float Low = 76, High = 9, Between = 1.3f;

        /// <summary>Two beside each other where their words are short, else one over the whole width.</summary>
        static List<List<Can>> Rows(List<Can> all)
        {
            var rows = new List<List<Can>>();
            var open = false;
            foreach (var c in all)
            {
                var half = Label.Width(c.label.ToUpperInvariant(), 4.4f) + 5 <= 34.4f;
                if (half && open) { rows[rows.Count - 1].Add(c); open = false; }
                else { rows.Add(new List<Can> { c }); open = half; }
            }
            return rows;
        }

        public void Show(View v)
        {
            var can = v.Manage.can;
            // a captain in their own match
            var own = !v.Away;
            title.Text = !own ? "Run it" : can.Any(c => c.action == "ban") ? "Your ban" : "Your pick";
            var chosen = v.Chosen;
            List<List<Can>> always = Rows(can.Where(c => c.mapId == null).ToList()), ofMap = Rows(chosen == null ? new List<Can>() : can.Where(c => c.mapId == chosen.id).ToList());
            var asked = v.Asked;
            var asks = asked != null;
            ask.On = asks;
            // who plays is on the left already: the question has the room
            if (own) question.At(5, 24, 68, 34, 9, 4.6f, 5); else question.At(5, 39.8f, 68, 22, 5.6f, 3.8f, 5);
            if (asks) question.Text = asked.sure ?? v.open.sure.sure;

            // from the bottom up: what is always there, above it what goes for the map, and the players in the room that is left
            var used = 0;
            float Put(List<List<Can>> rows, float bottom)
            {
                var y = bottom - rows.Count * (High + Between) + Between;
                for (var r = 0; r < rows.Count; r++)
                    for (var i = 0; i < rows[r].Count && used < buttons.Length; i++, used++)
                    {
                        var b = buttons[used];
                        what[used] = rows[r][i];
                        b.On = true;
                        b.Enabled = !v.acting;
                        b.At(4 + i * 35.6f, y + r * (High + Between), rows[r].Count == 1 ? 70 : 34.4f, High);
                        b.Text = rows[r][i].label;
                    }
                return rows.Count == 0 ? bottom : y;
            }
            var top = asks ? 40 : Put(always, Low);
            choose.On = own && !asks && chosen == null;
            map.On = !asks && chosen != null;
            if (map.On)
            {
                top = Put(ofMap, always.Count == 0 ? Low : top - 3) - 7;
                map.At(5, top, 68, 6, 5.6f, 3.8f); map.Text = chosen.name;
            }
            for (; used < buttons.Length; used++) buttons[used].On = false;

            error.On = v.actError != null;
            error.Text = v.actError ?? "";
            var from = error.On ? 24.6f : 14.6f;
            var run = v.Run;
            ready.On = run != null;
            if (run != null) ready.Text = run.phase == "playing" ? "Playing now" : Words.Ready(run);

            var sides = Side.Of(v.Match);
            var columns = sides.Select(s => (run != null ? run.players.Where(p => p.teamId == s.Team.id) : s.Team.players.Select(p => new RunPlayer { id = p.id, name = p.name, teamId = s.Team.id, online = true })).Take(6).ToList()).ToArray();
            var n = Math.Max(1, columns.Max(c => c.Count));
            var high = Mathf.Min(7.4f, (top - 3 - from + 1) / n - 1);
            for (var i = 0; i < players.Length; i++)
            {
                var c = columns[i / 6];
                var on = !own && i % 6 < c.Count && high >= 4.7f;
                players[i].On = on;
                if (on) players[i].Show(c[i % 6], sides[i / 6], false, 4 + i / 6 * 35.6f, from + i % 6 * (high + 1), 34.4f, high, run != null, false);
            }
        }
    }

    /// <summary>The sites this game knows, in place of the left screen.</summary>
    sealed class SiteList
    {
        sealed class Row { public Group g; public Label host, use; public Push remove; public Touch touch; public string shown; }
        readonly Group g, normal, ask, log, update;
        readonly Row[] rows = new Row[3];
        readonly Label note, question, place;
        readonly Push up, down, add;
        readonly Label host;
        readonly Push sends, sendsNot, besideNot, scores, lanes, updates, updatesNot, fetch;
        readonly Label version;
        int first;
        public SiteList(Group on, IRoom room)
        {
            g = new Group(on);
            new Box(g, 0, 0, 78, 80, Look.Panel, 4);
            new Label(g, 5, 5, 20, 7, 7).Text = "Sites";
            note = new Label(g, 24, 5, 49, 7, 4.6f, Align.Right, Look.Warn, 3.6f);
            place = new Label(g, 53, 5, 20, 7, 4.8f, Align.Right, Look.Muted);
            normal = new Group(g);
            for (var i = 0; i < rows.Length; i++)
            {
                var r = rows[i] = new Row { g = new Group(normal, 4, 15 + i * 10.9f) };
                new Box(r.g, 0, 0, 70, 9.8f, Look.Card, 1.6f);
                r.host = new Label(r.g); r.use = new Label(r.g, 3, 5.4f, 40, 4, 4, c: Look.Good); r.use.Text = "In use";
                r.touch = new Touch(r.g, 1.6f, () => room.Use(r.shown));
                r.remove = new Push(r.g, "Remove", 50.6f, 0.6f, 18, 8.6f, false, () => room.AskRemove(r.shown));
            }
            sends = new Push(normal, "Send logs: on", 4, 47.6f, 34, 8, true, room.AskLogs);
            sendsNot = new Push(normal, "Send logs: off", 4, 47.6f, 34, 8, false, room.AskLogs);
            scores = new Push(normal, "Opponents: scores", 40, 47.6f, 34, 8, true, room.Beside);
            lanes = new Push(normal, "Opponents: lanes", 40, 47.6f, 34, 8, true, room.Beside);
            besideNot = new Push(normal, "Opponents: off", 40, 47.6f, 34, 8, false, room.Beside);
            updates = new Push(normal, "Update by itself: on", 4, 56.6f, 34, 8, true, room.AskUpdates);
            updatesNot = new Push(normal, "Update by itself: off", 4, 56.6f, 34, 8, false, room.AskUpdates);
            version = new Label(normal, 40, 56.6f, 34, 8, 4.8f, Align.Center, Look.Muted, 3.6f);
            fetch = new Push(normal, "Update now", 40, 56.6f, 34, 8, true, room.UpdateNow);
            new Push(normal, "Back", 4, 66, 16.4f, 10, false, () => room.ShowSites(false));
            add = new Push(normal, "Add", 21.9f, 66, 16.4f, 10, false, room.StartTyping);
            up = new Push(normal, "Up", 39.8f, 66, 16.4f, 10, false, () => room.ScrollSites(first - rows.Length));
            down = new Push(normal, "Down", 57.6f, 66, 16.4f, 10, false, () => room.ScrollSites(first + rows.Length));
            ask = new Group(g);
            question = new Label(ask, 5, 27, 68, 9, 8, Align.Center, min: 4);
            new Label(ask, 5, 37, 68, 6, 5.4f, Align.Center, Look.Muted).Text = "Unlinks this game there";
            new Push(ask, "Remove", 9, 51, 28, 11, false, room.Remove);
            new Push(ask, "No", 41, 51, 28, 11, false, room.No);
            // whether their logs may be sent
            log = new Group(on);
            new Box(log, 0, 0, 78, 80, Look.Panel, 4);
            new Label(log, 5, 14, 68, 9, 8, Align.Center).Text = "Send your logs?";
            host = new Label(log, 5, 25, 68, 5.4f, 5, Align.Center, min: 3.6f);
            var what = new[] { "by itself, between songs, older ones too:", "what this mod did, errors of the game,", "your mods, headset and hardware.", "You can change this under Site." };
            for (var i = 0; i < what.Length; i++) new Label(log, 5, 30.4f + i * 5.4f, 68, 5.4f, 5, Align.Center, Look.Muted).Text = what[i];
            new Push(log, "Yes", 9, 57, 28, 11, true, () => room.Logs(true));
            new Push(log, "No", 41, 57, 28, 11, false, () => room.Logs(false));
            // whether this mod may change itself
            update = new Group(on);
            new Box(update, 0, 0, 78, 80, Look.Panel, 4);
            new Label(update, 5, 14, 68, 9, 8, Align.Center).Text = "Update by itself?";
            what = new[] { "New versions of this mod are downloaded", "from github.com while in the menu,", "and used the next time the game starts.", "Never while you play.", "You can change this under Site." };
            for (var i = 0; i < what.Length; i++) new Label(update, 5, 25 + i * 5.4f, 68, 5.4f, 5, Align.Center, Look.Muted).Text = what[i];
            new Push(update, "Yes", 9, 57, 28, 11, true, () => room.Updates(true));
            new Push(update, "No", 41, 57, 28, 11, false, () => room.Updates(false));
        }
        public bool On { get => g.On || log.On || update.On; set { g.On = value; if (!value) log.On = update.On = false; } }

        public void Show(View v)
        {
            log.On = v.AskLogs;
            update.On = v.AskUpdates;
            g.On = !log.On && !update.On;
            if (update.On) return;
            if (log.On) { host.Text = "To " + v.host; return; }
            sends.On = v.logs == "on"; sendsNot.On = v.logs != null && v.logs != "on";
            scores.On = v.beside == "scores"; lanes.On = v.beside == "lanes"; besideNot.On = v.beside == "off";
            updates.On = v.updates == "on"; updatesNot.On = v.updates != null && v.updates != "on";
            fetch.On = v.CanUpdate; fetch.Text = v.updating == "failed" ? "Try again" : "Update to " + v.newest;
            version.On = v.updates != null && !v.CanUpdate;
            version.Text = v.ready != null ? v.ready + " at the next start" : v.updating == "now" ? "Updating" : v.newest != null ? v.newest + " is out" : "Version " + v.version;
            version.Color = v.ready != null ? Look.Good : v.newest != null ? Look.Ink : Look.Muted;
            normal.On = v.open.remove == null;
            ask.On = !normal.On;
            if (ask.On) question.Text = "Remove " + v.open.remove + "?";
            first = Mathf.Clamp(v.open.firstSite, 0, (Math.Max(1, v.sites.Count) - 1) / rows.Length * rows.Length);
            up.On = first > 0; down.On = first + rows.Length < v.sites.Count;
            // it would begin the name anew
            add.On = v.open.typed == null;
            note.On = !string.IsNullOrEmpty(v.open.note) && v.open.typed == null; note.Text = v.open.note ?? "";
            place.On = !note.On && v.sites.Count > rows.Length;
            place.Text = first / rows.Length + 1 + " / " + ((v.sites.Count + rows.Length - 1) / rows.Length);
            for (var i = 0; i < rows.Length; i++)
            {
                var r = rows[i];
                r.shown = v.sites.ElementAtOrDefault(first + i);
                r.g.On = r.shown != null;
                if (r.shown == null) continue;
                var now = r.shown == v.host;
                var going = r.shown == v.removing;
                // ours stays for good, and the one in use as long as it is
                var fixed_ = now || r.shown == "bs.treyo.dev" || going;
                r.remove.On = !fixed_;
                r.host.At(3, now || going ? 0.7f : 0, fixed_ ? 64 : 46, now || going ? 5 : 9.8f, 5.4f, 3.6f); r.host.Text = r.shown;
                r.use.On = now || going; r.use.Text = going ? "Removing" : "In use"; r.use.Color = going ? Look.Warn : Look.Good;
                r.touch.On = !now && !going;
                r.touch.At(0, 0, fixed_ ? 70 : 49.4f, 9.8f);
            }
        }
    }
}
