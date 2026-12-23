using System;
using System.Collections.Generic;
using System.Linq;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.FloatingScreen;
using HarmonyLib;
using OneFifteen.Core;
using TMPro;
using UnityEngine;
using UnityEngine.Rendering;

namespace OneFifteen
{
    /// <summary>
    /// The players in the map itself, full size and side by side, drawn with the game's own blocks, sabers, trails and sparks. Those are only looked up: nothing of
    /// the game's is made or changed. Nothing in here can be cut, counts, or is known to anybody else.
    /// </summary>
    sealed class Hall : MonoBehaviour
    {
        /// <summary>One mesh of a model of the game's, and how it is tinted.</summary>
        sealed class Piece
        {
            public Mesh mesh;
            public Material ink;
            public Matrix4x4 at;
            /// <summary>What of it takes the block's or saber's colour, and how much of it.</summary>
            public (string name, Color tint)[] tints = new (string, Color)[0];
            readonly Dictionary<Color, MaterialPropertyBlock> said = new Dictionary<Color, MaterialPropertyBlock>();
            public void Draw(in Matrix4x4 m, Color c)
            {
                if (!said.TryGetValue(c, out var p))
                {
                    said[c] = p = new MaterialPropertyBlock();
                    foreach (var (name, tint) in tints) p.SetColor(name, c * tint);
                }
                for (var i = 0; i < mesh.subMeshCount; i++) Graphics.DrawMesh(mesh, m * at, ink, 0, null, i, p, ShadowCastingMode.Off, false, null, LightProbeUsage.Off);
            }
        }

        sealed class Trail
        {
            public const int Rows = 40;
            public const double Long = 0.2;
            public readonly Mesh mesh = new Mesh { name = "One Fifteen", hideFlags = HideFlags.DontSave };
            readonly Vector3[] at = new Vector3[Rows * 2];
            readonly Color[] colors = new Color[Rows * 2];
            public Trail(Color c)
            {
                mesh.MarkDynamic();
                var uv = new Vector2[Rows * 2];
                var t = new int[(Rows - 1) * 12];
                for (var i = 0; i < Rows; i++)
                {
                    var age = i / (Rows - 1f);
                    uv[i * 2] = new Vector2(0, age); uv[i * 2 + 1] = new Vector2(1, age);
                    // white at the blade and see-through, as the game has it
                    colors[i * 2] = colors[i * 2 + 1] = Color.Lerp(Color.white, c, Mathf.Clamp01(0.5f + age * 2)).linear.ColorWithAlpha(0.3f * (1 - age));
                }
                for (int i = 0, k = 0; i < Rows - 1; i++) foreach (var v in new[] { 0, 2, 1, 1, 2, 3, 0, 1, 2, 1, 3, 2 }) t[k++] = i * 2 + v;
                mesh.vertices = at; mesh.uv = uv; mesh.colors = colors; mesh.triangles = t;
                mesh.bounds = new Bounds(Vector3.zero, Vector3.one * 100);
            }
            public void Put(int i, in Place hand)
            {
                var p = new Vector3(hand.x, hand.y, hand.z);
                at[i * 2] = p + Turn(hand) * Vector3.forward;
                at[i * 2 + 1] = p;
            }
            public void Done() => mesh.SetVertices(at, 0, at.Length, MeshUpdateFlags.DontRecalculateBounds | MeshUpdateFlags.DontValidateIndices);
        }

        sealed class Row
        {
            public Watched who;
            public Start start;
            public Matrix4x4 at;
            public Color team;
            public Color[] colors, map;
            public Trail[] trails;
            public FloatingScreen sign;
            public TextMeshProUGUI name, place, numbers, points;
            /// <summary>What was said last, so that nothing is written that is there already.</summary>
            public int rank = -1, score = -1, misses = -1;
            public bool failed, waiting;
            public double sparkedTo = double.NaN;
        }

