using System;
using System.Collections.Generic;
using System.Linq;
using OneFifteen.Core;
using UnityEngine;

namespace OneFifteen
{
    // The three screens. Everything on them is made once; Show then only says what is in it now. The numbers are those of design/NOTES.md.

    /// <summary>A team's note: its colour, the arrow, and its score or nothing.</summary>
    sealed class TeamNote
    {
        readonly Box foot, edge, face;
        readonly Art[] arrows = new Art[4];
        readonly Label number;
        readonly bool numbered;
        public bool On { set => g.On = value; }
        readonly Group g;

        public TeamNote(Group on, bool numbered)
        {
            g = new Group(on);
            this.numbered = numbered;
            foot = new Box(g); edge = new Box(g); face = new Box(g);
            // dark and light, down and up
            for (var i = 0; i < 4; i++) arrows[i] = new Art(g, "arrow", 0, 0, 0, 0, i < 2 ? Look.Dark : Color.white, i % 2 == 1);
            number = new Label(g, Align.Center);
        }

        /// <summary>The font's 1 has all its weight on the right: moved so that its stroke stands in the middle, over the arrow's tip.</summary>
        public static float Lean(int n, float size) => n == 1 ? size * -0.018f : 0;

        public void Show(Side s, float x, float y, float w) => Show(s, x, y, w, numbered);
        public void Show(Side s, float x, float y, float w, bool numbered)
        {
            // the face is square, as a block is; its foot stands out below it
            float f = w, low = w * 0.058f, h = f + low, round = w * 0.17f, thin = Mathf.Max(0.2f, h * 0.018f);
            foot.At(x, y + low, w, f); foot.Round = round; foot.Color = s.Foot;
            edge.At(x, y, w, f); edge.Round = round; edge.Color = s.Edge;
            face.At(x + thin, y + thin, w - 2 * thin, f - 2 * thin); face.Round = round - thin; face.Color = s.Fill;
            // as on the game's own blocks, measured there: this wide and high, at an edge, pointing in
            float wide = w * (numbered ? 0.67f : 0.72f), high = wide * 0.32f;
            var top = s.First ? y + f * 0.13f : y + f * 0.87f - high;
            for (var i = 0; i < 4; i++)
            {
                arrows[i].On = i == (s.On == Color.white ? 2 : 0) + (s.First ? 0 : 1);
                arrows[i].At(x + (w - wide) / 2, top, wide, high);
            }
            number.On = numbered;
            number.At(x + Lean(s.Team.wins, h * 0.66f), s.First ? y + f * 0.36f : y + f * 0.04f, w, f * 0.6f, h * 0.66f, h * 0.3f);
            number.Text = s.Team.wins.ToString();
            number.Color = s.On;
        }
    }

    /// <summary>A player's picture, round (a tournament's: square). Until it is there, or without one, the first letter of their name.</summary>
    sealed class Face
    {
        readonly Box ground;
        readonly Label letter;
        readonly Photo photo;
        public Face(Group g) { ground = new Box(g); ground.Color = Look.Track; letter = new Label(g, Align.Center, Look.Muted); photo = new Photo(g); }
        public void Off() => ground.On = letter.On = photo.On = false;
        public void Show(string name, string picture, float x, float y, float s) => Show(name, picture, x, y, s, s / 2);
        public void Show(string name, string picture, float x, float y, float s, float round)
        {
            ground.On = true; ground.At(x, y, s, s); ground.Round = round;
            // too small to read below that
            letter.On = s >= 4;
            letter.At(x, y, s, s, Mathf.Max(3.6f, s * 0.78f)); letter.Text = Label.Initial(name);
            photo.At(x, y, s, s); photo.Round = round; photo.Show(picture);
            // logos are clear in places: nothing is to be seen through them
            if (photo.On) { letter.On = false; if (round < s / 2) ground.On = false; }
        }
    }

    /// <summary>A map's place in the match, in the colour of the team that picked it.</summary>
    sealed class Badge
    {
        readonly Group g;
        readonly Box edge, face;
        readonly Label number;
        public Badge(Group on) { g = new Group(on); edge = new Box(g); face = new Box(g); number = new Label(g, Align.Center); }
        public void Show(MatchMap m, Side[] sides, float x, float y, float s)
        {
            g.On = m.order != null;
            if (!g.On) return;
            var by = sides.FirstOrDefault(t => t.Team.id == m.teamId);
            g.At(x, y);
            edge.At(0, 0, s, s); edge.Round = s * 0.18f; edge.Color = by?.Edge ?? Look.Edge;
            face.At(0.3f, 0.3f, s - 0.6f, s - 0.6f); face.Round = s * 0.18f - 0.3f; face.Color = by?.Fill ?? Look.Raised;
            number.At(TeamNote.Lean(m.order.Value, s * 0.92f), 0, s, s, s * 0.92f, s * 0.5f);
            number.Text = m.order.ToString();
            number.Color = by?.On ?? Look.Ink;
        }
    }

    /// <summary>One map of the pool.</summary>
    sealed class Tile
    {
        readonly Group g;
        readonly Box ring, card, foot, line;
        readonly Touch touch;
        string shown;
        readonly Cover cover;
        readonly Art cross;
        readonly Badge badge;
        readonly Label name, difficulty, category, state;

