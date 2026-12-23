using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.FloatingScreen;
using HarmonyLib;
using OneFifteen.Core;
using UnityEngine;
using UnityEngine.EventSystems;

namespace OneFifteen
{
    /// <summary>
    /// Watching in the map itself: the game loads it with its lights and its sound as for a campaign level, which no leaderboard listens to, but no block of its
    /// own ever comes and the viewer holds no sabers. The players stand in it side by side. The viewer is moved, never the players.
    /// </summary>
    public sealed class Theatre : MonoBehaviour, IDesk
    {
        static Theatre on;
        public static bool On => on != null;
        public static Theatre Now => on;

        /// <summary>A live picture's time (NaN: nothing to show), how fast it runs (0: it stands still), and what is up with it.</summary>
        public struct Moment { public double time, rate; public string status; }

        /// <summary>Whose time is it: the picture's (live), or the song's (null: a play that is over, which can be stopped and wound).</summary>
        Func<Moment> clock;
        Func<Watched, double> time;
        Action gone;
        Watched[] players;
        Side[] sides;
        float speed;
        Hall hall;
        Desk desk;
        FloatingScreen board;
        readonly HallNow now = new HallNow();
        AudioTimeSyncController audio;
        GameSongController song;
        IReturnToMenuController back;
        Transform viewer, head;
        bool leaving;
        float tellAt;

        /// <summary>Where the song is.</summary>
        public double Time => audio == null ? double.NaN : audio.songTime;
        public Seen View { get; private set; } = Seen.All;
        public int Who { get; private set; }

        public static Theatre Enter(BeatmapLevel level, BeatmapKey key, Watched[] players, Side[] sides, Func<Moment> clock, Func<Watched, double> time, Action gone)
        {
            if (on != null) throw new InvalidOperationException("already in a map");
            var o = new GameObject("One Fifteen theatre");
            DontDestroyOnLoad(o);
            var t = on = o.AddComponent<Theatre>();
            t.players = players; t.sides = sides; t.clock = clock; t.time = time; t.gone = gone;
            t.now.live = clock != null; t.now.song = level.songName;
            t.now.players = players.Take(HallNow.Most).Select(p => new WatchPlayer { id = p.Who.id, name = p.Who.name, teamId = p.Who.teamId, waiting = true }).ToList();
            t.speed = level.GetDifficultyBeatmapData(key.beatmapCharacteristic, key.difficulty)?.noteJumpMovementSpeed ?? 0;
            var c = BeatSaberUI.DiContainer;
            var own = c.Resolve<PlayerDataModel>().playerData.playerSpecificSettings;
            // nothing to do with a player's own settings: none of it is played, and none of this is kept
            var settings = own.CopyWith(leftHanded: false, noTextsAndHuds: true, automaticPlayerHeight: false, playerHeight: 1.8f, autoRestart: false, hideNoteSpawnEffect: true);
            try
            {
                Resources.FindObjectsOfTypeAll<MenuTransitionsHelper>().First().StartMissionLevel("OneFifteen", in key, level, null,
                    GameplayModifiers.noModifiers.CopyWith(noFailOn0Energy: true), new MissionObjective[0], settings, c.Resolve<EnvironmentsListModel>(), null, (setup, r) => t.Left());
                t.StartCoroutine(t.Settle());
                return t;
            }
            catch (Exception) { on = null; Destroy(o); throw; }
        }

        static T Here<T>() where T : Component => Resources.FindObjectsOfTypeAll<T>().FirstOrDefault(x => x.gameObject.scene.IsValid() && x.gameObject.activeInHierarchy);

        IEnumerator Settle()
        {
            // before the song's first moment, so that no block of the map's own is ever made
            BeatmapObjectSpawnController spawner;
            while ((spawner = Here<BeatmapObjectSpawnController>()) == null) yield return null;
            spawner.StopSpawning();
            foreach (var s in Resources.FindObjectsOfTypeAll<SaberManager>()) if (s.gameObject.scene.IsValid()) s.disableSabers = true;
            song = Here<GameSongController>();
            back = Resources.FindObjectsOfTypeAll<MissionLevelReturnToMenuController>().FirstOrDefault(x => x.gameObject.scene.IsValid());
            while (spawner != null && !spawner.isInitialized) yield return null;
            if (leaving || spawner == null) yield break;
            audio = Here<AudioTimeSyncController>();
            try { Furnish(spawner); }
            catch (Exception e) { Plugin.Log.Error("Not possible to watch in the map: " + e); Leave(); }
        }

