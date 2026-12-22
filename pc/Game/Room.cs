using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.Attributes;
using BeatSaberMarkupLanguage.Components;
using BeatSaberMarkupLanguage.MenuButtons;
using BeatSaberMarkupLanguage.ViewControllers;
using HMUI;
using OneFifteen.Core;
using TMPro;
using UnityEngine;

namespace OneFifteen
{
    public static class RoomButton
    {
        static RoomFlow flow;
        public static void Add() => BeatSaberMarkupLanguage.Util.MainMenuAwaiter.MainMenuInitializing += () =>
            MenuButtons.Instance.RegisterButton(button);

        static readonly MenuButton button = new MenuButton("One Fifteen", "Your tournament match", Open);

        public static void Open()
        {
            if (flow == null) flow = BeatSaberUI.CreateFlowCoordinator<RoomFlow>();
            BeatSaberUI.MainFlowCoordinator.PresentFlowCoordinator(flow);
        }
    }

    public sealed class RoomFlow : FlowCoordinator
    {
        MatchView match;
        PeopleView people;

        protected override void DidActivate(bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling)
        {
            if (firstActivation)
            {
                SetTitle("One Fifteen");
                showBackButton = true;
                match = BeatSaberUI.CreateViewController<MatchView>();
                people = BeatSaberUI.CreateViewController<PeopleView>();
                ProvideInitialViewControllers(match, people);
            }
            if (addedToHierarchy) Host.Instance.Session.Changed += Show;
            Show();
        }

        protected override void DidDeactivate(bool removedFromHierarchy, bool screenSystemDisabling)
        {
            if (removedFromHierarchy) Host.Instance.Session.Changed -= Show;
        }

        protected override void BackButtonWasPressed(ViewController top) => BeatSaberUI.MainFlowCoordinator.DismissFlowCoordinator(this);

        void Show()
        {
            // nobody sees the room during a song, and the song is not to notice it
            if (Host.Instance.Session.InSong) return;
            match.Show();
            people.Show();
        }
    }

    static class Text
    {
        /// <summary>Names are other people's words: none of them may be read as markup.</summary>
        public static string Safe(string s) => s == null ? "" : "<noparse>" + s.Replace("<", "<\u200B") + "</noparse>";
        public static string In(string color, string s) => "<color=" + (Color(color) ?? "#ffffff") + ">" + Safe(s) + "</color>";

        /// <summary>A team's colour, light enough to be read on black.</summary>
        static string Color(string hex)
        {
            if (hex == null || !ColorUtility.TryParseHtmlString(hex, out var c)) return null;
            UnityEngine.Color.RGBToHSV(c, out var h, out var s, out var v);
            if (v < 0.85f) v = 0.85f;
            if (s > 0.65f) s = 0.65f;
            return "#" + ColorUtility.ToHtmlStringRGB(UnityEngine.Color.HSVToRGB(h, s, v));
        }

        public static string Length(double seconds) => (int)seconds / 60 + ":" + ((int)seconds % 60).ToString("00");
    }

    public sealed class MatchView : BSMLResourceViewController
    {
        public override string ResourceName => "OneFifteen.match.bsml";

        [UIComponent("heading")] readonly TextMeshProUGUI heading = null;
        [UIComponent("status")] readonly TextMeshProUGUI status = null;
        [UIComponent("maps")] readonly CustomListTableData list = null;
        [UIObject("linking")] readonly GameObject linking = null;
        [UIObject("room")] readonly GameObject room = null;
        [UIComponent("code")] readonly TextMeshProUGUI code = null;
        [UIComponent("explain")] readonly TextMeshProUGUI explain = null;
        string shown;
        bool parsed;

        [UIAction("#post-parse")]
        void Parsed() { parsed = true; Show(); }

        [UIAction("picked")]
        void Picked(TableView table, int _) => table.ClearSelection();

        public void Show()
        {
            if (!parsed) return;
            var s = Host.Instance.Session;
            var linked = s.Linked && s.TooOld == null;
            linking.SetActive(!linked);
            room.SetActive(linked);
            if (!linked)
            {
                code.text = s.TooOld != null || s.Code == null ? "" : s.Code.Substring(0, 3) + " " + s.Code.Substring(3);
                explain.text = s.TooOld != null ? Text.Safe(s.TooOld)
                    : !s.Connected ? "Connecting to bs.treyo.dev…"
                    : s.AskedBy != null ? Text.Safe(s.AskedBy) + " asked to use this game. An organiser has to say which player that is."
                    : "Give this code to an organiser, or type it in yourself at bs.treyo.dev.\nIt tells the site which player this game belongs to.";
                return;
            }
            var state = s.State;
            var m = state?.match;
            if (m == null)
            {
                heading.text = state?.@event != null ? Text.Safe(state.@event.name) : "One Fifteen";
                status.text = state == null ? (s.Connected ? "Loading…" : "Connecting to bs.treyo.dev…") : "You have no match right now. It shows up here by itself.";
                Fill(new List<CustomListTableData.CustomCellInfo>(), "");
                return;
            }
            Team a = m.teams[0], b = m.teams[1];
            heading.text = Text.In(a.color, a.name) + "  " + a.wins + " : " + b.wins + "  " + Text.In(b.color, b.name);
            status.text = Status(s, m);

            Func<string, Team> team = id => id == a.id ? a : id == b.id ? b : null;
            var key = new StringBuilder();
            var cells = new List<CustomListTableData.CustomCellInfo>();
            foreach (var map in m.maps.OrderBy(x => x.order ?? (x.status == "open" ? 100 : x.status == "tiebreaker" ? 200 : 300)))
            {
                var by = team(map.teamId);
                string say;
                if (map.winnerId != null && team(map.winnerId) is Team w) say = "Won by " + w.name;
                else if (state.run?.mapId == map.id) say = state.run.phase == "playing" ? "Playing now" : "Up now";
                else if (map.status == "banned") say = "Banned by " + by?.name;
                else if (map.status == "picked") say = "Picked by " + by?.name;
                else if (map.status == "tiebreaker") say = "Tiebreaker";
                else say = "Open";
                var name = Text.Safe(map.name);
                if (map.status == "banned") name = "<s><color=#888888>" + name + "</color></s>";
                if (map.order != null) name = map.order + ".  " + name;
                // the game shows this second line as it is, markup and all
                var cover = Host.Instance.Maps.Cover(map.hash, () => { if (this != null && !s.InSong) Show(); });
                var under = say + "  ·  " + map.label + (map.category != null ? "  ·  " + map.category : "") + "  ·  " + Text.Length(map.duration);
                cells.Add(new CustomListTableData.CustomCellInfo(name, under, cover ?? SongCore.Loader.defaultCoverImage));
                key.Append(name).Append(under).Append(cover != null).Append('\n');
            }
            Fill(cells, key.ToString());
        }