        readonly List<UnityEngine.Object> made = new List<UnityEngine.Object>();
        readonly Note[] notes = new Note[256];
        readonly Dictionary<Color, Material> inks = new Dictionary<Color, Material>();
        Piece[] cube, arrow, dot, link, bomb, saber;
        Material trail, plain;
        Mesh box;
        NoteCutParticlesEffect sparks;
        ObstacleData[] walls = new ObstacleData[0];
        Row[] rows = new Row[0];
        Side[] sides;
        FloatingScreen banner;
        TextMeshProUGUI lead;
        int? led;
        /// <summary>The player's own lane, which the game draws: only the sign is over it. -1: there is none.</summary>
        int own = -1;
        /// <summary>Only the signs, closer together and in the middle.</summary>
        bool bare;
        Func<double> clock;
        Func<Watched, double> time;
        float speed, distance;
        /// <summary>One alone, or everybody (-1).</summary>
        public int Only = -1;
        /// <summary>Whose head is not drawn, as the viewer stands in it. -1: nobody's.</summary>
        public int Inside = -1;
        public int Count => rows.Length;

        /// <param name="colors">The map's own, left and right.</param>
        /// <param name="places">Where each lane is, from left to right. Null: side by side around the middle.</param>
        /// <param name="own">Which of them is the player's own, when they play: then the signs are far away, over what comes at them.</param>
        /// <param name="bare">Only the signs: no lanes, and nobody in them.</param>
        public static Hall Make(Watched[] players, Side[] sides, Color[] colors, IReadonlyBeatmapData map, float speed, float distance, Func<double> clock, Func<Watched, double> time, float[] places = null, int own = -1, bool bare = false)
        {
            var h = new GameObject("One Fifteen hall").AddComponent<Hall>();
            h.clock = clock; h.time = time; h.speed = speed; h.distance = distance; h.own = own; h.sides = sides; h.bare = bare;
            if (!bare) h.Models();
            // (they are the game's own, and in a song of the player's own they are for their cuts)
            if (own >= 0) h.sparks = null;
            if (!bare) h.walls = map.GetBeatmapDataItems<ObstacleData>(0).ToArray();
            var n = Math.Min(players.Length, Lane.Most);
            h.rows = players.Take(n).Select((p, i) =>
            {
                var side = sides?.FirstOrDefault(s => s.Team.id == p.Who.teamId);
                return new Row { who = p, at = Matrix4x4.Translate(new Vector3(bare ? (i - (n - 1) / 2f) * h.SignSize * SignWide * 0.02f : places == null ? Lane.FullX(i, n) : places[i], 0, own < 0 ? 0 : Ahead)), team = side?.Line ?? Look.Muted, colors = colors, map = colors };
            }).ToArray();
            for (var i = 0; i < n; i++) h.Sign(h.rows[i], sides?.FirstOrDefault(s => s.Team.id == players[i].Who.teamId)?.Name ?? Look.Ink);
            if (sides != null) h.Banner(n);
            return h;
        }

        public void End()
        {
            clock = null;
            rows = new Row[0];
            gameObject.SetActive(false);
            foreach (var m in made) if (m != null) Destroy(m);
            made.Clear();
            Destroy(gameObject);
        }

        T Keep<T>(T thing) where T : UnityEngine.Object { made.Add(thing); return thing; }

        // ------------------------------------------------------------ the game's own models

        /// <summary>Measured from the part the game itself moves and turns, which may lie anyhow in the model as it is stored.</summary>
        static Piece[] Of(Transform root, Func<MeshRenderer, bool> which)
        {
            var from = Matrix4x4.TRS(root.position, root.rotation, Vector3.one).inverse;
            return root.GetComponentsInChildren<MeshRenderer>(true).Where(which).Select(r => new Piece
            {
                mesh = r.GetComponent<MeshFilter>()?.sharedMesh, ink = r.sharedMaterial, at = from * r.transform.localToWorldMatrix, tints = Tints(r),
            }).Where(p => p.mesh != null && p.ink != null).ToArray();
        }
        static Transform Moved(Transform note) => (Transform)AccessTools.Field(typeof(NoteController), "_noteTransform").GetValue(note.GetComponent<NoteController>());

