using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using OneFifteen.Core;

/// <summary>Draws the stage of Game/Stage.cs without the game, with the same sums and sizes: what somebody standing sees, somebody sitting, and all of it from the side.</summary>
static class StagePaper
{
    struct V { public double x, y, z; public V(double x, double y, double z) { this.x = x; this.y = y; this.z = z; } }
    static V Plus(V a, V b) => new V(a.x + b.x, a.y + b.y, a.z + b.z);
    static V Minus(V a, V b) => new V(a.x - b.x, a.y - b.y, a.z - b.z);
    static V Cross(V a, V b) => new V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
    static double Dot(V a, V b) => a.x * b.x + a.y * b.y + a.z * b.z;
    static V By(in Place q, V v)
    {
        var u = new V(q.qx, q.qy, q.qz);
        var t = Cross(u, v);
        t = new V(t.x * 2, t.y * 2, t.z * 2);
        return Plus(Plus(v, new V(t.x * q.qw, t.y * q.qw, t.z * q.qw)), Cross(u, t));
    }

    sealed class Face { public V[] at; public string color; public double far; }

    static string N(double v) => v.ToString("0.##", CultureInfo.InvariantCulture);
    static string Shade(string c, double by) => "#" + string.Concat(Enumerable.Range(0, 3).Select(i => ((int)(Convert.ToInt32(c.Substring(1 + i * 2, 2), 16) * by)).ToString("x2")));

