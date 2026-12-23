using System;
using System.Collections.Generic;
using System.Reflection;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.Tags;
using HMUI;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;

namespace OneFifteen
{
    // The few things the screens are made of. Sizes and places are canvas units from the top left corner, y down, as in design/NOTES.md. Setting something
    // to what it is already costs nothing, so a screen can be told everything it shows each time. pc/paper has the same parts drawing on paper.

    public abstract class Part
    {
        protected readonly GameObject Thing;
        internal readonly RectTransform Rect;
        Vector4 at;

        protected Part(RectTransform parent, string name)
        {
            // off while it is put together: some components look at their surroundings the moment they are switched on
            Thing = new GameObject(name) { layer = 5 };
            Thing.SetActive(false);
            Rect = Thing.AddComponent<RectTransform>();
            Rect.SetParent(parent, false);
            Rect.anchorMin = Rect.anchorMax = Rect.pivot = new Vector2(0, 1);
            Rect.sizeDelta = Vector2.zero;
        }

        public bool On
        {
            get => Thing.activeSelf;
            set { if (Thing.activeSelf != value) Thing.SetActive(value); }
        }

        protected void Put(float x, float y, float w, float h)
        {
            var to = new Vector4(x, y, w, h);
            if (to == at) return;
            at = to;
            Rect.anchoredPosition = new Vector2(x, -y);
            Rect.sizeDelta = new Vector2(w, h);
        }
    }

    /// <summary>Things that are moved and switched on and off together.</summary>
    public sealed class Group : Part
    {
        public Group(RectTransform screen, float x, float y, float scale = 1) : base(screen, "One Fifteen")
        {
            // it may sit in something of the game's that would put it in its row
            Thing.AddComponent<LayoutElement>().ignoreLayout = true;
            Put(x, y, 0, 0);
            Rect.localScale = new Vector3(scale, scale, 1);
            On = true;
        }
        public Group(Group parent, float x = 0, float y = 0) : base(parent.Rect, "Group") { Put(x, y, 0, 0); On = true; }
        public void At(float x, float y) => Put(x, y, 0, 0);
    }

    [Flags] public enum Corners { Top = 1, Bottom = 2, Left = 4, Right = 8, All = 15, Lower = 14, AtLeft = 7 }

    /// <summary>A rectangle of one colour, or with a picture, its corners rounded.</summary>
    public class Box : Part
    {
        readonly Shape shape;
        public Box(Group g, float x, float y, float w, float h, Color c, float round = 0, Corners corners = Corners.All) : base(g.Rect, "Box")
        {
            shape = Thing.AddComponent<Shape>();
            shape.material = Utilities.ImageResources.NoGlowMat;
            shape.raycastTarget = false;
            shape.color = c;
            shape.Round = round;
            shape.Corners = corners;
            At(x, y, w, h);
            On = true;
        }
        public Box(Group g, Corners corners = Corners.All) : this(g, 0, 0, 0, 0, Color.white, 0, corners) { }
        public void At(float x, float y, float w, float h) => Put(x, y, w, h);
        public Color Color { set => shape.color = value; }
        public float Round { set { if (shape.Round != value) { shape.Round = value; shape.SetVerticesDirty(); } } }
        protected void Show(Texture picture, Rect part)
        {
            if (shape.Picture == picture && shape.Part == part) return;
            shape.Picture = picture;
            shape.Part = part;
            shape.SetAllDirty();
        }
    }

    /// <summary>One of our own drawings: logo, wordmark, arrow, cross, tick.</summary>
    public sealed class Art : Box
    {
        static readonly Dictionary<string, Texture2D> Loaded = new Dictionary<string, Texture2D>();
        public Art(Group g, string name, float x, float y, float w, float h, Color? c = null, bool upsideDown = false) : base(g, x, y, w, h, c ?? Color.white) =>
            Show(Picture(name), upsideDown ? new Rect(0, 1, 1, -1) : new Rect(0, 0, 1, 1));