        static (string, Color)[] Tints(MeshRenderer r)
        {
            var s = r.GetComponent<SetSaberGlowColor>();
            if (s != null) return ((SetSaberGlowColor.PropertyTintColorPair[])AccessTools.Field(typeof(SetSaberGlowColor), "_propertyTintColorPairs").GetValue(s) ?? new SetSaberGlowColor.PropertyTintColorPair[0]).Select(p => (p.property, p.tintColor)).ToArray();
            var v = r.GetComponentInParent<ColorNoteVisuals>(true);
            var c = r.GetComponent<MaterialPropertyBlockController>();
            if (v == null || c == null || !((MaterialPropertyBlockController[])AccessTools.Field(typeof(ColorNoteVisuals), "_materialPropertyBlockControllers").GetValue(v)).Contains(c)) return new (string, Color)[0];
            return new[] { ("_Color", new Color(1, 1, 1, (float)AccessTools.Field(typeof(ColorNoteVisuals), "_defaultColorAlpha").GetValue(v))) };
        }

        static Transform Prefab<T>(string name) where T : Component => Resources.FindObjectsOfTypeAll<T>().FirstOrDefault(x => !x.gameObject.scene.IsValid() && x.name == name)?.transform
            ?? throw new Exception("the game has no " + name);

        void Models()
        {
            var note = Moved(Prefab<ColorNoteVisuals>("NormalGameNote"));
            cube = Of(note, r => r.enabled && r.name == "NoteCube");
            arrow = Of(note, r => r.enabled && r.name.StartsWith("NoteArrow"));
            // (the game keeps its dot switched off until a block needs it)
            dot = Of(note, r => r.name.StartsWith("NoteCircle"));
            link = Of(Moved(Prefab<ColorNoteVisuals>("BurstSliderNote")), r => r.enabled);
            bomb = Of(Moved(Prefab<BombNoteController>("BombNote")), r => r.enabled);
            var s = Prefab<SaberModelController>("BasicSaberModel");
            saber = Of(s, r => r.enabled && r.GetComponent<SetSaberGlowColor>() != null);
            var drawn = AccessTools.Field(typeof(SaberTrail), "_trailRendererPrefab").GetValue(s.GetComponent<SaberTrail>()) as SaberTrailRenderer;
            trail = drawn == null ? null : drawn.GetComponent<MeshRenderer>().sharedMaterial;
            sparks = Resources.FindObjectsOfTypeAll<NoteCutParticlesEffect>().FirstOrDefault(x => x.gameObject.scene.IsValid());
            var shader = Resources.FindObjectsOfTypeAll<Material>().Select(m => m.shader).FirstOrDefault(x => x != null && x.name == "Custom/Glowing") ?? Shader.Find("Custom/Glowing");
            plain = Keep(new Material(shader) { hideFlags = HideFlags.DontSave, renderQueue = 2000, enableInstancing = true, shaderKeywords = new[] { "_CUTOUT_NONE" } });
            var o = GameObject.CreatePrimitive(PrimitiveType.Cube);
            box = o.GetComponent<MeshFilter>().sharedMesh;
            Destroy(o);
        }

        void Draw(Piece[] of, in Matrix4x4 m, Color c) { for (var i = 0; i < of.Length; i++) of[i].Draw(m, c); }

        void Plain(in Matrix4x4 lane, Vector3 middle, Vector3 size, Color c)
        {
            if (!inks.TryGetValue(c, out var ink)) inks[c] = ink = Keep(new Material(plain) { hideFlags = HideFlags.DontSave, color = c.ColorWithAlpha(0) });
            Graphics.DrawMesh(box, lane * Matrix4x4.TRS(middle, Quaternion.identity, size), ink, 0, null, 0, null, ShadowCastingMode.Off, false, null, LightProbeUsage.Off);
        }

        // ------------------------------------------------------------ names

        float SignSize => bare ? 1.8f : 2.4f;
        const float SignWide = 74;
        /// <summary>The others stand this much further on than the player: level with them only their blocks would be seen without turning around.</summary>
        const float Ahead = 2.5f;
        // over the blocks (and where many have a clock), and far away when somebody plays: the eyes stay where they are
        Vector3 SignAt => own < 0 ? new Vector3(0, 3.2f, 3) : new Vector3(0, 5.2f, 9);

