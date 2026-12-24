using System;
using System.Collections;
using System.IO;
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
        public Sites Sites { get; private set; }
        /// <summary>With the site in use: another one after Sites.Moved.</summary>
        public Session Session => Sites?.Session;
        public Maps Maps { get; private set; }
        public Watcher Watcher { get; private set; }
        public Around Around { get; private set; }
        public Updates Updates { get; private set; }
        /// <summary>A picture more is there.</summary>
        public event Action PictureCame;
        UserInfo user;
        volatile bool started, updated;
        Song song;
        GameScenesManager scenes;

        /// <param name="instead">For testing: another address for our own site.</param>
        /// <param name="file">The mod's own.</param>
        public void Begin(string dir, Uri instead, string file)
        {
            Instance = this;
            var version = UnityGame.GameVersion.ToString();
            Sites = new Sites(dir, (folder, server) =>
            {
                var s = new Session(this, folder, server, Plugin.Version, "pc", version);
                s.Logs = new LogSender(Plugin.File_, folder, server, () => s.Store.Key, () => s.State?.you?.id, s.Mod, UnityGame.InstallPath);
                return s;
            }, instead);
            Watcher = new Watcher(() => Session.Server, () => Session.Store.Key, () => Session.Page?.match);
            Around = new Around(Sites, Watcher.Begin, Watcher.End);
            Watcher.Finished += Around.Watched;
            // the loader puts what lies in Pending in its place before anything is loaded
            var own = Path.GetFileName(file ?? "");
            if (own.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                Updates = Around.Updates = new Updates(dir, Path.Combine(UnityGame.InstallPath, "IPA", "Pending", "Plugins", own), Plugin.Version, "pc " + version.Split('_')[0],
                    instead == null ? new Uri(Updates.Home) : new UriBuilder(instead) { Scheme = "http", Path = "/releases/" }.Uri);
            if (Updates != null) Updates.Changed += () => updated = true;
            Sites.Moved += Moved;
            Moved();
            SceneManager.activeSceneChanged += (from, to) => { inGameCore = to.name == "GameCore"; if (inGameCore) visit = Theatre.On; };
            RoomButton.Add();
            StartCoroutine(Connect());
        }

        /// <summary>The first session, or one with another site: with maps and pictures of its own, asked for with its own key.</summary>
        void Moved()
        {
            var s = Session;
            Maps?.Close();
            Maps = new Maps(Session.FilesAt(s.Server), () => s.Store.Key, () => CanEnter);
            Maps.CoverCame += () => PictureCame?.Invoke();
            // after Around has closed what was open: pictures of other matches go too, before the map of our own is loaded
            s.Closing += () => Maps.Keep(s.State?.match);
            Know(s);
            if (started) s.Start();
        }

        // only for organisers to read, and for the replay file: who someone is, the key says
        void Know(Session s) { if (user != null) s.SetAccount(user.platformUserId, user.userName, user.platform == UserInfo.Platform.Steam ? "steam" : "oculuspc"); }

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
            if (who != null && who.Status == TaskStatus.RanToCompletion) user = who.Result;
            Know(Session);
            Told.Machine();
            started = true;
            Session.Start();
            Updates?.Start();
        }

        void OnApplicationQuit() => Quit();
        public void Quit() { try { Watcher?.End(); } finally { Updates?.Stop(); Sites?.Stop(); } }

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
                Sites.Tick();
                if (updated) { updated = false; PictureCame?.Invoke(); }
                Updates?.Allow(!inGameCore && song == null && !Session.Busy && !Around.Now.watching);
                song?.Tick();
            }
            catch (Exception e) { Plugin.Log.Error(e); }
        }

        // visit: only to watch. It stays so until the menu is there again, for a run of our own waits for that and not for the player
        bool inGameCore, visit;
        public bool InOtherSong => inGameCore && song == null && !visit;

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

        public void Load(Run run, Action<int> percent, Action<string> done)
        {
            // it has ended by now: this is for the day somebody changes the order
            Watcher.End();
            StartCoroutine(Maps.Load(run, percent, done));
        }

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