        static Texture2D Picture(string name)
        {
            if (Loaded.TryGetValue(name, out var t) && t != null) return t;
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("OneFifteen." + name + ".png"))
            {
                var bytes = new byte[s.Length];
                s.Read(bytes, 0, bytes.Length);
                t = new Texture2D(2, 2, TextureFormat.RGBA32, true) { name = "One Fifteen " + name, wrapMode = TextureWrapMode.Clamp, hideFlags = HideFlags.DontUnloadUnusedAsset };
                t.LoadImage(bytes, true);
            }
            return Loaded[name] = t;
        }
    }

    /// <summary>A map's cover, cut to shape and never squeezed. A plain square until it is there.</summary>
    public sealed class Cover : Box
    {
        public Cover(Group g, float x = 0, float y = 0, float w = 0, float h = 0) : base(g, x, y, w, h, Look.Raised, 1) { }
        public void Show(string hash, bool dark = false)
        {
            var t = hash == null ? null : Host.Instance.Maps.Cover(hash);
            var size = Rect.sizeDelta;
            var high = size.x > 0 ? Mathf.Min(1, size.y / size.x) : 1;
            Show(t, new Rect(0, (1 - high) / 2, 1, high));
            var light = dark ? 0.28f : 1;
            Color = t == null ? Look.Raised : new Color(light, light, light);
        }
    }

    /// <summary>A team's logo or a player's picture. Nothing until it is there.</summary>
    public sealed class Photo : Box
    {
        public Photo(Group g) : base(g) { }
        public void Show(string id)
        {
            var t = id == null ? null : Host.Instance.Maps.Photo(id);
            On = t != null;
            if (t != null) Show(t, new Rect(0, 0, 1, 1));
        }
    }

    /// <summary>Draws itself bent with the game's screens, as the game's own images do: the bend goes to the shader in the third texture coordinate.</summary>
    sealed class Shape : MaskableGraphic
    {
        public Texture Picture;
        public Rect Part = new Rect(0, 0, 1, 1);
        public float Round;
        public Corners Corners;
        readonly CurvedCanvasSettingsHelper curve = new CurvedCanvasSettingsHelper();

        public override Texture mainTexture => Picture != null ? Picture : s_WhiteTexture;

        protected override void OnEnable() { base.OnEnable(); curve.Reset(); }

        protected override void OnPopulateMesh(VertexHelper mesh)
        {
            mesh.Clear();
            var r = rectTransform.rect;
            if (r.width <= 0 || r.height <= 0) return;
            var settings = curve.GetCurvedCanvasSettings(canvas);
            var bend = new Vector4(settings == null ? 0 : settings.radius, 0);
            var round = Mathf.Min(Round, r.width / 2, r.height / 2);
            var arc = round <= 0 ? 0 : round < 2 ? 5 : 8;
            var middle = Mathf.Max(1, Mathf.CeilToInt((r.width - 2 * round) / 5));

            // column after column from left to right, each as high as the corners leave it
            void Column(float x, float cut, Corners side)
            {
                var on = (Corners & side) != 0;
                var top = r.yMax - (on && (Corners & Corners.Top) != 0 ? cut : 0);
                var bottom = r.yMin + (on && (Corners & Corners.Bottom) != 0 ? cut : 0);
                Corner(x, top);
                Corner(x, bottom);
            }
            void Corner(float x, float y)
            {
                float u = (x - r.xMin) / r.width, v = (y - r.yMin) / r.height;
                mesh.AddVert(new Vector3(x, y), color, new Vector2(Part.x + u * Part.width, Part.y + v * Part.height), new Vector2(u, v), bend, Vector4.zero, Vector3.zero, Vector4.zero);
            }
            for (var i = 0; i < arc; i++)
            {
                var a = i * Mathf.PI / 2 / arc;
                Column(r.xMin + round * (1 - Mathf.Cos(a)), round * (1 - Mathf.Sin(a)), Corners.Left);
            }
            for (var i = 0; i <= middle; i++) Column(Mathf.Lerp(r.xMin + round, r.xMax - round, i / (float)middle), 0, Corners.All);
            for (var i = arc - 1; i >= 0; i--)
            {
                var a = i * Mathf.PI / 2 / arc;
                Column(r.xMax - round * (1 - Mathf.Cos(a)), round * (1 - Mathf.Sin(a)), Corners.Right);
            }
            for (var i = 0; i + 3 < mesh.currentVertCount; i += 2)
            {
                mesh.AddTriangle(i, i + 2, i + 1);
                mesh.AddTriangle(i + 1, i + 2, i + 3);
            }
        }
    }

    public enum Align { Left, Center, Right }

    /// <summary>Text in the game's letters. Capitals stand in the middle of the height given. Too long: smaller down to `min`, then cut with dots. Never read as markup.</summary>
    public sealed class Label : Part
    {
        readonly TextMeshProUGUI text;
        readonly Align side;
        string shown;
        int lines;

        public Label(Group g, float x, float y, float w, float h, float size, Align side = Align.Left, Color? c = null, float min = 0, int lines = 1) : base(g.Rect, "Label")
        {
            this.side = side;
            // the text wakes up as the game's own do, inside something that is on
            On = true;
            text = BeatSaberUI.CreateText<CurvedTextMeshPro>(Rect, "", Vector2.zero);
            var r = text.rectTransform;
            r.anchorMin = Vector2.zero;
            r.anchorMax = Vector2.one;
            r.sizeDelta = Vector2.zero;
            text.raycastTarget = false;
            text.richText = false;
            // it would make a "<" out of "\u003C", and that a tag
            text.parseCtrlCharacters = false;
            text.fontStyle = FontStyles.Normal;
            text.overflowMode = TextOverflowModes.Ellipsis;
            text.color = c ?? Look.Ink;
            // our screens are never scaled: without this every text looks at its size each frame
            text.isTextObjectScaleStatic = true;
            At(x, y, w, h, size, min, lines);
        }
        public Label(Group g, Align side = Align.Left, Color? c = null) : this(g, 0, 0, 1, 1, 4, side, c) { }

        public void At(float x, float y, float w, float h, float size, float min = 0, int lines = 1)
        {
            // the game's text shrinks and is cut by its full height too, which is far more than its capitals: it gets a taller box around the same middle
            if (lines == 1) Put(x, y + h / 2 - size, w, size * 2);
            else
            {
                var face = Font.faceInfo;
                const float step = 0.92f;
                // room for the lines at the largest, and not for one more at the smallest
                Put(x, y + size * ((step - face.capLine / face.pointSize) / 2 - (face.ascentLine - face.capLine) / face.pointSize), w, size * (step * (lines - 1) + 1.64f) + 0.1f);
                text.lineSpacing = (step - face.lineHeight / face.pointSize) * 100;
            }
            if (this.lines != lines)
            {
                this.lines = lines;
                text.enableWordWrapping = lines > 1;
                text.alignment = lines > 1 ? side == Align.Left ? TextAlignmentOptions.TopLeft : side == Align.Right ? TextAlignmentOptions.TopRight : TextAlignmentOptions.Top : side == Align.Left ? TextAlignmentOptions.CaplineLeft : side == Align.Right ? TextAlignmentOptions.CaplineRight : TextAlignmentOptions.Capline;
            }
            text.fontSize = size;
            text.enableAutoSizing = min > 0;
            if (min > 0) { text.fontSizeMin = min; text.fontSizeMax = size; }
        }

        public string Text { set { if (shown == value) return; shown = value; text.richText = false; text.text = Words.Clean(value, Has); } }
        public Color Color { set => text.color = value; }
        public float Space { set => text.characterSpacing = value; }

        /// <summary>A line with a team's name in its colour. The one place where markup is on: the name gets a space after each "&lt;", which no tag has.</summary>
        public Line Line
        {
            set
            {
                if (value.Who == null) { Text = value.Text; return; }
                var s = "<color=" + Look.Hex(value.Who.Name) + ">" + Words.Clean(value.Who.Team.name, Has).Replace("<", "< ") + "</color> " + value.Text;
                if (shown == s) return;
                shown = s;
                text.richText = true;
                text.text = s;
            }
        }

        static TMP_FontAsset Font => BeatSaberUI.MainTextFont;
        static bool Has(char c) => Font.HasCharacter(c, true, true);

        public static string Initial(string name) => Words.Initial(name, Has);
        internal static string Fit(string s) => Words.Clean(s, Has);

        /// <summary>How wide something is at a size, near enough to place things beside it.</summary>
        public static float Width(string s, float size)
        {
            float w = 0;
            foreach (var c in Words.Clean(s, Has)) w += Font.characterLookupTable.TryGetValue(c, out var l) ? l.glyph.metrics.horizontalAdvance / Font.faceInfo.pointSize : 1;
            return w * size;
        }
    }

    /// <summary>The game's own button, slanted and in capitals. Words too long for it are made smaller.</summary>
    public sealed class Push : Part
    {
        readonly Button button;
        readonly TextMeshProUGUI text;
        string shown;
        float wide;

        public Push(Group g, string words, float x, float y, float w, float h, bool main, Action pressed) : base(g.Rect, "Button")
        {
            On = true;
            var b = (main ? new PrimaryButtonTag() : new ButtonTag()).CreateObject(Rect);
            var fit = b.GetComponent<ContentSizeFitter>();
            fit.horizontalFit = fit.verticalFit = ContentSizeFitter.FitMode.Unconstrained;
            var r = (RectTransform)b.transform;
            r.anchorMin = Vector2.zero;
            r.anchorMax = Vector2.one;
            r.pivot = new Vector2(0.5f, 0.5f);
            r.anchoredPosition = r.sizeDelta = Vector2.zero;
            button = b.GetComponent<Button>();
            text = b.transform.Find("Content/Text").GetComponent<TextMeshProUGUI>();
            text.richText = false;
            text.parseCtrlCharacters = false;
            text.enableWordWrapping = false;
            button.onClick.AddListener(() => pressed());
            At(x, y, w, h);
            Text = words;
        }
        // the button keeps one unit free above and below itself
        public void At(float x, float y, float w, float h) { Put(x, y - 1, w, h + 2); if (wide != w) { wide = w; Fit(); } }
        public string Text { set { if (shown == value) return; shown = value; text.text = Label.Fit(value); Fit(); } }
        void Fit() { if (shown != null) text.fontSize = Size(shown, wide); }
        public static float Size(string words, float w) => Mathf.Clamp((w - 5) / Mathf.Max(0.1f, Label.Width(words.ToUpperInvariant(), 1)), 3.5f, 5.2f);
        public bool Enabled { set { if (button.interactable != value) button.interactable = value; } }
    }

    /// <summary>Lies over a tile or a row that can be pressed, and is seen only while it is pointed at.</summary>
    public sealed class Touch : Part
    {
        readonly Shape shape;
        public Touch(Group g, float round, Action pressed) : base(g.Rect, "Touch")
        {
            shape = Thing.AddComponent<Shape>();
            shape.material = Utilities.ImageResources.NoGlowMat;
            shape.Round = round;
            shape.Corners = Corners.All;
            shape.raycastTarget = true;
            var p = Thing.AddComponent<Pointed>();
            p.Shape = shape;
            p.Pressed = pressed;
            p.Show(false);
            On = true;
        }
        public void At(float x, float y, float w, float h) => Put(x, y, w, h);
    }

    sealed class Pointed : MonoBehaviour, IPointerEnterHandler, IPointerExitHandler, IPointerClickHandler
    {
        static readonly System.Reflection.MethodInfo click = HarmonyLib.AccessTools.Method(typeof(BasicUIAudioManager), "HandleButtonClickEvent");
        public Shape Shape;
        public Action Pressed;
        // never quite clear, or the canvas might leave it out and nothing could point at it
        public void Show(bool on) => Shape.color = new Color(1, 1, 1, on ? 0.14f : 0.004f);
        void OnDisable() => Show(false);
        public void OnPointerEnter(PointerEventData e) => Show(true);
        public void OnPointerExit(PointerEventData e) => Show(false);
        public void OnPointerClick(PointerEventData e)
        {
            // the sound the game's own buttons make; without it the press counts all the same
            try { click?.Invoke(BeatSaberUI.BasicUIAudioManager, null); } catch (Exception x) { Plugin.Log.Warn("No sound for a press: " + x.Message); }
            Pressed();
        }
    }
}