    public static void Draw(Timeline[] lines, double t, string file)
    {
        string[] teams = { "#8a1f35", "#8a1f35", "#2f6fd0", "#2f6fd0" };
        var faces = new List<Face>();
        var words = new List<(V at, string text)>();
        var notes = new Note[128];
        var blocks = new Block[64];
        for (var i = 0; i < lines.Length; i++)
        {
            var seat = Lane.At(i, lines.Length);
            double a = seat.turn * Math.PI / 180, sin = Math.Sin(a), cos = Math.Cos(a);
            double up = seat.tilt * Math.PI / 180;
            V Tilted(V p) => new V(p.x, p.y * Math.Cos(up) + p.z * Math.Sin(up), p.z * Math.Cos(up) - p.y * Math.Sin(up));
            V Room(V p) => Turned(Tilted(p));
            V Turned(V p) => new V(seat.x + Lane.Scale * (p.x * cos + p.z * sin), seat.y + Lane.Scale * p.y, seat.z + Lane.Scale * (p.z * cos - p.x * sin));
            void Face(string color, params V[] at) => faces.Add(new Face { at = at.Select(Room).ToArray(), color = color });
            void Box(V m, double w, double h, double d, Func<V, V> turn, string front, string side)
            {
                V C(int x, int y, int z) => Plus(m, turn(new V(x * w / 2, y * h / 2, z * d / 2)));
                Face(front, C(-1, -1, -1), C(-1, 1, -1), C(1, 1, -1), C(1, -1, -1));
                Face(side, C(1, -1, 1), C(1, 1, 1), C(-1, 1, 1), C(-1, -1, 1));
                foreach (var s in new[] { -1, 1 })
                {
                    Face(side, s < 0 ? new[] { C(-1, -1, 1), C(-1, 1, 1), C(-1, 1, -1), C(-1, -1, -1) } : new[] { C(1, -1, -1), C(1, 1, -1), C(1, 1, 1), C(1, -1, 1) });
                    Face(side, s < 0 ? new[] { C(-1, -1, 1), C(-1, -1, -1), C(1, -1, -1), C(1, -1, 1) } : new[] { C(-1, 1, -1), C(-1, 1, 1), C(1, 1, 1), C(1, 1, -1) });
                }
            }
            Func<V, V> same = v => v;
            var team = teams[i];
            // floor, in pieces so that what stands on it is sorted rightly
            for (double z = Lane.Near; z < Lane.Far; z += 0.5)
                foreach (var (x, w, c) in new[] { (0.0, Lane.Wide - 0.16, Shade(team, 0.4)), (-Lane.Wide / 2 + 0.04, 0.08, team), (Lane.Wide / 2 - 0.04, 0.08, team) })
                    faces.Add(new Face { at = new[] { new V(x - w / 2, 0, z), new V(x - w / 2, 0, z + 0.5), new V(x + w / 2, 0, z + 0.5), new V(x + w / 2, 0, z) }.Select(Room).ToArray(), color = c, far = 100 });
            var start = lines[i].Start;
            var colors = new[] { start?.left ?? Lane.Left, start?.right ?? Lane.Right };
            var n = Lane.All(lines[i], t, start?.jumpDistance ?? 0, 0, notes, blocks);
            for (var k = 0; k < n; k++)
            {
                var b = blocks[k];
                double r = b.turn * Math.PI / 180, s = b.size * Lane.BlockSize;
                V Rolled(V v) => new V(v.x * Math.Cos(r) - v.y * Math.Sin(r), v.x * Math.Sin(r) + v.y * Math.Cos(r), v.z);
                var m = new V(b.x, b.y, b.z);
                if (b.what >= Block.What.Flash) { var c = b.what == Block.What.Flash ? "#ffffff" : "#ff8088"; Box(m, s, s, 0.02, Rolled, c, c); continue; }
                var color = b.what == Block.What.Bomb ? "#4a4a4a" : colors[b.side];
                if (b.faded) color = Shade(color, 0.35);
                Box(m, s, b.what == Block.What.Link ? s * 0.35 : s, b.size * Lane.BlockDeep, Rolled, color, Shade(color, 0.6));
                var z = -b.size * Lane.BlockDeep / 2 - 0.01;
                V On(double x, double y) => Plus(m, Rolled(new V(x * s, y * s, z)));
                if (b.what == Block.What.Arrow) Face("#ffffff", On(-0.36, 0.38), On(0.36, 0.38), On(0, 0.06));
                else if (b.what != Block.What.Bomb) { var d = b.what == Block.What.Dot ? 0.17 : 0.1; Face("#ffffff", Enumerable.Range(0, 8).Select(q => On(-Math.Cos(q * Math.PI / 4) * d, Math.Sin(q * Math.PI / 4) * d)).ToArray()); }
            }
            var f = default(Frame);
            if (lines[i].Pose(t, ref f))
            {
                var head = f.head;
                Box(new V(head.x, head.y, head.z), Lane.HeadWide, Lane.HeadHigh, Lane.HeadWide, v => By(head, v), "#d8d8d8", "#8a8a8a");
                foreach (var side in new[] { 0, 1 })
                {
                    var h = side == 0 ? f.left : f.right;
                    var from = new V(h.x, h.y, h.z);
                    Box(Plus(from, By(h, new V(0, 0, Lane.Blade / 2 + 0.05))), Lane.BladeThick, Lane.BladeThick, Lane.Blade, v => By(h, v), colors[side], Shade(colors[side], 0.8));
                    Box(from, 0.05, 0.05, 0.2, v => By(h, v), "#c4c4c4", "#808080");
                    V tip = default, root = default;
                    for (var k = 0; k < Lane.Trail; k++)
                    {
                        if (!lines[i].Pose(t - k * Lane.TrailStep, ref f)) break;
                        var g = side == 0 ? f.left : f.right;
                        var o = new V(g.x, g.y, g.z);
                        V tip2 = Plus(o, By(g, new V(0, 0, Lane.Blade))), root2 = Plus(o, By(g, new V(0, 0, 0.4 + 0.6 * k / (Lane.Trail - 1) * Lane.Blade)));
                        if (k > 0) { Face(Shade(colors[side], 0.45), tip, tip2, root2, root); Face(Shade(colors[side], 0.45), root, root2, tip2, tip); }
                        tip = tip2; root = root2;
                    }
                }
            }
            words.Add((Room(new V(0, Lane.Name, 0)), "Player " + (i + 1)));
        }

        var svg = new StringBuilder("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1400\" height=\"1750\"><rect width=\"1400\" height=\"1750\" fill=\"#101014\"/>\n");
        View(svg, faces, words, new V(0, 1.65, 0), 0, "Standing, eyes at 1.65 m. The outline is the menu's screen, the grey the board for two a team");
        View(svg, faces, words, new V(0, 1.2, 0), 620, "Sitting, eyes at 1.20 m");
        // from the left side, flat
        svg.Append("<g transform=\"translate(0 1240)\"><text x=\"20\" y=\"30\" fill=\"#c4c4c4\" font-size=\"18\">From the side, 0.5 m between the lines</text>");
        double X(double z) => 60 + z * 260;
        double Y(double y) => 480 - y * 170;
        for (var z = 0.0; z <= 5; z += 0.5) svg.Append("<path d=\"M" + N(X(z)) + " 40V480\" stroke=\"#2a2a30\"/>");
        foreach (var f in faces.OrderByDescending(f => f.at.Average(p => p.x))) svg.Append("<path d=\"M" + string.Join("L", f.at.Select(p => N(X(p.z)) + " " + N(Y(p.y)))) + "Z\" fill=\"" + f.color + "\"/>");
        svg.Append("<path d=\"M" + N(X(4.35)) + " " + N(Y(0.08)) + "V" + N(Y(2.48)) + "\" stroke=\"#5fd787\" stroke-width=\"3\"/><circle cx=\"60\" cy=\"" + N(Y(1.65)) + "\" r=\"6\" fill=\"#5fd787\"/></g></svg>");
        File.WriteAllText(file, svg.ToString());
    }

