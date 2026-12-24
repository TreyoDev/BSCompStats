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
            if (flow == null)
            {
                // the game may have thrown the one before away with something open in it
                Host.Instance.Around.Close();
                flow = BeatSaberUI.CreateFlowCoordinator<RoomFlow>();
            }
            BeatSaberUI.MainFlowCoordinator.PresentFlowCoordinator(flow);
        }

        /// <summary>For the tests with pictures: shown instead of what the session says. Null: the session again.</summary>
        public static void Pretend(View v, bool sure = false) => flow?.Pretend(v, sure);
    }

    public sealed class RoomFlow : FlowCoordinator, IRoom
    {
        CentreScreen centre;
        LeftScreen left;
        RightScreen right;
        readonly News news = new News();
        string latest;
        Coroutine old;
        View shown, pretended;
        At lookedAt;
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
                float wide = 78 * SideScale, down = (80 - 80 * SideScale) / 2;
                ProvideInitialViewControllers(
                    Sheet.Of(r => { centre = new CentreScreen(new Group(r, 0, 0), this); NoBackArrow(); }, this),
                    leftSheet = Sheet.Of(r => left = new LeftScreen(new Group(r, 120 - SideGap - wide, down, SideScale), this), this),
                    Sheet.Of(r => right = new RightScreen(new Group(r, SideGap, down, SideScale), this), this));
            }
            if (addedToHierarchy)
            {
                Plugin.Log.Info("The room is open");
                Listen(host.Session);
                host.Sites.Moved += Moved;
                host.Around.Changed += Show;
                host.Watcher.Changed += Show;
                host.PictureCame += Again;
                Bar(false);
                host.Updates?.Peek();
            }
            Again();
        }

        protected override void DidDeactivate(bool removedFromHierarchy, bool screenSystemDisabling)
        {
            if (!removedFromHierarchy) return;
            Plugin.Log.Info("The room is closed");
            Deaf();
            Host.Instance.Around.Close();
            // the game takes its own panel away with the rest, and gives us our left screen the next time
            setup = false;
            Host.Instance.Maps.Keep(Host.Instance.Session.State?.match);
            lookedAt = null;
            left?.Ask(false);
            Bar(true);
        }

        Session heard;
        void Listen(Session s)
        {
            if (heard != null) heard.Changed -= Show;
            heard = s;
            if (s != null) s.Changed += Show;
        }
        void Moved() { latest = null; Listen(Host.Instance.Session); Again(); }
        void Deaf()
        {
            var host = Host.Instance;
            Listen(null);
            host.Sites.Moved -= Moved;
            host.Around.Changed -= Show;
            host.Watcher.Changed -= Show;
            host.PictureCame -= Again;
        }

        protected override void BackButtonWasPressed(ViewController top) => Back();

        Sheet leftSheet;
        bool setup;
        /// <summary>
        /// The game's own panel as in solo, with the tabs other mods have there, in place of our left screen. It keeps what is changed by itself, and
        /// a song of ours begins with what is kept. Without modifiers: a match has none.
        /// </summary>
        void Options(bool on)
        {
            if (setup == on || leftSheet == null) return;
            try
            {
                if (on)
                {
                    var panel = BeatSaberUI.DiContainer.Resolve<GameplaySetupViewController>();
                    panel.Setup(false, true, true, false, PlayerSettingsPanelController.PlayerSettingsPanelLayout.Singleplayer);
                    SetLeftScreenViewController(panel, ViewController.AnimationType.In);
                }
                else SetLeftScreenViewController(leftSheet, ViewController.AnimationType.Out);
                setup = on;
                Plugin.Log.Info(on ? "The game's settings are open" : "The game's settings are closed");
            }
            catch (Exception e) { Plugin.Log.Error(e); }
        }

        // ---- what the buttons do
        static Around Around => Host.Instance.Around;
        public void Back() { if (!Around.Back()) BeatSaberUI.MainFlowCoordinator.DismissFlowCoordinator(this); }
        public void GoIn() => Host.Instance.Session.StepIn();
        public void ReadyUp(bool on) => Host.Instance.Session.ReadyUp(on);
        public void Setup() { if (setup || shown?.CanSetup == true) Options(!setup); Show(); }
        public void Take() => Host.Instance.Session.Take();
        public void Unlink() => Host.Instance.Session.Unlink();
        public void Home() => Around.Home();
        public void Tournament(string id) => Around.Tournament(id);
        public void Match(string id) => Around.Match(id);
        public void Scroll(int first) => Around.Scroll(first);
        public void Watch() => Around.Watch(Around.CanWatch ? null : shown?.Play?.id);
        public void Inside() => Host.Instance.Watcher.Inside();
        public void Sound() { Host.Instance.Watcher.Sound = !Host.Instance.Watcher.Sound; Show(); }
        public void Choose(string map) => Around.Choose(map);
        public void Press(Can what) => Around.Press(what);
        public void Yes() => Around.Yes();
        public void No() => Around.No();
        public void ShowSites(bool on) => Around.ShowSites(on);
        public void ScrollSites(int first) => Around.ScrollSites(first);
        public void Use(string host) => Around.Use(host);
        public void AskRemove(string host) => Around.AskRemove(host);
        public void Remove() => Around.Remove();
        public void StartTyping() => Around.StartTyping();
        public void Type(string what) => Around.Type(what);
        public void Erase() => Around.Erase();
        public void Typed() => Around.Typed();
        public void Trust() => Around.Trust();
        public void AskLogs() => Around.AskLogs();
        public void Logs(bool on) => Around.Logs(on);
        public void AskUpdates() => Around.AskUpdates();
        public void Updates(bool on) => Around.Update(on);
        public void UpdateNow() => Around.UpdateNow();
        public void Beside() { Neighbours.Shown = Core.Beside.Next(Neighbours.Shown); Plugin.Log.Info("The others beside this player: " + Core.Beside.Word(Neighbours.Shown)); Show(); }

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
            if (this == null) { Deaf(); return; }
            var s = Host.Instance.Session;
            // nobody sees the room during a song, and the song is not to notice it
            if (s.InSong) return;
            try
            {
                Host.Instance.Around.Tidy();
                if (news.Hear(s.State) is string id)
                {
                    latest = id;
                    if (old != null) Host.Instance.StopCoroutine(old);
                    old = Host.Instance.StartCoroutine(Forget());
                }
                var host = Host.Instance;
                var open = host.Around.Now;
                var v = pretended ?? new View
                {
                    linked = s.Linked, connected = s.Connected, steppedOut = s.SteppedOut, tooOld = s.TooOld, code = s.Code, askedBy = s.AskedBy, state = s.State, news = latest,
                    site = s.Site, host = host.Sites.Host, sites = host.Sites.All, removing = host.Sites.Removing, busy = s.Busy, open = open, page = s.Page, acting = s.Acting, actError = s.ActError,
                    logs = s.Logs == null || !s.Can("logs") ? null : s.Logs.Choice ?? "ask",
                    updates = host.Updates == null ? null : host.Updates.Choice ?? "ask", version = Plugin.Version, newest = host.Updates?.Newest, ready = host.Updates?.Ready, updating = host.Updates?.Doing,
                    beside = !s.Can("beside") ? null : Core.Beside.Word(Neighbours.Shown), setup = setup,
                    watch = open.watching ? host.Watcher.Now : null, sound = host.Watcher.Sound,
                };
                if (setup && !v.CanSetup) { Options(false); v.setup = false; }
                if (v.Same(shown)) return;
                shown = v;
                // what was on another page is let go of when it is left
                var at = v.open.At;
                if (pretended == null && !(at == null ? lookedAt == null : at.Same(lookedAt))) { lookedAt = at; host.Maps.Keep(s.State?.match, v.Match); }
                // all of them now, so that they are there when their map's turn comes
                if (v.Match != null) foreach (var m in v.Match.maps) host.Maps.Cover(m.hash);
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
