using System;
using System.Collections.Generic;
using System.Linq;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.FloatingScreen;
using OneFifteen.Core;
using TMPro;
using UnityEngine;
using UnityEngine.Rendering;

namespace OneFifteen
{
    /// <summary>
    /// The players that are watched, small and side by side. No object for each block: every frame one list for each shape and colour is filled and drawn in
    /// one go. The sums are Core's (Lane), which test/StagePaper.cs draws without the game. It is there only while something is watched.
    /// </summary>
    sealed class Stage : MonoBehaviour
    {
        /// <summary>One shape in one colour, as often as it is there in this frame.</summary>
        sealed class Pile
        {
            readonly Mesh mesh;
            readonly int part;
            readonly Material ink;
            readonly Matrix4x4[] at = new Matrix4x4[Most];
            const int Most = 256;
            int n;
            public Pile(Mesh mesh, int part, Material ink) { this.mesh = mesh; this.part = part; this.ink = ink; }
            public void Add(in Matrix4x4 m) { if (n < Most) at[n++] = m; }
            public void Draw(bool together)
            {
                if (n == 0) return;
                if (together) Graphics.DrawMeshInstanced(mesh, part, ink, at, n, null, ShadowCastingMode.Off, false, Layer, null, LightProbeUsage.Off);
                else for (var i = 0; i < n; i++) Graphics.DrawMesh(mesh, at[i], ink, Layer, null, part, null, ShadowCastingMode.Off, false, null, LightProbeUsage.Off);
                n = 0;
            }
        }

        /// <summary>A shape whose front has its full colour and whose sides are darker: there is no light on it.</summary>
        struct Pair
        {
            public Pile front, sides;
            public void Add(in Matrix4x4 m) { front.Add(m); sides.Add(m); }
        }

        /// <summary>The surface a saber went through.</summary>
        sealed class Trail
        {
            public readonly Mesh mesh = new Mesh { name = "One Fifteen trail", hideFlags = HideFlags.DontSave };
            public Material ink;
            readonly Vector3[] at = new Vector3[Lane.Trail * 2];
            public Trail()
            {
                mesh.MarkDynamic();
                mesh.vertices = at;
                var t = new int[(Lane.Trail - 1) * 12];
                for (int i = 0, k = 0; i < Lane.Trail - 1; i++)
                    // both ways round, as it is seen from either side
                    foreach (var v in new[] { 0, 2, 1, 1, 2, 3, 0, 1, 2, 1, 3, 2 }) t[k++] = i * 2 + v;
                mesh.triangles = t;
                mesh.bounds = new Bounds(Vector3.zero, Vector3.one * 20);
            }
            public void Put(int i, in Place hand)
            {
                var p = new Vector3(hand.x, hand.y, hand.z);
                var along = Turn(hand) * Vector3.forward;
                at[i * 2] = p + along * (0.4f + 0.6f * i / (Lane.Trail - 1)) * Lane.Blade;
                at[i * 2 + 1] = p + along * Lane.Blade;
            }
            public void Draw(in Matrix4x4 lane)
            {
                mesh.SetVertices(at, 0, at.Length, MeshUpdateFlags.DontRecalculateBounds | MeshUpdateFlags.DontValidateIndices);
                Graphics.DrawMesh(mesh, lane, ink, Layer, null, 0, null, ShadowCastingMode.Off, false, null, LightProbeUsage.Off);
            }
        }

        sealed class Row
        {
            public Watched who;
            public Start start;
            public Matrix4x4 at;
            public float distance;
            public readonly Pair[] arrows = new Pair[2], links = new Pair[2], blades = new Pair[2], gone = new Pair[2], goneLinks = new Pair[2];
            public readonly Trail[] trails = { new Trail(), new Trail() };
            public TextMeshProUGUI name;
            public bool dim;
        }

        // as the game's screens
        const int Layer = 5;

        readonly List<UnityEngine.Object> made = new List<UnityEngine.Object>();
        readonly List<Pile> piles = new List<Pile>();
        readonly Dictionary<(Mesh, int, int), Pile> byLook = new Dictionary<(Mesh, int, int), Pile>();
        readonly Dictionary<int, Material> inks = new Dictionary<int, Material>();
        readonly Note[] notes = new Note[160];
        readonly Block[] blocks = new Block[96];
        readonly Matrix4x4[] turned = new Matrix4x4[361];
        Row[] rows = new Row[0];
        FloatingScreen[] signs = new FloatingScreen[0];
        Material plain;
        bool together;
        Mesh block, link, box, arrow, dot, spot, bomb, flash;
        Pile arrowInk, dotInk, spotInk, flashInk, badInk;
        Pair head, grip, bombs;
        Func<Watched, double> time;
        float speed;