        void Fill(List<CustomListTableData.CustomCellInfo> cells, string key)
        {
            // the list is only built again when something in it changed: it keeps its place
            if (shown == key) return;
            shown = key;
            list.Data = cells;
            list.TableView.ReloadDataKeepingPosition();
        }

        static string Status(Session s, Match m)
        {
            if (!s.Connected) return "<color=#ff8a8a>Connection lost.</color> Reconnecting…";
            if (!s.State.active) return "Another of your games is in use.";
            var run = s.State.run;
            if (s.SteppedOut) return "You left the map before it began. <b>Go back in</b> when you are ready";
            if (run != null) return run.waitingFor != null ? Text.Safe(run.waitingFor) : "The map is being played";
            if (m.state == "COMPLETE") return m.winnerId == null ? "The match is over" : Text.Safe(m.teams.First(t => t.id == m.winnerId).name) + " won the match";
            if (m.turn != null)
            {
                if (m.turn.waitingForMapId != null) return "Next: " + Text.Safe(m.maps.First(x => x.id == m.turn.waitingForMapId).name);
                var t = m.teams.First(x => x.id == m.turn.teamId);
                return Text.In(t.color, t.name) + (m.turn.action == "PICK" ? " picks a map" : " bans a map") + ". An organiser enters it.";
            }
            return m.state == "SETUP" ? "The match has not started yet" : "All maps are picked";
        }
    }

    public sealed class PeopleView : BSMLResourceViewController
    {
        public override string ResourceName => "OneFifteen.people.bsml";
        [UIComponent("you")] readonly TextMeshProUGUI you = null;
        [UIComponent("players")] readonly TextMeshProUGUI players = null;
        [UIObject("not-you")] readonly GameObject notYou = null;
        [UIObject("take")] readonly GameObject take = null;
        [UIObject("in")] readonly GameObject goIn = null;
        [UIComponent("sure")] readonly ModalView sure = null;
        bool parsed;

        [UIAction("#post-parse")]
        void Parsed() { parsed = true; Show(); }
        [UIAction("take")] void Take() => Host.Instance.Session.Take();
        [UIAction("in")] void In() => Host.Instance.Session.StepIn();
        [UIAction("ask")] void Ask() => sure.Show(true);
        [UIAction("no")] void No() => sure.Hide(true);
        [UIAction("yes")] void Yes() { sure.Hide(true); Host.Instance.Session.Unlink(); }

        public void Show()
        {
            if (!parsed) return;
            var s = Host.Instance.Session;
            var state = s.State;
            var who = s.Linked && state != null;
            notYou.SetActive(who);
            take.SetActive(who && !state.active);
            goIn.SetActive(s.SteppedOut);
            you.text = !who ? "" : "You are <b>" + Text.Safe(state.you.name) + "</b>" + (state.you.teamName != null ? "\n" + Text.In(state.you.teamColor, state.you.teamName) : "");
            var t = new StringBuilder();
            if (who && state.run != null)
            {
                foreach (var p in state.run.players)
                {
                    var team = state.match.teams.FirstOrDefault(x => x.id == p.teamId);
                    t.Append(Text.In(team?.color, p.name)).Append("  <color=#aaaaaa>").Append(Word(p)).Append("</color>\n");
                    if (p.error != null) t.Append("<size=80%><color=#ff8a8a>").Append(Text.Safe(p.error)).Append("</color></size>\n");
                }
            }
            else if (who && state.match != null)
                foreach (var team in state.match.teams)
                {
                    t.Append(Text.In(team.color, team.name)).Append('\n');
                    foreach (var p in team.players) t.Append("  ").Append(Text.Safe(p.name)).Append('\n');
                }
            players.text = t.ToString();
        }

        static string Word(RunPlayer p)
        {
            if (!p.online && p.state != "finished") return "not connected";
            switch (p.state)
            {
                case "waiting": return "waiting";
                case "downloading": return "downloading" + (p.percent != null ? " " + p.percent + "%" : "");
                case "loading": return "loading";
                case "loaded": return "has the map";
                case "entering": return "going in";
                case "ready": return "ready";
                case "playing": return "playing";
                case "finished": return "finished";
                case "failed": return "could not load the map";
                case "left": return "left the song";
                default: return "lost";
            }
        }
    }
}