        public Tile(Group on, Action<string> pressed)
        {
            g = new Group(on);
            ring = new Box(g); ring.Round = 2.1f; ring.Color = Look.Ink;
            card = new Box(g); card.Round = 1.4f;
            cover = new Cover(g);
            cross = new Art(g, "cross", 0, 0, 0, 0, Look.Ink);
            badge = new Badge(g);
            name = new Label(g); difficulty = new Label(g); category = new Label(g);
            foot = new Box(g, Corners.Lower); foot.Round = 1.4f;
            line = new Box(g);
            state = new Label(g);
            touch = new Touch(g, 1.4f, () => pressed(shown));
        }
        public bool On { set => g.On = value; }
        /// <summary>For organisers: whether it can be pressed, and whether it was.</summary>
        public void Offer(bool can, bool chosen) { touch.On = can; ring.On = chosen; if (chosen) card.On = true; }

        /// <summary>A map's name in the middle of a space: on one line, or on two where it is too long for one.</summary>
        public static void Fit(Label name, string text, float x, float y, float w, float h, float one, float two, float min)
        {
            name.Text = text;
            if (Label.Width(text, two) <= w) { name.At(x, y, w, h, one, two); return; }
            foreach (var word in text.Split(' ')) if (word != "") two = Mathf.Min(two, w / Label.Width(word, 1));
            two = Mathf.Max(two, min);
            name.At(x, y + h / 2 - 0.92f * two, w, h, two, min, 2);
        }

        /// <summary>Tall in one row, wide in two, and small once the match is over.</summary>
        public enum As { Tall, Wide, Played }

        public void Show(MatchMap m, Side[] sides, As kind, float x, float y, float w, float h)
        {
            var out_ = m.status == "banned";
            var quiet = out_ ? Look.Out : Look.Muted;
            g.At(x, y);
            shown = m.id;
            card.On = !out_;
            card.Color = out_ ? Look.Panel : Look.Card;
            card.At(0, 0, w, h); ring.At(-0.7f, -0.7f, w + 1.4f, h + 1.4f); touch.At(0, 0, w, h);
            float cw = kind == As.Wide ? 8.6f : w, ch = kind == As.Wide ? 8.6f : kind == As.Tall ? 16.4f : 10, foot_ = kind == As.Wide ? 4.9f : kind == As.Tall ? 6 : 5.6f;
            cover.At(0, 0, cw, ch);
            cover.Show(m.hash, out_);
            cross.On = out_;
            var cs = kind == As.Wide ? cw * 0.52f : 9;
            cross.At((cw - cs) / 2, (ch - cs) / 2, cs, cs);
            var bs = kind == As.Wide ? 4.8f : kind == As.Tall ? 6.4f : 5.4f;
            var edge = kind == As.Wide ? 0.5f : kind == As.Tall ? 0.9f : 0.8f;
            badge.Show(m, sides, edge, edge, bs);

            difficulty.On = category.On = kind != As.Played;
            if (kind == As.Wide)
            {
                difficulty.At(cw + 1.2f, 0.4f, w - cw - 1.6f, 4, 4.2f, 3.6f);
                category.At(cw + 1.2f, 4.4f, w - cw - 1.6f, 4, 4, 3.6f);
                Fit(name, m.name, 1, ch, w - 1.6f, h - foot_ - ch, 4.6f, 4.2f, 3.5f);
            }
            else if (kind == As.Tall)
            {
                { name.At(1.2f, ch + 0.8f, w - 1.6f, 9.2f, 5, 4.2f, 2); name.Text = m.name; }
                difficulty.At(1.2f, ch + 10.2f, w - 2, 4, 4, 3.6f);
                category.At(1.2f, ch + 14.2f, w - 2, 4, 4, 3.6f);
            }
            else Fit(name, m.name, 1, ch, w - 1.6f, h - foot_ - ch, 4.8f, 4.3f, 3.5f);
            name.Color = out_ ? Look.Out : Look.Ink;
            difficulty.Text = Words.Difficulty(m); difficulty.Color = quiet;
            category.Text = m.category ?? ""; category.Color = quiet;

            var word = Words.Map(m, sides, out var alone);
            var won = alone == "Won";
            var picked = alone == "Pick";
            foot.On = won;
            foot.At(0, h - foot_, w, foot_);
            line.On = won || picked;
            line.At(0, h - foot_ - (won ? 0 : 0.2f), w, won ? 0.3f : 0.6f);
            if (word.Who != null) { foot.Color = word.Who.Fill; line.Color = won ? word.Who.Edge : word.Who.Line; }
            state.At(1.2f, h - foot_ + 0.2f, w - 2, foot_, kind == As.Wide ? 4.4f : 4.8f, 3.8f);
            state.Text = alone == null || Label.Width(word.ToString(), 3.8f) <= w - 2 ? word.ToString() : alone;
            state.Color = won ? word.Who.On : picked ? word.Who.Name : out_ ? Look.OutWord : Look.Ink;
        }
    }

    /// <summary>The two scores and the teams' names.</summary>
    sealed class Head
    {
        readonly Group g;
        readonly TeamNote a, b;
        readonly Label nameA, nameB, yoursA, yoursB;
        readonly Photo logoA, logoB;
        readonly bool big;

        public Head(Group on, bool big)
        {
            this.big = big;
            g = new Group(on);
            a = new TeamNote(g, true); b = new TeamNote(g, true);
            nameA = new Label(g, Align.Right); nameB = new Label(g);
            yoursA = new Label(g, Align.Right, Look.Muted); yoursB = new Label(g, c: Look.Muted);
            yoursA.Text = yoursB.Text = "Your team";
            logoA = new Photo(g); logoB = new Photo(g);
        }
        public bool On { set => g.On = value; }