        Func<double> clock;
        Action gone;
        void OnDestroy() => gone?.Invoke();

        /// <param name="clock">Asked once each frame: where the picture is.</param>
        /// <param name="time">Where one player's is, who may have come less far.</param>
        /// <param name="gone">The game took it away: it makes its menu anew after some settings change.</param>
        public static Stage Make(Func<double> clock, Func<Watched, double> time, Action gone)
        {
            var o = new GameObject("One Fifteen stage");
            var s = o.AddComponent<Stage>();
            s.clock = clock;
            s.time = time;
            s.gone = gone;
            try { s.Shapes(); }
            // the board goes on without it
            catch (Exception e) { Plugin.Log.Error("No stage: " + e); s.plain = null; }
            return s;
        }

        /// <summary>All of it, now.</summary>
        public void End()
        {
            clock = null;
            gone = null;
            rows = new Row[0];
            floors.Clear();
            piles.Clear();
            gameObject.SetActive(false);
            foreach (var m in made) if (m != null) Destroy(m);
            made.Clear();
            Destroy(gameObject);
        }

        // ------------------------------------------------------------ what it is made of

        /// <summary>
        /// A plain colour, drawn right for both eyes at once. "Custom/Glowing" is what the menu's pointer is drawn with, so it is there whenever a menu is; its
        /// variants for both eyes and for many at once are in the build of 1.40.8 (looked up in sharedassets_assets_all). The others are for another version of the game.
        /// </summary>
        static readonly string[] Shaders = { "Custom/Glowing", "Custom/GlowingInstancedHD", "Custom/GlowingInstancedLW" };

        Material Plain()
        {
            foreach (var name in Shaders)
            {
                var from = Resources.FindObjectsOfTypeAll<Material>().FirstOrDefault(m => m.shader != null && m.shader.name == name);
                var shader = from != null ? from.shader : Shader.Find(name);
                if (shader == null || !shader.isSupported) continue;
                var m = Keep(new Material(shader) { name = "One Fifteen", hideFlags = HideFlags.DontSave });
                m.shaderKeywords = name == "Custom/Glowing" ? new[] { "_CUTOUT_NONE" } : new string[0];
                m.renderQueue = 2000;
                // our screens are near, but the menu's fog knows no such thing
                m.SetFloat("_FogScale", 0);
                m.SetFloat("_FogStartOffset", 10000);
                together = SystemInfo.supportsInstancing;
                m.enableInstancing = together;
                Plugin.Log.Info("The stage is drawn with " + name + (together ? "" : ", one by one"));
                return m;
            }
            var ui = Utilities.ImageResources.NoGlowMat;
            if (ui == null) { Plugin.Log.Error("The stage cannot be drawn: none of the game's shaders for it is there: " + string.Join(", ", Shaders)); return null; }
            Plugin.Log.Warn("The stage is drawn with the shader for screens, which does not know near from far: none of these is there: " + string.Join(", ", Shaders));
            return ui;
        }

        T Keep<T>(T thing) where T : UnityEngine.Object { made.Add(thing); return thing; }

        Material Ink(Color c)
        {
            Color32 b = c;
            var key = b.r << 16 | b.g << 8 | b.b;
            if (inks.TryGetValue(key, out var m)) return m;
            // no alpha: that is what the game makes a glow of
            m = Keep(new Material(plain) { hideFlags = HideFlags.DontSave, color = new Color(c.r, c.g, c.b, plain.shader.name.StartsWith("Custom/Glowing", StringComparison.Ordinal) ? 0 : 1) });
            return inks[key] = m;
        }

        Pile Of(Mesh mesh, int part, Color c)
        {
            var ink = Ink(c);
            var key = (mesh, part, ink.GetInstanceID());
            if (byLook.TryGetValue(key, out var p)) return p;
            p = new Pile(mesh, part, ink);
            piles.Add(p);
            return byLook[key] = p;
        }
        Pair Both(Mesh mesh, Color c, float dark = 0.6f) => new Pair { front = Of(mesh, 0, c), sides = Of(mesh, 1, Color.Lerp(Color.black, c, dark)) };

