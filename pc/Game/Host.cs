using System;
using System.Collections;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using BeatSaberMarkupLanguage;
using IPA.Utilities;
using OneFifteen.Core;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace OneFifteen
{
    /// <summary>Lives as long as the game: gives the session its time each frame, and does in the game what it asks for.</summary>
    public sealed class Host : MonoBehaviour, IGame
    {
        public static Host Instance { get; private set; }
        public Session Session { get; private set; }
        public Maps Maps { get; private set; }
        Song song;
        GameScenesManager scenes;

        public void Begin(string dir, Uri server)
        {
            Instance = this;
            Session = new Session(this, dir, server, Plugin.Version, "pc", UnityGame.GameVersion.ToString());
            Maps = new Maps(Session.FilesAt(server), () => Session.Store.Key, () => CanEnter);
            SceneManager.activeSceneChanged += (from, to) => inGameCore = to.name == "GameCore";
            RoomButton.Add();
            StartCoroutine(Connect());
        }

        /// <summary>Once the menu is there: before that nothing can be done anyway, and by then the game knows whose account it runs on.</summary>
        IEnumerator Connect()
        {
            var menu = BeatSaberMarkupLanguage.Util.MainMenuAwaiter.WaitForMainMenuAsync();
            while (!menu.IsCompleted) yield return null;
            Task<UserInfo> who = null;
            try { who = BeatSaberMarkupLanguage.BeatSaberUI.DiContainer.Resolve<IPlatformUserModel>().GetUserInfo(CancellationToken.None); }
            catch (Exception e) { Plugin.Log.Warn("The game does not say whose account this is: " + e.Message); }
            var until = Time.realtimeSinceStartup + 10;
            while (who != null && !who.IsCompleted && Time.realtimeSinceStartup < until) yield return null;
            // only for organisers to read, and for the replay file: who someone is, the key says
            if (who != null && who.Status == TaskStatus.RanToCompletion && who.Result is UserInfo u)
                Session.SetAccount(u.platformUserId, u.userName, u.platform == UserInfo.Platform.Steam ? "steam" : "oculuspc");
            Session.Start();
        }

        void OnApplicationQuit() => Session?.Stop();

        // after the game has moved everything for this frame: what is taken down is what is seen
        void LateUpdate()
        {
            try { song?.Frame(); }
            catch (Exception e) { Plugin.Log.Error(e); }
        }

        void Update()
        {
            // nothing we do may ever reach into the game's own frame
            try
            {
                Session.Tick();
                song?.Tick();
            }
            catch (Exception e) { Plugin.Log.Error(e); }
        }

        bool inGameCore;
        public bool InOtherSong => inGameCore && song == null;

        public bool CanEnter
        {
            get
            {
                if (song != null || inGameCore || SongCore.Loader.AreSongsLoading) return false;
                if (scenes == null) scenes = Resources.FindObjectsOfTypeAll<GameScenesManager>().FirstOrDefault();
                if (scenes == null || scenes.isInTransition) return false;
                var names = scenes.GetCurrentlyLoadedSceneNames();
                return names.Contains("MainMenu") && !names.Contains("GameCore");
            }
        }

        public void Load(Run run, Action<int> percent, Action<string> done) => StartCoroutine(Maps.Load(run, percent, done));

        public void Enter(Run run)
        {
            var map = Maps.Loaded;
            // loaded for another run after all: it is loaded again
            if (map == null || map.RunId != run.id) { Plugin.Log.Warn("The map in memory is not this run's"); Session.Ended(); return; }
            song = new Song(run, map, Session, () => song = null);
            try { song.Enter(); }
            catch (Exception e)
            {
                Plugin.Log.Error(e);
                song = null;
                Session.Ended();
            }
        }

        public void BeginAt(double local) => song?.BeginAt(local);
        public void Leave()
        {
            if (song != null) song.Leave();
            else Session.Ended();
        }

        /// <summary>For the patches: whether the song that is on is one of ours.</summary>
        internal static Song Current => Instance != null ? Instance.song : null;
    }
}