        public void Show(Side[] sides, string mine, bool lost, bool button)
        {
            // a logo stands between the score and the name, or above the name where that is large. The room for it is there before it is
            bool la = sides[0].Team.picture != null, lb = sides[1].Team.picture != null;
            if (big)
            {
                a.Show(sides[0], 55, 5, 24); b.Show(sides[1], 81, 5, 24);
                { float x = button ? 27 : 20; nameA.At(x, la ? 19 : 12, 51 - x, 12, 11, 5); } nameB.At(109, lb ? 19 : 12, 33, 12, 11, 5);
                logoA.At(38, 5, 13, 13); logoB.At(109, 5, 13, 13);
            }
            else
            {
                a.Show(sides[0], 65, 4, 14); b.Show(sides[1], 81, 4, 14);
                float wa = la ? 31 : 43, xb = lb ? 109 : 97;
                nameA.At(20, 7.2f, wa, 8, 8.5f, 5); nameB.At(xb, 7.2f, (lost ? 125 : 140) - xb, 8, 8.5f, 5);
                yoursA.At(20, 15, wa, 4, 4.2f); yoursB.At(xb, 15, 140 - xb, 4, 4.2f);
                logoA.At(53, 6.2f, 10, 10); logoB.At(97, 6.2f, 10, 10);
            }
            nameA.Text = sides[0].Team.name; nameA.Color = sides[0].Name;
            nameB.Text = sides[1].Team.name; nameB.Color = sides[1].Name;
            logoA.Show(sides[0].Team.picture); logoB.Show(sides[1].Team.picture);
            yoursA.On = !big && mine == sides[0].Team.id;
            yoursB.On = !big && mine == sides[1].Team.id;
        }
    }

    /// <summary>A player and how far they are.</summary>
    sealed class PlayerRow
    {
        readonly Group g;
        readonly Box strip, card, track, bar;
        readonly Art tick;
        readonly Label name, state;
        readonly Face face;
        public PlayerRow(Group on)
        {
            g = new Group(on);
            strip = new Box(g, Corners.AtLeft); strip.Round = 1.2f;
            card = new Box(g); card.Round = 1.2f; card.Color = Look.Card;
            track = new Box(g); track.Color = Look.Track; bar = new Box(g); bar.Color = Look.Ink;
            tick = new Art(g, "tick", 0, 0, 0, 0, Look.Good);
            name = new Label(g); state = new Label(g, Align.Right);
            face = new Face(g);
        }
        public bool On { set => g.On = value; }
        /// <param name="known">Whether anything is known about how far they are.</param>
        public void Show(RunPlayer p, Side s, bool you, float x, float y, float w, float h, bool known = true, bool faces = true)
        {
            g.At(x, y);
            var size = Mathf.Clamp(h * 0.62f, 3.6f, 5.8f);
            strip.At(0, 0, 3, h); strip.Color = s.Line;
            card.At(1.4f, 0, w - 1.4f, h);
            var c = Look.Ink;
            var word = known ? Words.Player(p, out c) : "";
            var ready = word == "Ready";
            float wide = Label.Width(word, size) * 1.05f, all = wide + (ready ? 6.4f : 0);
            track.On = bar.On = p.online && p.state == "downloading" && p.percent != null;
            // in a low row the words stand clear of the bar
            var room = track.On && h < 6 ? h - 1 : h;
            state.At(w - 2 - wide, 0, wide, room, size); state.Text = word; state.Color = c;
            tick.On = ready; tick.At(w - 2 - all, h / 2 - 2.2f, 4.4f, 4.4f);
            // no faces where the rows are low, or the names need the room
            float d = faces && h > 6 ? Mathf.Min(6.6f, h - 2.2f) : 0, left = d > 0 ? d + 4.6f : 3.6f;
            if (d > 0) face.Show(p.name, s.Team.players.FirstOrDefault(q => q.id == p.id)?.picture, 3, (h - d) / 2, d);
            else face.Off();
            name.At(left, 0, w - 3.4f - all - left, room, size, 3.6f); name.Text = p.name + (you ? " (you)" : "");
            if (!track.On) return;
            track.At(2.6f, h - 1, w - 3.8f, 1); bar.At(2.6f, h - 1, (w - 3.8f) * Mathf.Clamp(p.percent.Value, 0, 100) / 100, 1);
        }
    }

    /// <summary>The map of the hour, large, with who plays it.</summary>
    sealed class BigMap
    {
        readonly Group g;
        readonly Cover cover;
        readonly Badge badge;
        readonly Label by, byRight, name, facts;
        readonly PlayerRow[] rows = new PlayerRow[8];
        readonly Push back, ready, notReady;
        readonly Box ring;
        readonly Touch touch;
        string shown;
        public BigMap(Group on, IRoom room)
        {
            g = new Group(on);
            ring = new Box(g, 4.2f, 35.2f, 41.6f, 41.6f, Look.Ink, 1.8f);
            cover = new Cover(g, 5, 36, 40, 40);
            badge = new Badge(g);
            by = new Label(g); byRight = new Label(g, 110, 45.6f, 45, 5.2f, 5.2f, Align.Right, null, 3.8f);
            name = new Label(g); facts = new Label(g, Align.Left, Look.Muted);
            for (var i = 0; i < rows.Length; i++) rows[i] = new PlayerRow(g);
            back = new Push(g, "Go back in", 52, 61.6f, 56, 13, true, room.GoIn);
            ready = new Push(g, "Ready", 5, 66.5f, 40, 9.5f, true, () => room.ReadyUp(true));
            notReady = new Push(g, "Not ready", 5, 66.5f, 40, 9.5f, false, () => room.ReadyUp(false));
            touch = new Touch(g, 1, () => room.Choose(shown));
        }
        public bool On { set => g.On = value; }

