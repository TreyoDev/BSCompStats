using System;
using System.Collections;
using System.Linq;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.MenuButtons;
using HarmonyLib;
using HMUI;
using OneFifteen.Core;
using TMPro;
using UnityEngine;
using UnityEngine.UI;

namespace OneFifteen
{
    public static class RoomButton
    {
        static RoomFlow flow;
        static readonly MenuButton button = new MenuButton("One Fifteen", Open);

        public static void Add() => BeatSaberMarkupLanguage.Util.MainMenuAwaiter.MainMenuInitializing += () =>
        {
            MenuButtons.Instance.RegisterButton(button);
            // BSML makes the buttons anew each time one is added: the logo goes on again after it
            var list = AccessTools.Field(typeof(MenuButtons), "menuButtonsViewController")?.GetValue(MenuButtons.Instance) as ViewController;
            if (list != null) list.didActivateEvent += (first, added, enabling) => { if (first) Mark(list); };
        };

        /// <summary>The logo beside the words. Without the button where we look for it, it stays the plain one.</summary>
        static void Mark(ViewController list)
        {
            try
            {
                var ours = list.GetComponentsInChildren<TextMeshProUGUI>(true).FirstOrDefault(t => t.text == button.Text)?.GetComponentInParent<Button>(true);
                if (ours == null) return;
                var g = new Group((RectTransform)ours.transform, 3, 0);
                g.Rect.anchorMin = g.Rect.anchorMax = new Vector2(0, 0.5f);
                new Art(g, "logo", 0, -2.7f, 5.4f, 5.4f);
            }
            catch (Exception e) { Plugin.Log.Warn(e); }
        }

        public static void Open()
        {
            if (flow == null) flow = BeatSaberUI.CreateFlowCoordinator<RoomFlow>();
            BeatSaberUI.MainFlowCoordinator.PresentFlowCoordinator(flow);
        }

        /// <summary>For the tests with pictures: shown instead of what the session says. Null: the session again.</summary>
        public static void Pretend(View v, bool sure = false) => flow?.Pretend(v, sure);
    }

    public sealed class RoomFlow : FlowCoordinator
    {
        CentreScreen centre;
        LeftScreen left;
        RightScreen right;
        readonly News news = new News();
        string latest;
        Coroutine old;
        View shown, pretended;
        Behaviour bar;

        // The side screens are 120 units wide, but the outer half of that is out of sight for someone who looks ahead.
        const float SideScale = 0.75f, SideGap = 2.5f;

        protected override void DidActivate(bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling)
        {
            var host = Host.Instance;
            if (firstActivation)
            {
                // The game's back button hangs far above the room. It is there only until ours is, so there always is a way out.
                // It hangs on the title: with no title at all the game takes both away.
                SetTitle(" ");
                showBackButton = true;
                Action goIn = () => host.Session.StepIn(), take = () => host.Session.Take(), unlink = () => host.Session.Unlink(), back = () => BackButtonWasPressed(null);
                float wide = 78 * SideScale, down = (80 - 80 * SideScale) / 2;
                ProvideInitialViewControllers(
                    Sheet.Of(r => { centre = new CentreScreen(new Group(r, 0, 0), goIn, take, back); NoBackArrow(); }, this),
                    Sheet.Of(r => left = new LeftScreen(new Group(r, 120 - SideGap - wide, down, SideScale), unlink), this),
                    Sheet.Of(r => right = new RightScreen(new Group(r, SideGap, down, SideScale)), this));
            }
            if (addedToHierarchy)
            {
                host.Session.Changed += Show;
                host.Maps.CoverCame += Again;
                Bar(false);
            }
            Again();
        }

        protected override void DidDeactivate(bool removedFromHierarchy, bool screenSystemDisabling)
        {
            if (!removedFromHierarchy) return;
            Host.Instance.Session.Changed -= Show;
            Host.Instance.Maps.CoverCame -= Again;
            left?.Ask(false);
            Bar(true);
        }

        protected override void BackButtonWasPressed(ViewController top) => BeatSaberUI.MainFlowCoordinator.DismissFlowCoordinator(this);

        /// <summary>The game looks at showBackButton only before it makes the screens, so its arrow is there by now and has to be taken away.</summary>
        void NoBackArrow()
        {
            showBackButton = false;
            if (AccessTools.Field(typeof(FlowCoordinator), "_screenSystem")?.GetValue(this) is ScreenSystem screens) screens.SetBackButton(false, false);
        }

        /// <summary>The blue bar behind the title, which we have none of.</summary>
        void Bar(bool on)
        {
            if (bar == null) bar = Resources.FindObjectsOfTypeAll<TitleViewController>().Select(t => t.transform.Find("BG")).FirstOrDefault(t => t != null)?.GetComponent<ImageView>();
            if (bar != null) bar.enabled = on;
        }

        internal void Pretend(View v, bool sure)
        {
            pretended = v;
            Again();
            left?.Ask(sure);
        }

        internal void Again()
        {
            shown = null;
            Show();
        }

        void Show()
        {
            // the game makes its menu anew after some settings change, and us with it
            if (this == null) { Host.Instance.Session.Changed -= Show; Host.Instance.Maps.CoverCame -= Again; return; }
            var s = Host.Instance.Session;
            // nobody sees the room during a song, and the song is not to notice it
            if (s.InSong) return;
            try
            {
                if (news.Hear(s.State) is string id)
                {
                    latest = id;
                    if (old != null) Host.Instance.StopCoroutine(old);
                    old = Host.Instance.StartCoroutine(Forget());
                }
                var v = pretended ?? new View { linked = s.Linked, connected = s.Connected, steppedOut = s.SteppedOut, tooOld = s.TooOld, code = s.Code, askedBy = s.AskedBy, state = s.State, news = latest };
                if (v.Same(shown)) return;
                shown = v;
                // all of them now, so that they are there when their map's turn comes
                if (v.Match != null) foreach (var m in v.Match.maps) Host.Instance.Maps.Cover(m.hash);
                centre?.Show(v);
                left?.Show(v);
                right?.Show(v);
            }
            // whatever is wrong with the picture, the match goes on
            catch (Exception e) { Plugin.Log.Error(e); }
        }

        IEnumerator Forget()
        {
            yield return new WaitForSecondsRealtime(20);
            latest = null;
            old = null;
            Show();
        }
    }

    /// <summary>One screen of the game's, filled the first time it is seen.</summary>
    public sealed class Sheet : ViewController
    {
        Action<RectTransform> make;
        RoomFlow room;

        internal static Sheet Of(Action<RectTransform> make, RoomFlow room)
        {
            var s = BeatSaberUI.CreateViewController<Sheet>();
            s.make = make;
            s.room = room;
            return s;
        }

        protected override void DidActivate(bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling)
        {
            if (!firstActivation) return;
            make((RectTransform)transform);
            room.Again();
        }
    }
}