        static object Get(object o, string field) => AccessTools.Field(o.GetType(), field).GetValue(o);

        void Furnish(BeatmapObjectSpawnController spawner)
        {
            var body = Here<PlayerTransforms>();
            head = (Transform)Get(body, "_headTransform");
            var origin = (Transform)Get(body, "_originTransform");
            // between the game's own room and the viewer in it: moved instead of anything of the game's
            viewer = new GameObject("One Fifteen viewer").transform;
            viewer.SetParent(origin.parent, false);
            origin.SetParent(viewer, false);

            // the pointers of the pause menu, without the menu
            var menu = Resources.FindObjectsOfTypeAll<PauseMenuManager>().First(x => x.gameObject.scene.IsValid()).transform;
            var hands = menu.GetComponentsInChildren<Transform>(true).First(x => x.name == "MenuControllers");
            var pointer = menu.GetComponentInChildren<EventSystem>(true).transform;
            hands.SetParent(viewer, false);
            pointer.SetParent(viewer, false);
            hands.gameObject.SetActive(true);
            pointer.gameObject.SetActive(true);

            var colors = (ColorScheme)Get((ColorManager)Get(Resources.FindObjectsOfTypeAll<NoteCutCoreEffectsSpawner>().First(x => x.gameObject.scene.IsValid()), "_colorManager"), "_colorScheme");
            var data = (IReadonlyBeatmapData)Get(spawner, "_beatmapData");
            var distance = ((IVariableMovementDataProvider)Get(spawner, "_variableMovementDataProvider")).jumpDistance;
            hall = Hall.Make(players, sides, new[] { colors.saberAColor, colors.saberBColor }, data, speed, distance, Frame, time);

            board = FloatingScreen.CreateFloatingScreen(new Vector2(160, 48), false, Vector3.zero, Quaternion.identity);
            board.transform.localScale *= 0.42f;
            board.transform.SetParent(viewer, false);
            board.transform.localPosition = new Vector3(0, 0.72f, 1.15f);
            board.transform.localRotation = Quaternion.Euler(48, 0, 0);
            desk = new Desk(new Group((RectTransform)board.transform, 0, 0), this);
            Look(View, Who);
        }

        /// <summary>Every frame: the moment to show. The song goes with a live picture; a play that is over goes with the song.</summary>
        double Frame()
        {
            // the connection goes on however the song stands
            var live = clock == null ? default : clock();
            now.status = live.status;
            if (audio == null || audio.state == AudioTimeSyncController.State.Stopped) return double.NaN;
            if (clock == null) return audio.songTime;
            var t = live.time;
            var playing = audio.state == AudioTimeSyncController.State.Playing;
            // where the picture stands still the song does too, and it has not begun before its first moment
            if (double.IsNaN(t) || live.rate == 0 || t < 0) { if (playing) song.PauseSong(); return t; }
            if (t >= audio.songEndTime - 0.1) return t;
            if (!playing) { song.ResumeSong(); song.SeekTo((float)t); }
            else if (Math.Abs(audio.songTime - t) > 0.12) song.SeekTo((float)t);
            return t;
        }

        public void Wind(double by) { if (clock == null && song != null) song.SeekTo(Mathf.Clamp(audio.songTime + (float)by, 0, audio.songEndTime - 1)); }
        public void Hold()
        {
            if (clock != null || song == null) return;
            if (audio.state == AudioTimeSyncController.State.Playing) song.PauseSong(); else song.ResumeSong();
            Tell();
        }
        // whoever chooses a player wants to see them; from where, stays as it was
        public void Look(int who) => Look(View == Seen.All ? Seen.Shoulder : View, who);
        public void Look(Seen view) => Look(view, Who);
        public void Look(Seen view, int who)
        {
            View = view;
            Who = Mathf.Clamp(who, 0, Math.Max(0, now.players.Count - 1));
            if (hall == null) return;
            // from the side the next one would stand in the way
            hall.Only = view == Seen.Side ? Who : -1;
            hall.Inside = view == Seen.Place || view == Seen.Eyes ? Who : -1;
            Place(true);
            Tell();
        }