        public void Show(View v, MatchMap m, Side[] sides)
        {
            // with more than four a team only your own side fits; the others are on the left screen
            shown = m.id;
            // the button stands under the cover, which makes room for it
            var me = v.Readying;
            ready.On = me?.readied == false;
            notReady.On = me?.readied == true;
            float side = me == null ? 40 : 28.5f, x0 = 25 - side / 2;
            cover.At(x0, 36, side, side); touch.At(x0, 36, side, side); ring.At(x0 - 0.8f, 35.2f, side + 1.6f, side + 1.6f);
            ring.On = v.Chosen == m;
            touch.On = v.Manage != null && v.Manage.can.Any(c => c.mapId == m.id);
            var players = v.Scene == Scene.Run ? v.Run.players : new List<RunPlayer>();
            var columns = sides.Select(s => players.Where(p => p.teamId == s.Team.id).ToList()).ToArray();
            var owner = new[] { sides[0], sides[1] };
            if (columns.Any(c => c.Count > 4))
            {
                var mine = v.Mine == sides[1].Team.id ? 1 : 0;
                owner[0] = owner[1] = sides[mine];
                var own = columns[mine];
                columns = new[] { own.Take((own.Count + 1) / 2).ToList(), own.Skip((own.Count + 1) / 2).ToList() };
            }
            var n = Math.Min(4, columns.Max(c => c.Count));
            var many = n > 2;

            cover.Show(m.hash);
            badge.Show(m, sides, 50, 36, many ? 7.4f : 6.8f);
            var left = m.order == null ? 50 : many ? 59.6f : 59;
            var word = Words.Map(m, sides, out _);
            var tint = word.Who?.Name ?? Look.Ink;
            by.On = !many; byRight.On = many;
            by.At(left, 36, 155 - left, 6.8f, 5.8f, 3.8f);
            by.Text = byRight.Text = word.ToString(); by.Color = byRight.Color = tint;
            if (many) { name.At(left, 36, 155 - left, 7.4f, 9.5f, 6); facts.At(50, 45.6f, 60, 5.2f, 5.2f, 3.8f); }
            else { name.At(50, 44, 105, 8.6f, 10.5f, 6.5f); facts.At(50, 53.4f, 105, 5.4f, 5.4f, 3.8f); }
            name.Text = m.name;
            facts.Text = Words.Facts(m);

            float top = many ? 53.4f : 60.6f, room = many ? 22.6f : 15.4f, high = n == 0 ? 0 : Mathf.Min(10, (room - 1.2f * (n - 1)) / n);
            for (var c = 0; c < 2; c++)
                for (var i = 0; i < 4; i++)
                {
                    var row = rows[c * 4 + i];
                    row.On = i < columns[c].Count;
                    if (i < columns[c].Count) row.Show(columns[c][i], owner[c], columns[c][i].id == v.You, 50 + c * 54, top + i * (high + 1.2f), 51, high);
                }
            back.On = v.Scene == Scene.Out;
        }
    }

    /// <summary>The last map and what everyone played, and what comes next.</summary>
    sealed class Between
    {
        readonly Group g, next, nextMap, nextStep;
        readonly Cover cover, nextCover;
        readonly Badge badge;
        readonly Label name, facts, nextName, difficulty, category, length, team, step;
        readonly Box[] strips = new Box[8];
        readonly Label[] names = new Label[8], scores = new Label[8];

        public Between(Group on)
        {
            g = new Group(on);
            new Box(g, 5, 36, 96, 40, Look.Card, 2);
            cover = new Cover(g, 8, 39, 14, 14);
            name = new Label(g, 25, 39, 73, 8, 7.6f, min: 5);
            facts = new Label(g, 25, 47.6f, 73, 4.8f, 4.8f, c: Look.Muted, min: 3.8f);
            for (var i = 0; i < 8; i++) { strips[i] = new Box(g); strips[i].Round = 0.6f; names[i] = new Label(g); scores[i] = new Label(g, Align.Right); }
            next = new Group(g, 104, 36);
            new Box(next, 0, 0, 51, 40, Look.Card, 2);
            new Label(next, 3, 2.6f, 20, 5.4f, 5.4f, c: Look.Muted).Text = "Next";
            nextMap = new Group(next);
            nextCover = new Cover(nextMap, 3, 9.4f, 17.6f, 17.6f);
            badge = new Badge(nextMap);
            difficulty = new Label(nextMap, 23, 9.6f, 26, 5.4f, 5, c: Look.Muted, min: 3.8f);
            category = new Label(nextMap, 23, 15.5f, 26, 5.4f, 5, c: Look.Muted, min: 3.8f);
            length = new Label(nextMap, 23, 21.4f, 26, 5.4f, 5, c: Look.Muted);
            nextName = new Label(nextMap, 3, 29.4f, 45, 7.4f, 7, min: 4.6f);
            nextStep = new Group(next);
            team = new Label(nextStep, 3, 13, 45, 9, 10, min: 5);
            step = new Label(nextStep, 3, 22.5f, 45, 9, 10);
        }
        public bool On { set => g.On = value; }

