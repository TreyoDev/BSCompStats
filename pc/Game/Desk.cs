using System.Collections.Generic;
using System.Linq;
using OneFifteen.Core;
using UnityEngine;

namespace OneFifteen
{
    /// <summary>What the viewer in a map has in front of them: who is who, from where to look, and for a play that is over, its time. 160 by 48.</summary>
    sealed class Desk
    {
        sealed class Chip
        {
            readonly Group g;
            readonly Box back, line;
            readonly Label name, numbers;
            readonly Touch touch;
            public Chip(Group on, System.Action pressed)
            {
                g = new Group(on);
                back = new Box(g); back.Round = 1.6f;
                line = new Box(g, Corners.AtLeft); line.Round = 1.6f;
                name = new Label(g);
                numbers = new Label(g, Align.Left, Look.Muted);
                touch = new Touch(g, 1.6f, pressed);
            }
            public bool On { set => g.On = value; }
            public void Show(WatchPlayer p, Side side, bool chosen, float x, float y, float w, float h)
            {
                back.At(x, y, w, h); back.Color = chosen ? Look.Raised : Look.Card;
                line.At(x, y, 1.6f, h); line.Color = side?.Line ?? Look.Muted;
                name.At(x + 4, y + 1.6f, w - 6, 5, 5, 3.6f); name.Text = p.name; name.Color = side?.Name ?? Look.Ink;
                numbers.At(x + 4, y + 7.6f, w - 6, 3.6f, 3.8f, 3.6f); numbers.Text = Numbers(p);
                touch.At(x, y, w, h);
            }
        }

        public static string Numbers(WatchPlayer p) => p.waiting ? "Waiting" : p.score == 0 && p.misses == 0 ? "" : Words.Percent(p.accuracy) + "   " + (p.failed ? "Failed" : p.misses == 0 ? "No misses" : p.misses == 1 ? "1 miss" : p.misses + " misses");

        static readonly (Seen seen, string words)[] Ways = { (Seen.All, "Everyone"), (Seen.Behind, "Behind"), (Seen.Shoulder, "Shoulder"), (Seen.Side, "Side"), (Seen.Place, "Their spot"), (Seen.Eyes, "Their eyes") };
        readonly Label song, time;
        readonly Chip[] chips = new Chip[HallNow.Most];
        readonly Push[] on = new Push[6], off = new Push[6];
        readonly Group wound;
        readonly Push hold, go;
        readonly Box all, past;

        public Desk(Group g, IDesk to)
        {
            new Box(g, 0, 0, 160, 48, Look.Panel, 4);
            song = new Label(g, 6, 3.4f, 84, 5, 5, min: 3.6f);
            for (var i = 0; i < chips.Length; i++) { var n = i; chips[i] = new Chip(g, () => to.Look(n)); }
            for (var i = 0; i < 6; i++)
            {
                var how = Ways[i].seen;
                on[i] = new Push(g, Ways[i].words, 5 + i * 21.8f, 34, 20.6f, 10, true, () => to.Look(how));
                off[i] = new Push(g, Ways[i].words, 5 + i * 21.8f, 34, 20.6f, 10, false, () => to.Look(how));
            }
            new Push(g, "Leave", 137, 34, 18, 10, false, to.Leave);
            time = new Label(g, 126, 3.4f, 29, 5, 4.4f, Align.Right, Look.Muted, 3.4f);
            wound = new Group(g);
            new Push(wound, "-10", 66, 2.4f, 11, 7, false, () => to.Wind(-10));
            hold = new Push(wound, "Stop", 78, 2.4f, 14, 7, false, to.Hold);
            go = new Push(wound, "Play", 78, 2.4f, 14, 7, false, to.Hold);
            new Push(wound, "+10", 93, 2.4f, 11, 7, false, () => to.Wind(10));
            all = new Box(wound, 106, 5.2f, 26, 1.4f, Look.Edge, 0.7f);
            past = new Box(wound, 106, 5.2f, 0, 1.4f, Look.Ink, 0.7f);
        }

        public void Show(HallNow h, Side[] sides)
        {
            song.At(6, 3.4f, h.live ? 110 : 58, 5, 5, 3.6f);
            song.Text = h.song ?? "";
            time.Text = h.live ? string.IsNullOrEmpty(h.status) ? "Live" : h.status : Words.Length(h.time) + " / " + Words.Length(h.length);
            wound.On = !h.live;
            hold.On = !h.still; go.On = h.still;
            past.At(106, 5.2f, h.length > 0 ? 26 * Mathf.Clamp01((float)(h.time / h.length)) : 0, 1.4f);
            var n = Mathf.Min(h.players.Count, chips.Length);
            var w = n == 0 ? 0 : (150 - (n - 1) * 1.6f) / n;
            for (var i = 0; i < chips.Length; i++)
            {
                chips[i].On = i < n;
                if (i < n) chips[i].Show(h.players[i], sides?.FirstOrDefault(s => s.Team.id == h.players[i].teamId), h.seen != Seen.All && h.who == i, 5 + i * (w + 1.6f), 13, w, 14);
            }
            for (var i = 0; i < 6; i++) { on[i].On = h.seen == Ways[i].seen; off[i].On = h.seen != Ways[i].seen; }
        }
    }
}