        void Shapes()
        {
            plain = Plain();
            if (plain == null) return;
            const float s = Lane.BlockSize;
            block = Box(s, s, Lane.BlockDeep, 0.05f);
            link = Box(s, s * 0.35f, Lane.BlockDeep, 0.03f);
            box = Box(1, 1, 1, 0);
            flash = Box(s, s, 0.02f, 0);
            var front = -Lane.BlockDeep / 2 - 0.01f;
            arrow = Flat(front, new Vector2(-0.36f, 0.38f) * s, new Vector2(0.36f, 0.38f) * s, new Vector2(0, 0.06f) * s);
            dot = Round(front, 0.17f * s);
            spot = Round(front, 0.1f * s);
            bomb = Ball(0.2f);
            arrowInk = Of(arrow, 0, Color.white);
            dotInk = Of(dot, 0, Color.white);
            spotInk = Of(spot, 0, Color.white);
            flashInk = Of(flash, 0, Color.white);
            badInk = Of(flash, 0, Look.Bad);
            head = Both(Box(Lane.HeadWide, Lane.HeadHigh, Lane.HeadWide, 0.05f), Look.Hex("#d8d8d8"));
            grip = Both(box, Look.Muted);
            bombs = Both(bomb, Look.Edge);
            // blocks turn around one axis only: every whole degree is made once
            for (var i = 0; i <= 360; i++) turned[i] = Matrix4x4.Rotate(Quaternion.Euler(0, 0, i - 180));
        }

        Mesh Made(Vector3[] at, int[] front, int[] sides)
        {
            var m = Keep(new Mesh { name = "One Fifteen", hideFlags = HideFlags.DontSave, vertices = at, subMeshCount = sides == null ? 1 : 2 });
            m.SetTriangles(front, 0);
            if (sides != null) m.SetTriangles(sides, 1);
            m.RecalculateBounds();
            m.UploadMeshData(true);
            return m;
        }

        /// <summary>A box with its front edges cut off. Part 0 is the front, part 1 the rest.</summary>
        Mesh Box(float w, float h, float d, float edge)
        {
            var at = new List<Vector3>();
            Vector3[] Ring(float x, float y, float z) => new[] { new Vector3(-x, -y, z), new Vector3(-x, y, z), new Vector3(x, y, z), new Vector3(x, -y, z) };
            var rings = new[] { Ring(w / 2 - edge, h / 2 - edge, -d / 2), Ring(w / 2, h / 2, -d / 2 + edge), Ring(w / 2, h / 2, d / 2 - edge), Ring(w / 2 - edge, h / 2 - edge, d / 2) };
            foreach (var r in rings) at.AddRange(r);
            var sides = new List<int>();
            for (var r = 0; r < 3; r++)
                for (var i = 0; i < 4; i++) { int a = r * 4 + i, b = r * 4 + (i + 1) % 4; sides.AddRange(new[] { a, a + 4, b, b, a + 4, b + 4 }); }
            sides.AddRange(new[] { 12, 14, 13, 12, 15, 14 });
            return Made(at.ToArray(), new[] { 0, 1, 2, 0, 2, 3 }, sides.ToArray());
        }

        Mesh Flat(float z, params Vector2[] at) => Made(at.Select(p => new Vector3(p.x, p.y, z)).ToArray(), Enumerable.Range(1, at.Length - 2).SelectMany(i => new[] { 0, i, i + 1 }).ToArray(), null);
        Mesh Round(float z, float r) => Flat(z, Enumerable.Range(0, 10).Select(i => new Vector2(-Mathf.Cos(i * Mathf.PI / 5), Mathf.Sin(i * Mathf.PI / 5)) * r).ToArray());