        public void Show(View v, Side[] sides)
        {
            var m = v.Last;
            cover.Show(m.hash); name.Text = m.name; facts.Text = Words.Facts(m);
            var columns = sides.Select(s => m.scores.Where(x => x.teamId == s.Team.id).ToList()).ToArray();
            var n = Math.Max(1, Math.Min(4, columns.Max(c => c.Count)));
            float high = Mathf.Min(8.6f, 17.4f / n), size = Mathf.Min(6, Mathf.Max(3.6f, high * 0.72f));
            for (var c = 0; c < 2; c++)
                for (var i = 0; i < 4; i++)
                {
                    var k = c * 4 + i;
                    var on = i < columns[c].Count;
                    strips[k].On = names[k].On = scores[k].On = on;
                    if (!on) continue;
                    float x = 8 + c * 47, y = 56.4f + i * high;
                    strips[k].At(x, y + 0.5f, 1.4f, high - 1.4f); strips[k].Color = sides[c].Line;
                    names[k].At(x + 3.2f, y, 23, high, size, 3.6f);
                    names[k].Text = sides[c].Team.players.FirstOrDefault(p => p.id == columns[c][i].playerId)?.name ?? "";
                    scores[k].At(x + 26.5f, y, 16.5f, high, size, 3.6f);
                    scores[k].Text = Words.Percent(columns[c][i].accuracy);
                    names[k].Color = scores[k].Color = m.winnerId == null || m.winnerId == sides[c].Team.id ? Look.Ink : Look.Muted;
                }
            var turn = v.Match.turn;
            // whose turn it is after the map just played is known before anyone has closed its scores
            var picks = turn != null && !(v.Map(turn.waitingForMapId) is MatchMap w && !View.Done(w)) ? sides.FirstOrDefault(s => s.Team.id == turn.teamId) : null;
            var to = picks == null ? v.Next : null;
            next.On = picks != null || to != null;
            nextStep.On = picks != null;
            nextMap.On = to != null;
            if (picks != null) { team.Text = picks.Team.name; team.Color = picks.Name; step.Text = Words.Step(turn); }
            if (to == null) return;
            nextCover.Show(to.hash); badge.Show(to, sides, 3.6f, 10, 5.6f);
            difficulty.Text = Words.Difficulty(to);
            // no gap where a map has no category
            category.Text = to.category ?? Words.Length(to.duration);
            length.Text = to.category == null ? "" : Words.Length(to.duration);
            nextName.Text = to.name;
        }
    }

    public sealed class CentreScreen
    {
        readonly Group g, code;
        readonly Art logo, wordmark;
        readonly Head head, over;
        readonly Label status, label, digits, where, you, team, below;
        readonly TeamNote note;
        readonly Group me, lost;
        readonly Box panel;
        readonly Push back;
        readonly Tile[] tiles = new Tile[12];
        readonly BigMap map;
        readonly Between between;
        readonly Push take, matches, watch, setup;
        readonly Pages pages;

        public CentreScreen(Group on, IRoom room)
        {
            g = on;
            panel = new Box(g, 0, 0, 160, 80, Look.Panel, 4);
            back = new Push(g, "Back", 5, 5, 14, 11, false, room.Back);
            // under Back: beside it there is no room next to a long team name
            matches = new Push(g, "Matches", 5, 17.4f, 20, 9, false, room.Home);
            watch = new Push(g, "Watch", 5, 17.4f, 20, 9, true, room.Watch);
            setup = new Push(g, "Settings", 135, 17.4f, 20, 9, false, room.Setup);
            logo = new Art(g, "logo", 0, 0, 0, 0);
            wordmark = new Art(g, "wordmark", 37, 7.6f, 36.7f, 5.8f);
            head = new Head(g, false); over = new Head(g, true);
            status = new Label(g, Align.Center);

            code = new Group(g);
            label = new Label(code, 5, 23, 150, 8, 8, Align.Center, min: 5);
            digits = new Label(code, Align.Center);
            where = new Label(code, 5, 64, 150, 8, 7, Align.Center, min: 4);

            me = new Group(g);
            note = new TeamNote(me, false);
            you = new Label(me); team = new Label(me);
            below = new Label(g, Align.Center);

            for (var i = 0; i < tiles.Length; i++) tiles[i] = new Tile(g, room.Choose);
            map = new BigMap(g, room);
            between = new Between(g);
            take = new Push(g, "Use this game", 50, 46, 60, 13, true, room.Take);
            pages = new Pages(g, room);

            lost = new Group(g);
            new Box(lost, 126.5f, 5, 28.5f, 8, Look.WarnGround, 1.6f);
            new Box(lost, 128.9f, 8, 2, 2, Look.Warn, 1);
            new Label(lost, 132.1f, 5, 22, 8, 4.6f, c: Look.Warn).Text = "Reconnecting";
        }