        void LateUpdate()
        {
            if (hall == null || leaving) return;
            try
            {
                if (View == Seen.Eyes) Place();
                if (UnityEngine.Time.unscaledTime < tellAt) return;
                tellAt = UnityEngine.Time.unscaledTime + 0.25f;
                Tell();
            }
            catch (Exception e) { Plugin.Log.Error(e); View = Seen.All; }
        }

        /// <summary>The menu button: the desk goes, and comes again.</summary>
        public void Button()
        {
            // no desk yet, or it could not be made: there always is a way out
            if (board == null || desk == null) Leave(); else board.gameObject.SetActive(!board.gameObject.activeSelf);
        }

        void Tell()
        {
            if (desk == null) return;
            now.seen = View; now.who = Who;
            now.time = Math.Max(0, Time); now.length = audio.songLength;
            now.still = audio.state != AudioTimeSyncController.State.Playing;
            for (var i = 0; i < now.players.Count; i++)
            {
                var p = players[i];
                var o = now.players[i];
                o.waiting = !p.Line.Reach(out _, out _, out _, out _);
                p.Line.Numbers(time(p), out var n);
                o.score = n.score; o.combo = n.combo; o.misses = n.misses; o.failed = n.failed;
                o.accuracy = n.maxSoFar > 0 ? (double)n.score / n.maxSoFar : 0;
                hall.Say(i, Desk.Numbers(o));
            }
            desk.Show(now, sides);
        }

        void Place(bool fresh = false)
        {
            var x = Lane.FullX(Who, hall.Count);
            var (at, turn) = View switch
            {
                Seen.All => (new Vector3(0, 0.9f, -4.6f), 0f),
                Seen.Behind => (new Vector3(x, 0.5f, -2.7f), 0f),
                // near enough to be with them, as in the game's own multiplayer, and turned a little to what they hit
                Seen.Shoulder => (new Vector3(x + 0.75f, 0.15f, -1.35f), -8f),
                Seen.Side => (new Vector3(x + 3.2f, 0, 1.2f), -90f),
                _ => (new Vector3(x, 0, 0), 0f),
            };
            var way = Quaternion.Euler(0, turn, 0);
            if (View == Seen.Eyes)
            {
                var f = default(Frame);
                if (hall.Pose(Who, ref f))
                {
                    // their head, its trembling taken out; the viewer can still look around in it
                    way = Quaternion.Slerp(viewer.rotation, new Quaternion(f.head.qx, f.head.qy, f.head.qz, f.head.qw), fresh ? 1 : 1 - Mathf.Exp(-UnityEngine.Time.unscaledDeltaTime * 10));
                    at = new Vector3(x + f.head.x, f.head.y, f.head.z) - way * viewer.InverseTransformPoint(head.position);
                }
            }
            viewer.SetPositionAndRotation(at, way);
            hall.Face(turn);
        }

        /// <summary>Back to the menu, whenever: also while it is still being loaded.</summary>
        public void Leave()
        {
            if (leaving) return;
            leaving = true;
            End();
            StartCoroutine(Out());
        }

        /// <summary>The game does not hear of it while it is still going in: asked as soon as it does, so that a run of the player's own never waits for more than that.</summary>
        IEnumerator Out()
        {
            var scenes = Resources.FindObjectsOfTypeAll<GameScenesManager>().First();
            while (back == null || scenes.isInTransition) yield return null;
            back.ReturnToMenu();
        }

        void End()
        {
            var h = hall;
            hall = null;
            desk = null;
            if (h != null) h.End();
        }

        void Left()
        {
            End();
            on = null;
            Destroy(gameObject);
            gone?.Invoke();
        }
    }
}