        FloatingScreen Board(Vector2 size, Vector3 at)
        {
            var s = FloatingScreen.CreateFloatingScreen(size, false, at, Quaternion.identity);
            s.transform.localScale *= SignSize;
            s.transform.SetParent(transform, true);
            return s;
        }

        static TextMeshProUGUI Text(FloatingScreen on, float x, float y, float wide, float size, Color ink, TextAlignmentOptions to = TextAlignmentOptions.Center)
        {
            var t = BeatSaberUI.CreateText((RectTransform)on.transform, "", new Vector2(x, y));
            t.rectTransform.sizeDelta = new Vector2(wide, size * 1.4f);
            t.richText = t.parseCtrlCharacters = t.raycastTarget = t.enableWordWrapping = false;
            t.enableAutoSizing = true; t.fontSizeMin = size / 2; t.fontSizeMax = size;
            t.overflowMode = TextOverflowModes.Ellipsis;
            t.alignment = to;
            t.color = ink;
            return t;
        }

        void Sign(Row r, Color c)
        {
            r.sign = Board(new Vector2(72, 48), new Vector3(r.at.m03, 0, 0) + SignAt);
            r.place = Text(r.sign, 0, 15.5f, 70, 10, Look.Ink);
            r.name = Text(r.sign, 0, 4, 70, 10, c);
            r.numbers = Text(r.sign, 0, -6.5f, 70, 9, Look.Ink);
            r.points = Text(r.sign, 0, -16, 70, 8, Look.Muted);
            r.name.text = Words.Clean(r.who.Who.name, x => BeatSaberUI.MainTextFont.HasCharacter(x, true, true));
        }

        /// <summary>Over the middle of all lanes: who leads.</summary>
        void Banner(int n)
        {
            var middle = (rows[0].at.m03 + rows[n - 1].at.m03) / 2;
            banner = Board(new Vector2(150, 22), new Vector3(middle, 0, 0) + SignAt + new Vector3(0, own < 0 ? 1.6f : bare ? 1.05f : 1.4f, 0));
            lead = Text(banner, 0, 0, 150, 14, Look.Ink);
        }

        /// <summary>How one stands. `rank` 0: not known.</summary>
        public void Say(int i, int rank, WatchPlayer p)
        {
            if (i >= rows.Length) return;
            var r = rows[i];
            if (r.rank != rank) { r.rank = rank; r.place.text = Standing.Place(rank); r.place.color = rank == 1 ? Look.Good : Look.Ink; }
            if (r.score == p.score && r.misses == p.misses && r.failed == p.failed && r.waiting == p.waiting) return;
            r.score = p.score; r.misses = p.misses; r.failed = p.failed; r.waiting = p.waiting;
            r.numbers.text = Desk.Numbers(p);
            r.points.text = p.waiting || p.score == 0 ? "" : Standing.Points(p.score);
        }

        public void Lead(IReadOnlyList<WatchPlayer> all)
        {
            if (lead == null) return;
            var by = Standing.Lead(all, sides[0].Team.id, sides[1].Team.id);
            if (by == led) return;
            led = by;
            var side = by == null || by == 0 ? null : sides[by > 0 ? 0 : 1];
            lead.color = side?.Name ?? Look.Muted;
            lead.text = by == null ? "" : by == 0 ? "Level" : Words.Clean(side.Team.name, x => BeatSaberUI.MainTextFont.HasCharacter(x, true, true)) + "  +" + Standing.Points(Math.Abs(by.Value));
        }

        public Watched Who(int i) => rows[i].who;
        /// <summary>The same player, as they are known now.</summary>
        public void Cast(int i, Watched who, bool anew = false)
        {
            if (i >= rows.Length || rows[i].who.Who.id != who.Who.id) return;
            var r = rows[i];
            r.who = who;
            if (!anew) return;
            r.start = null;
            r.sparkedTo = double.NaN;
        }