        public void Show(View v)
        {
            var scene = v.Scene;
            var match = scene >= Scene.Out;
            var sides = v.Match != null && v.Match.teams.Count > 1 ? Side.Of(v.Match) : null;
            var page = scene >= Scene.Typing && !match;
            var low = scene == Scene.Watching;
            pages.Show(v, scene);
            panel.On = back.On = !low;
            matches.On = v.CanLook && !page;
            watch.On = match && (v.CanWatch || v.Play != null);
            setup.On = v.CanSetup;
            lost.On = !v.connected && !low && scene != Scene.Connecting && scene != Scene.TooOld;
            // the arrows of a long list are where it stands else
            lost.At(page ? -50.5f : 0, page ? 1.5f : 0);
            wordmark.On = !match && !low && scene != Scene.Tournament;
            // in a match the names need the room beside the button, and what is lost stands where the logo is
            logo.At(match ? 144 : 23, 5, 11, 11);
            logo.On = !low && scene != Scene.Tournament && (!match || !lost.On);
            head.On = match && scene != Scene.Over;
            over.On = scene == Scene.Over;
            if (match) (scene == Scene.Over ? over : head).Show(sides, v.Mine, lost.On, matches.On || watch.On || setup.On);
            code.On = scene == Scene.Code || scene == Scene.Asked || (scene == Scene.Connecting && !v.linked);
            status.On = !code.On && !page;
            me.On = scene == Scene.NoMatch;
            below.On = scene == Scene.NoMatch || scene == Scene.TooOld;
            take.On = scene == Scene.Other;
            if (code.On) Code(v, scene);
            else if (!match && !page) Plain(v, scene);

            var pool = scene == Scene.Pool ? Pool(v.Match) : scene == Scene.Over ? Played(v.Match) : new List<MatchMap>();
            var two = scene == Scene.Pool && pool.Count > 7;
            if (match)
            {
                // as wide as the button beside it leaves it, and still in the middle
                float left = matches.On || watch.On || setup.On ? 27 : 2, wide = 160 - 2 * left;
                if (scene == Scene.Over) status.At(2, 35.5f, 156, 12, 11, 5.5f);
                else if (two) status.At(left, 19.6f, wide, 9, 8, 5);
                else status.At(left, 22, wide, 11, 9.5f, 5);
                status.Line = Words.Status(v, sides, DateTime.Now);
            }
            Tiles(v, pool, sides, scene == Scene.Over ? Tile.As.Played : two ? Tile.As.Wide : Tile.As.Tall);

            // before the first result there is only the map to come
            var ahead = scene == Scene.Between && v.Last == null;
            between.On = scene == Scene.Between && !ahead;
            if (scene == Scene.Between && !ahead) between.Show(v, sides);
            var big = scene == Scene.Run || scene == Scene.Out ? v.Now : ahead ? v.Next : null;
            map.On = big != null;
            if (big != null) map.Show(v, big, sides);
        }

        void Code(View v, Scene scene)
        {
            label.Text = scene == Scene.Asked ? "Code used by " + v.askedBy : scene == Scene.Code ? "Link code" : "";
            digits.Space = scene == Scene.Code ? 5 : 0;
            if (scene == Scene.Code) digits.At(0, 34, 160, 24, 32);
            else digits.At(5, 36, 150, 14, 14);
            digits.Text = scene == Scene.Asked ? "Waiting for approval" : scene == Scene.Connecting ? "Connecting" : v.code.Length == 6 ? v.code.Substring(0, 3) + " " + v.code.Substring(3) : v.code;
            where.On = scene == Scene.Code; where.Text = "Enter at " + v.host;
        }

        void Plain(View v, Scene scene)
        {
            if (scene == Scene.Other || scene == Scene.TooOld) status.At(5, 27, 150, 11, 11);
            else status.At(5, 30, 150, 12, 12);
            status.Text = scene == Scene.TooOld ? "Update One Fifteen" : scene == Scene.Other ? "Another game is in use" : scene == Scene.NoMatch ? "No match right now" : "Connecting";
            if (scene == Scene.TooOld) { below.At(5, 46, 150, 8, 7); below.Text = v.host; below.Color = Look.Ink; }
            if (scene != Scene.NoMatch) return;
            below.At(5, 61, 150, 6, 5.4f, 3.8f); below.Text = v.state.@event?.name ?? ""; below.Color = Look.Muted;

            // the note, the name and the team stand in the middle together, however long they are
            var y = v.state.you;
            var has = y.teamName != null;
            float size = 6.5f, gap = has ? 3 : 0, a = Label.Width(y.name, size), b = has ? Label.Width(y.teamName, size) : 0, lead = has ? 10.5f : 0;
            if (a + b + gap + lead > 146) { var k = (146 - gap - lead) / (a + b); size *= k; a *= k; b *= k; }
            var x = 80 - (a + b + gap + lead) / 2;
            note.Show(Side.Alone(y), has ? x : -100, 49, 7.5f);
            you.At(x + lead, 49, a + 2, 7.5f, size, 3.6f); you.Text = y.name;
            team.On = has; team.At(x + lead + a + gap, 49, b + 2, 7.5f, size, 3.6f); team.Text = y.teamName ?? "";
            if (has) team.Color = Side.Alone(y).Name;
        }

        static List<MatchMap> Pool(Match m) => (m.maps.Count > 12 ? m.maps.Where(x => x.status != "banned") : m.maps).Take(12).ToList();
        static List<MatchMap> Played(Match m) => m.maps.Where(View.Done).OrderBy(x => x.order ?? 99).Take(12).ToList();

        void Tiles(View v, List<MatchMap> maps, Side[] sides, Tile.As kind)
        {
            var n = maps.Count;
            var columns = kind != Tile.As.Wide ? Math.Max(1, n) : n <= 8 ? 4 : n <= 10 ? 5 : 6;
            float gap = kind == Tile.As.Tall ? 1.4f : 2, y0 = kind == Tile.As.Wide ? 29.6f : kind == Tile.As.Tall ? 35 : 51, h = kind == Tile.As.Wide ? 22.7f : kind == Tile.As.Tall ? 41 : 25;
            var w = (150 - gap * (columns - 1)) / columns;
            if (kind != Tile.As.Wide) w = Mathf.Min(26, w);
            for (var i = 0; i < tiles.Length; i++)
            {
                tiles[i].On = i < n;
                if (i >= n) continue;
                var row = i / columns;
                var inRow = Math.Min(columns, n - row * columns);
                tiles[i].Show(maps[i], sides, kind, 80 - (w * inRow + gap * (inRow - 1)) / 2 + i % columns * (w + gap), y0 + row * (h + 2), w, h);
                var map = maps[i].id;
                tiles[i].Offer((v.Manage != null && v.Manage.can.Any(c => c.mapId == map)) || (v.Opened != null && maps[i].plays?.Count > 0), (v.Play ?? v.Chosen) == maps[i]);
            }
        }
    }

