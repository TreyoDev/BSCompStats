using System;
using System.Linq;
using BeatSaberMarkupLanguage;
using IPA.Utilities;
using OneFifteen.Core;
using UnityEngine;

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
            Maps = new Maps(server, () => Session.Store.Key);
            Session.Start();
            RoomButton.Add();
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

        public bool CanEnter
        {
            get
            {
                if (song != null || SongCore.Loader.AreSongsLoading) return false;
                if (scenes == null) scenes = Resources.FindObjectsOfTypeAll<GameScenesManager>().FirstOrDefault();
                if (scenes == null || scenes.isInTransition) return false;
                var names = scenes.GetCurrentlyLoadedSceneNames();
                return names.Contains("MainMenu") && !names.Contains("GameCore");
            }
        }

        public void Load(Run run, Action<int> percent, Action<string> done) => StartCoroutine(Maps.Load(run, percent, done));

        public void Enter(Run run)
        {
            song = new Song(run, Maps.Loaded, Session, () => song = null);
            try { song.Enter(); }
            catch (Exception e)
            {
                Plugin.Log.Error(e);
                song = null;
                Session.Ended(null);
            }
        }

        public void BeginAt(double local) => song?.BeginAt(local);
        public void Leave() => song?.Leave();

        /// <summary>For the patches: whether the song that is on is one of ours.</summary>
        internal static Song Current => Instance != null ? Instance.song : null;
    }
}