        /// <summary>All of it drawn, but so small and far away that nobody sees it.</summary>
        public void Small(bool on)
        {
            transform.localScale = Vector3.one * (on ? 0.0005f : 1);
            transform.position = on ? new Vector3(0, 1.5f, 20) : Vector3.zero;
            small = on ? Matrix4x4.TRS(new Vector3(0, 1.5f, 20), Quaternion.identity, Vector3.one * 0.0005f) : Matrix4x4.identity;
        }
        Matrix4x4 small = Matrix4x4.identity;

        /// <summary>The names look to the viewer, who only ever turns around upright.</summary>
        public void Face(float turn)
        {
            foreach (var r in rows) r.sign.transform.rotation = Quaternion.Euler(0, turn, 0);
            // from the side only the one is there
            if (banner != null) banner.gameObject.SetActive(Only < 0);
        }

        // ------------------------------------------------------------ every frame

        static Quaternion Turn(in Place p) => new Quaternion(p.qx, p.qy, p.qz, p.qw);
        static Matrix4x4 At(in Place p) => Matrix4x4.TRS(new Vector3(p.x, p.y, p.z), Turn(p), Vector3.one);

        void LateUpdate()
        {
            if (clock == null) return;
            try
            {
                var now = clock();
                for (var i = 0; i < rows.Length; i++)
                {
                    var on = Only < 0 || Only == i;
                    if (rows[i].sign.gameObject.activeSelf != (on && Inside != i)) rows[i].sign.gameObject.SetActive(on && Inside != i);
                    if (on && i != own && !bare) Draw(rows[i], double.IsNaN(now) ? now : time(rows[i].who), Inside == i);
                }
            }
            catch (Exception e)
            {
                // once, not ninety times a second
                Plugin.Log.Error("The players are not shown any more: " + e);
                clock = null;
            }
        }

        static readonly Color Floor = new Color(0.03f, 0.03f, 0.04f), Skin = new Color(0.75f, 0.75f, 0.78f), Glass = new Color(0.05f, 0.05f, 0.06f), WallColor = new Color(0.42f, 0.07f, 0.1f);

        void Draw(Row r, double t, bool inside)
        {
            var at = small * r.at;
            const float near = -1.1f, far = 28, wide = 2.9f, line = 0.035f;
            Plain(at, new Vector3(0, -0.03f, (near + far) / 2), new Vector3(wide, 0.06f, far - near), Floor);
            foreach (var x in new[] { -wide / 2, wide / 2 }) Plain(at, new Vector3(x, 0, (near + far) / 2), new Vector3(line, 0.07f, far - near), r.team);
            Plain(at, new Vector3(0, 0, near), new Vector3(wide, 0.07f, line), r.team);
            if (double.IsNaN(t)) return;
            if (r.start == null) { r.start = r.who.Line.Start; if (r.start == null) return; Dress(r); }
            var jump = r.start.jumpDistance >= 2 && r.start.jumpDistance <= 100 ? r.start.jumpDistance : distance;
            Walls(r, at, t, jump);
            Blocks(r, at, t, jump);

            var f = default(Frame);
            if (!r.who.Line.Pose(t, ref f)) return;
            if (!inside)
            {
                var head = at * At(f.head);
                Plain(head, new Vector3(0, 0, -0.06f), new Vector3(0.17f, 0.23f, 0.17f), Skin);
                Plain(head, new Vector3(0, 0.02f, 0.06f), new Vector3(0.19f, 0.11f, 0.1f), Glass);
            }
            Draw(saber, at * At(f.left), r.colors[0]);
            Draw(saber, at * At(f.right), r.colors[1]);
            if (trail == null) return;
            for (var k = 0; k < Trail.Rows; k++)
            {
                if (k > 0) r.who.Line.Pose(t - k * Trail.Long / (Trail.Rows - 1), ref f);
                r.trails[0].Put(k, f.left);
                r.trails[1].Put(k, f.right);
            }
            foreach (var x in r.trails) { x.Done(); Graphics.DrawMesh(x.mesh, at, trail, 0, null, 0, null, ShadowCastingMode.Off, false, null, LightProbeUsage.Off); }
        }