    /// <summary>Who you are, which site this is, and who is in the match.</summary>
    public sealed class LeftScreen
    {
        readonly Group g, sure, cards, site;
        readonly Box panel, dark;
        readonly Label @event, you, question, siteName, siteHost, updating;
        readonly Push notYou, siteButton, update;
        readonly SiteList list;
        readonly TeamNote[] notes = new TeamNote[2];
        readonly Label[] teams = new Label[2];
        readonly Box[] grounds = new Box[2];
        readonly Label[,] players = new Label[2, 8];
        readonly Face[,] faces = new Face[2, 8];
        bool asking;

        public LeftScreen(Group on, IRoom room)
        {
            g = new Group(on);
            panel = new Box(g, 0, 0, 78, 80, Look.Panel, 4);
            @event = new Label(g, 5, 5, 68, 5, 5, c: Look.Muted, min: 3.8f);
            update = new Push(g, "Update now", 44, 3.2f, 28, 8.6f, true, room.UpdateNow);
            updating = new Label(g, 42, 5, 31, 5, 4.6f, Align.Right, min: 3.6f);
            you = new Label(g, 5, 12.5f, 37, 11, 12, min: 5);
            notYou = new Push(g, "Not you?", 44, 13, 28, 10, false, () => Ask(true));
            site = new Group(g);
            siteName = new Label(site); siteHost = new Label(site, c: Look.Muted);
            siteButton = new Push(site, "Site", 44, 0, 28, 8.6f, false, () => room.ShowSites(true));
            cards = new Group(g);
            for (var c = 0; c < 2; c++)
            {
                grounds[c] = new Box(cards); grounds[c].Round = 1.6f; grounds[c].Color = Look.Card;
                notes[c] = new TeamNote(cards, false);
                teams[c] = new Label(cards);
                for (var i = 0; i < 8; i++) { faces[c, i] = new Face(cards); players[c, i] = new Label(cards); }
            }
            list = new SiteList(on, room);
            sure = new Group(on);
            dark = new Box(sure, 0, 0, 78, 80, new Color(0, 0, 0, 0.5f), 4);
            new Box(sure, 3, 31, 72, 46, Look.Edge, 3);
            new Box(sure, 3.4f, 31.4f, 71.2f, 45.2f, Look.Raised, 2.6f);
            question = new Label(sure, 5, 35.5f, 68, 9, 9, Align.Center, min: 5);
            new Label(sure, 5, 46, 68, 6, 5.4f, Align.Center, Look.Muted).Text = "Unlinks this game";
            new Push(sure, "Keep", 9, 59, 28, 11, false, () => Ask(false));
            new Push(sure, "Unlink", 41, 59, 28, 11, false, () => { Ask(false); room.Unlink(); });
            Ask(false);
        }

        public void Ask(bool on) { asking = on; sure.On = on; notYou.On = !on && known; siteButton.On = !on && canMove; siteHost.On = !on; }
        bool canMove, known;

        public void Show(View v)
        {
            known = v.linked && v.tooOld == null && v.state?.you != null;
            canMove = !v.busy;
            // before there is a player there is still the site, on a panel no higher than it needs
            g.On = known || v.HasSites;
            list.On = (v.open.sites && v.HasSites) || v.AskLogs || v.AskUpdates;
            if (!known) Ask(false); else Ask(asking);
            if (list.On) { g.On = false; list.Show(v); return; }
            if (!g.On) return;
            panel.At(0, known ? 0 : 29, 78, known ? 80 : 22);
            @event.On = you.On = known;
            // a newer version, where everyone sees it
            update.On = known && v.CanUpdate; update.Text = v.updating == "failed" ? "Try again" : "Update now";
            updating.On = known && (v.ready != null || v.updating == "now");
            updating.Text = v.ready != null ? "Restart to update" : "Updating"; updating.Color = v.ready != null ? Look.Good : Look.Muted;
            @event.At(5, 5, update.On || updating.On ? 36 : 68, 5, 5, 3.8f);
            site.On = v.HasSites;
            if (site.On)
            {
                site.At(0, known ? 25 : 35.7f);
                var named = !string.IsNullOrWhiteSpace(v.site?.name);
                siteName.On = named;
                siteName.At(5, 0, 37, 4.6f, 5, 3.8f); siteName.Text = v.site?.name ?? "";
                siteHost.At(5, named ? 4.8f : 2, 37, 4.4f, 4.2f, 3.6f); siteHost.Text = v.host;
            }
            cards.On = known && v.Match != null && v.Match.teams.Count > 1;
            if (!known) return;
            @event.Text = v.Event ?? "";
            you.Text = v.state.you.name;
            question.Text = "Not " + v.state.you.name + "?";
            if (!cards.On) return;
            var sides = Side.Of(v.Match);
            // lower where the site stands above them
            float top = site.On ? 37 : 31, high = 75 - top, first = site.On ? 12 : 14, room = site.On ? 25 : 29;
            for (var c = 0; c < 2; c++)
            {
                var x = 5 + c * 34.5f;
                grounds[c].At(x, top, 33.5f, high);
                notes[c].Show(sides[c], x + 3, top + (site.On ? 2.4f : 3), 7);
                teams[c].At(x + 12, top + (site.On ? 2.4f : 3), 20, 7, 6.4f, 4);
                teams[c].Text = sides[c].Team.name; teams[c].Color = sides[c].Name;
                var all = sides[c].Team.players;
                var row = Mathf.Min(7.4f, room / Math.Max(1, Math.Min(8, all.Count)));
                for (var i = 0; i < 8; i++)
                {
                    players[c, i].On = i < all.Count;
                    if (i >= all.Count) { faces[c, i].Off(); continue; }
                    float d = Mathf.Min(6, row - 0.6f), tall = 7 * row / 7.4f;
                    faces[c, i].Show(all[i].name, all[i].picture, x + 2.4f, top + first + i * row + (tall - d) / 2, d);
                    players[c, i].At(x + d + 3.8f, top + first + i * row, 28.4f - d, tall, Mathf.Max(3.6f, 6 * row / 7.4f), 3.6f);
                    players[c, i].Text = all[i].name;
                }
            }
        }
    }