        /// <summary>A ball of few corners. What looks to the front is part 0.</summary>
        Mesh Ball(float r)
        {
            const int around = 8, up = 5;
            var at = new List<Vector3>();
            for (var j = 0; j <= up; j++) for (var i = 0; i < around; i++) { float a = j * Mathf.PI / up, b = i * 2 * Mathf.PI / around; at.Add(new Vector3(Mathf.Sin(a) * Mathf.Cos(b), Mathf.Cos(a), Mathf.Sin(a) * Mathf.Sin(b)) * r); }
            List<int> front = new List<int>(), sides = new List<int>();
            for (var j = 0; j < up; j++)
                for (var i = 0; i < around; i++)
                {
                    int a = j * around + i, b = j * around + (i + 1) % around;
                    var middle = at[a] + at[b] + at[a + around] + at[b + around];
                    (middle.z < 0 && middle.y > -r ? front : sides).AddRange(new[] { a, b, a + around, b, b + around, a + around });
                }
            return Made(at.ToArray(), front.ToArray(), sides.ToArray());
        }

        // ------------------------------------------------------------ who is on it

        /// <summary>Another run, or somebody more. `sides` are the teams with their colours, null when nobody knows them.</summary>
        public void Cast(Watched[] players, Side[] sides, float speed)
        {
            this.speed = speed;
            // the same people, only what is said of them is new
            if (rows.Length > 0 && rows.Length == Math.Min(players.Length, Lane.Most) && rows.Select((r, i) => r.who.Line == players[i].Line).All(x => x))
            {
                for (var i = 0; i < rows.Length; i++) rows[i].who = players[i];
                return;
            }
            floors.Clear();
            foreach (var r in rows) foreach (var t in r.trails) Destroy(t.mesh);
            foreach (var s in signs) if (s != null) Destroy(s.gameObject);
            rows = new Row[0];
            signs = new FloatingScreen[0];
            if (plain == null) return;
            var n = Math.Min(players.Length, Lane.Most);
            var list = new Row[n];
            signs = new FloatingScreen[n];
            for (var i = 0; i < n; i++)
            {
                var seat = Lane.At(i, n);
                var way = Quaternion.Euler(-seat.tilt, seat.turn, 0);
                var side = sides?.FirstOrDefault(s => s.Team.id == players[i].Who.teamId);
                var team = side?.Line ?? Look.Muted;
                var r = list[i] = new Row { who = players[i], at = Matrix4x4.TRS(new Vector3(seat.x, seat.y, seat.z), way, Vector3.one * Lane.Scale) };
                floors.Add((r.at, Both(box, Color.Lerp(Color.black, team, 0.4f)), Both(box, team)));
                foreach (var t in r.trails) made.Add(t.mesh);

                var sign = signs[i] = FloatingScreen.CreateFloatingScreen(new Vector2(32, 7), false, r.at.MultiplyPoint3x4(new Vector3(0, Lane.Name, 0)), Quaternion.Euler(0, seat.turn, 0));
                sign.transform.SetParent(transform, true);
                var text = r.name = BeatSaberUI.CreateText((RectTransform)sign.transform, "", Vector2.zero);
                text.rectTransform.sizeDelta = new Vector2(32, 7);
                text.richText = false;
                text.parseCtrlCharacters = false;
                text.raycastTarget = false;
                text.enableAutoSizing = true;
                text.fontSizeMin = 3.5f;
                text.fontSizeMax = 5;
                text.enableWordWrapping = false;
                text.overflowMode = TextOverflowModes.Ellipsis;
                text.alignment = TextAlignmentOptions.Center;
                text.color = side?.Name ?? Look.Ink;
                text.text = Words.Clean(players[i].Who.name, c => BeatSaberUI.MainTextFont.HasCharacter(c, true, true));
            }
            rows = list;
        }
        readonly List<(Matrix4x4 at, Pair ground, Pair edge)> floors = new List<(Matrix4x4, Pair, Pair)>();

        /// <summary>The colours of their sabers are known once their first batch is here.</summary>
        void Dress(Row r)
        {
            r.start = r.who.Line.Start;
            r.distance = r.start.jumpDistance;
            for (var i = 0; i < 2; i++)
            {
                var c = Look.Hex((i == 0 ? r.start.left : r.start.right) ?? (i == 0 ? Lane.Left : Lane.Right));
                r.arrows[i] = Both(block, c);
                r.links[i] = Both(link, c);
                r.blades[i] = Both(box, c, 0.8f);
                var gone = Color.Lerp(Color.black, c, 0.35f);
                r.gone[i] = Both(block, gone);
                r.goneLinks[i] = Both(link, gone);
                r.trails[i].ink = Ink(Color.Lerp(Color.black, c, 0.45f));
            }
        }