    static void View(StringBuilder svg, List<Face> faces, List<(V at, string text)> words, V eye, double down, string title)
    {
        const double wide = 760, tilt = 0.12;
        (double x, double y, double z) See(V p)
        {
            var d = Minus(p, eye);
            // looking down a little
            double y = d.y * Math.Cos(tilt) + d.z * Math.Sin(tilt), z = d.z * Math.Cos(tilt) - d.y * Math.Sin(tilt);
            return (700 + d.x / z * wide, 300 - y / z * wide, z);
        }
        string Path(IEnumerable<V> at) => "M" + string.Join("L", at.Select(p => { var s = See(p); return N(s.x) + " " + N(s.y); })) + "Z";
        svg.Append("<g transform=\"translate(0 " + N(down) + ")\"><clipPath id=\"c" + N(down) + "\"><rect width=\"1400\" height=\"610\"/></clipPath><g clip-path=\"url(#c" + N(down) + ")\"><text x=\"20\" y=\"30\" fill=\"#c4c4c4\" font-size=\"18\">" + title + "</text>");
        svg.Append("<path d=\"" + Path(new[] { new V(-2.4, 0.08, 4.35), new V(-2.4, 2.48, 4.35), new V(2.4, 2.48, 4.35), new V(2.4, 0.08, 4.35) }) + "\" fill=\"#18181c\" stroke=\"#5fd787\"/><path d=\"" + Path(new[] { new V(-2.4, 0.08, 4.35), new V(-2.4, 1.3, 4.35), new V(2.4, 1.3, 4.35), new V(2.4, 0.08, 4.35) }) + "\" fill=\"#2a2a2a\"/>");
        foreach (var f in faces.Where(f => { var out_ = Cross(Minus(f.at[1], f.at[0]), Minus(f.at[2], f.at[0])); return f.far > 0 || Dot(out_, Minus(f.at[0], eye)) < 0; })
            .OrderByDescending(f => f.far + f.at.Average(p => { var d = Minus(p, eye); return Math.Sqrt(Dot(d, d)); })))
            svg.Append("<path d=\"" + Path(f.at) + "\" fill=\"" + f.color + "\"/>\n");
        foreach (var (at, text) in words) { var s = See(at); svg.Append("<text x=\"" + N(s.x) + "\" y=\"" + N(s.y) + "\" fill=\"#f4f4f4\" font-size=\"" + N(0.075 / s.z * wide) + "\" text-anchor=\"middle\" font-family=\"sans-serif\">" + text + "</text>"); }
        svg.Append("</g></g>\n");
    }
}