        /// <summary>Their own colours are known once their first batch is here.</summary>
        void Dress(Row r)
        {
            if (r.trails != null) foreach (var x in r.trails) { made.Remove(x.mesh); Destroy(x.mesh); }
            r.colors = new[] { r.start.left == null ? r.map[0] : Look.Hex(r.start.left), r.start.right == null ? r.map[1] : Look.Hex(r.start.right) };
            r.trails = r.colors.Select(c => new Trail(c)).ToArray();
            foreach (var x in r.trails) made.Add(x.mesh);
        }

        void Blocks(Row r, in Matrix4x4 lane, double t, float jump)
        {
            var lift = Lane.Lift(r.start);
            var n = r.who.Line.Notes(t - 0.7, t + jump / 2 / speed, notes);
            var b = default(Block);
            // after a jump in time nothing is made up for: only what was cut since the last frame
            var from = t > r.sparkedTo && t - r.sparkedTo < 0.2 ? r.sparkedTo : t;
            for (var i = 0; i < n; i++)
            {
                ref var note = ref notes[i];
                if (note.end != Note.Miss && note.time > from && note.time <= t) Spark(r, note, lift, jump);
                if (!Lane.Full(note, t, jump, speed, lift, ref b)) continue;
                var m = lane * Matrix4x4.TRS(new Vector3(b.x, b.y, b.z), Quaternion.Euler(0, 0, b.turn), Vector3.one * b.size);
                var c = r.colors[b.side];
                if (b.what == Block.What.Bomb) { Draw(bomb, m, Color.white); continue; }
                if (b.what == Block.What.Link) { Draw(link, m, c); continue; }
                Draw(cube, m, c);
                Draw(b.what == Block.What.Arrow ? arrow : dot, m, c);
            }
            r.sparkedTo = t;
        }

        void Spark(Row r, in Note n, float lift, float jump)
        {
            if (sparks == null) return;
            var point = new Vector3(n.pointX, n.pointY, n.pointZ);
            var b = default(Block);
            if (point == Vector3.zero) { if (!Lane.Full(n, n.time - 0.001, jump, speed, lift, ref b)) return; point = new Vector3(b.x, b.y, b.z); }
            var normal = new Vector3(n.normalX, n.normalY, n.normalZ);
            var way = new Vector3(n.dirX, n.dirY, n.dirZ);
            if (normal == Vector3.zero) normal = Vector3.right;
            if (way == Vector3.zero) way = Vector3.down;
            sparks.SpawnParticles(r.at.MultiplyPoint3x4(point), normal, way.normalized, Mathf.Clamp(n.speed, 2, 40), Vector3.back * speed, n.end == Note.Good ? r.colors[n.color == 1 ? 1 : 0] : Color.gray, 50, 15, 1);
        }

        void Walls(Row r, in Matrix4x4 lane, double t, float jump)
        {
            var half = jump / 2;
            foreach (var w in walls)
            {
                if (w.time > t + half / speed) break;
                if (w.time + w.duration < t - 0.5) continue;
                float a = (float)(w.time - t) * speed + 0.65f, b = Mathf.Min((float)(w.time + w.duration - t) * speed + 0.65f, half);
                a = Mathf.Max(a, -1);
                if (b <= a) continue;
                float x = (w.lineIndex - 2 + w.width / 2f) * Lane.Line, low = (int)w.lineLayer * Lane.Line + 0.1f, high = Mathf.Min(3.1f, low + w.height * Lane.Line), wide = w.width * Lane.Line - 0.02f;
                const float e = 0.018f;
                foreach (var y in new[] { low, high }) foreach (var s in new[] { -wide / 2, wide / 2 }) Plain(lane, new Vector3(x + s, y, (a + b) / 2), new Vector3(e, e, b - a), WallColor);
                foreach (var z in new[] { a, b })
                {
                    foreach (var y in new[] { low, high }) Plain(lane, new Vector3(x, y, z), new Vector3(wide, e, e), WallColor);
                    foreach (var s in new[] { -wide / 2, wide / 2 }) Plain(lane, new Vector3(x + s, (low + high) / 2, z), new Vector3(e, high - low, e), WallColor);
                }
            }
        }
    }
}