        // ------------------------------------------------------------ every frame

        static Quaternion Turn(in Place p) => new Quaternion(p.qx, p.qy, p.qz, p.qw);

        void LateUpdate()
        {
            if (clock == null) return;
            try { Draw(clock()); }
            catch (Exception e)
            {
                // once, not ninety times a second
                Plugin.Log.Error("The stage stops: " + e);
                rows = new Row[0];
                floors.Clear();
            }
        }

        void Draw(double now)
        {
            if (plain == null) return;
            for (var i = 0; i < floors.Count; i++)
            {
                var f = floors[i];
                const float middle = (Lane.Near + Lane.Far) / 2, length = Lane.Far - Lane.Near;
                f.ground.Add(f.at * Matrix4x4.TRS(new Vector3(0, -0.03f, middle), Quaternion.identity, new Vector3(Lane.Wide, 0.06f, length)));
                f.edge.Add(f.at * Matrix4x4.TRS(new Vector3(-Lane.Wide / 2, -0.02f, middle), Quaternion.identity, new Vector3(0.08f, 0.08f, length)));
                f.edge.Add(f.at * Matrix4x4.TRS(new Vector3(Lane.Wide / 2, -0.02f, middle), Quaternion.identity, new Vector3(0.08f, 0.08f, length)));
            }
            if (!double.IsNaN(now)) for (var i = 0; i < rows.Length; i++) Draw(rows[i], time(rows[i].who), now);
            for (var i = 0; i < piles.Count; i++) piles[i].Draw(together);
        }

        void Draw(Row r, double t, double now)
        {
            if (r.start == null) { if (r.who.Line.Start == null) return; Dress(r); }
            var n = Lane.All(r.who.Line, t, r.distance, speed, notes, blocks);
            for (var i = 0; i < n; i++)
            {
                ref var b = ref blocks[i];
                var m = turned[Mathf.Clamp(Mathf.RoundToInt(b.turn) + 180, 0, 360)];
                m.m00 *= b.size; m.m01 *= b.size; m.m10 *= b.size; m.m11 *= b.size; m.m22 = b.size;
                m.m03 = b.x; m.m13 = b.y; m.m23 = b.z;
                m = r.at * m;
                switch (b.what)
                {
                    case Block.What.Flash: flashInk.Add(m); continue;
                    case Block.What.BadFlash: badInk.Add(m); continue;
                    case Block.What.Bomb: bombs.Add(m); continue;
                    case Block.What.Link: (b.faded ? r.goneLinks : r.links)[b.side].Add(m); spotInk.Add(m); continue;
                    case Block.What.Arrow: arrowInk.Add(m); break;
                    default: dotInk.Add(m); break;
                }
                (b.faded ? r.gone : r.arrows)[b.side].Add(m);
            }

            var f = default(Frame);
            if (!r.who.Line.Pose(t, ref f)) return;
            head.Add(r.at * Matrix4x4.TRS(new Vector3(f.head.x, f.head.y, f.head.z), Turn(f.head), Vector3.one));
            Saber(r, 0, f.left);
            Saber(r, 1, f.right);
            for (var k = 0; k < Lane.Trail; k++)
            {
                if (k > 0) r.who.Line.Pose(t - k * Lane.TrailStep, ref f);
                r.trails[0].Put(k, f.left);
                r.trails[1].Put(k, f.right);
            }
            r.trails[0].Draw(r.at);
            r.trails[1].Draw(r.at);
            var dim = t < now - 0.05;
            if (dim != r.dim) { r.dim = dim; r.name.alpha = dim ? 0.4f : 1; }
        }

        void Saber(Row r, int i, in Place hand)
        {
            var at = r.at * Matrix4x4.TRS(new Vector3(hand.x, hand.y, hand.z), Turn(hand), Vector3.one);
            r.blades[i].Add(at * Matrix4x4.TRS(new Vector3(0, 0, Lane.Blade / 2 + 0.05f), Quaternion.identity, new Vector3(Lane.BladeThick, Lane.BladeThick, Lane.Blade)));
            grip.Add(at * Matrix4x4.TRS(Vector3.zero, Quaternion.identity, new Vector3(0.05f, 0.05f, 0.2f)));
        }
    }
}