    /// <summary>The maps in the order they are played, with what became of them. For an organiser, what they can do instead.</summary>
    public sealed class RightScreen
    {
        sealed class Row
        {
            public Group g; public Box card; public Cover cover; public Badge badge; public Label name, first, second, word;
            public Row(Group on)
            {
                g = new Group(on);
                card = new Box(g); card.Round = 1.6f; card.Color = Look.Card;
                cover = new Cover(g); badge = new Badge(g);
                name = new Label(g); first = new Label(g); second = new Label(g); word = new Label(g, Align.Right);
            }
        }
        readonly Group g;
        readonly Row[] rows = new Row[9];

        readonly Organiser organiser;

        public RightScreen(Group on, IRoom room)
        {
            organiser = new Organiser(on, room);
            g = new Group(on);
            new Box(g, 0, 0, 78, 80, Look.Panel, 4);
            new Label(g, 5, 5, 60, 7, 7).Text = "Maps";
            for (var i = 0; i < rows.Length; i++) rows[i] = new Row(g);
        }

        public void Show(View v)
        {
            var runs = v.linked && v.tooOld == null && v.Manage != null && v.Match != null && v.Match.teams.Count > 1;
            organiser.On = runs;
            if (runs) { g.On = false; organiser.Show(v); return; }
            var m = v.linked && v.tooOld == null && v.Match != null && v.Match.teams.Count > 1 ? v.Match : null;
            var maps = m == null || m.maps.All(x => x.order == null) ? new List<MatchMap>()
                : m.maps.Where(x => x.order != null || x.status == "tiebreaker").OrderBy(x => x.order ?? 99).ToList();
            // the last ones, if there are ever more
            if (maps.Count > rows.Length) maps = maps.Skip(maps.Count - rows.Length).ToList();
            g.On = maps.Count > 0;
            if (!g.On) return;
            var sides = Side.Of(m);
            var full = maps.Count <= 3;
            var h = full ? 19.5f : Mathf.Min(19.5f, 62.5f / maps.Count - 1.4f);
            for (var i = 0; i < rows.Length; i++)
            {
                var r = rows[i];
                r.g.On = i < maps.Count;
                if (i >= maps.Count) continue;
                var x = maps[i];
                r.g.At(4, 15.5f + i * (h + 1.4f));
                r.card.At(0, 0, 70, h);
                // the number is on the cover, or before it where the cover is too small for that
                float edge = full ? 2 : Mathf.Min(1, h * 0.1f), cs = h - 2 * edge, bs = Mathf.Min(6, cs), at = full ? edge : edge + bs + 1, left = at + cs + 2.5f;
                r.cover.At(at, edge, cs, cs); r.cover.Show(x.hash);
                if (full) r.badge.Show(x, sides, edge + 0.6f, edge + 0.6f, 5);
                else r.badge.Show(x, sides, edge, (h - bs) / 2, bs);
                var word = Words.Map(x, sides, out var alone);
                var tint = word.Who?.Name ?? Look.Ink;
                r.first.On = r.second.On = full;
                r.word.On = !full;
                r.name.Text = x.name;
                if (!full)
                {
                    var say = Label.Width(word.ToString(), 4.4f) <= 24 ? word.ToString() : alone ?? word.Text;
                    var wide = Label.Width(say, 4.4f) + 0.5f;
                    r.word.At(68 - wide, 0, wide, h, 4.4f, 3.6f); r.word.Text = say; r.word.Color = tint;
                    var room = 68 - wide - 2 - left;
                    if (h >= 6.8f) Tile.Fit(r.name, x.name, left, 0, room, h, Mathf.Min(5.4f, h * 0.8f), Mathf.Min(4.4f, h * 0.5f), 3.2f);
                    else r.name.At(left, 0, room, h, Mathf.Min(5.4f, h * 0.8f), 3.8f);
                    continue;
                }
                r.name.At(20, 2.2f, 48, 5.6f, 5.8f, 4.2f);
                var played = View.Done(x) && x.scores.Count > 0;
                r.first.At(20, played ? 8.4f : 8.6f, 48, 4.6f, played ? 4.4f : 4.6f, 3.6f);
                r.second.At(20, played ? 13.4f : 13.2f, 48, 4.6f, played ? 4.4f : 4.6f, 3.6f);
                r.first.Text = played ? Scores(x, sides[0]) : Words.Facts(x);
                r.second.Text = played ? Scores(x, sides[1]) : word.ToString();
                r.first.Color = played && x.winnerId == sides[0].Team.id ? sides[0].Name : Look.Muted;
                r.second.Color = played ? x.winnerId == sides[1].Team.id ? sides[1].Name : Look.Muted : tint;
            }
        }

        static string Scores(MatchMap m, Side s) => string.Join("    ", m.scores.Where(x => x.teamId == s.Team.id)
            .Select(x => (s.Team.players.FirstOrDefault(p => p.id == x.playerId)?.name ?? "") + " " + Words.Percent(x.accuracy, "")));
    }
}
