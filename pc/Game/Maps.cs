using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using OneFifteen.Core;
using UnityEngine;
using UnityEngine.Networking;

namespace OneFifteen
{
    public sealed class LoadedMap
    {
        public string RunId, Hash;
        public BeatmapLevel Level;
        public BeatmapKey Key;
        public int MaxScore;
    }

    /// <summary>Gets maps and covers, and gets a map into memory. Everything slow is off the game's thread.</summary>
    public sealed class Maps
    {
        readonly string files;
        readonly Func<string> key;
        readonly Dictionary<string, Sprite> covers = new Dictionary<string, Sprite>();
        readonly HashSet<string> asked = new HashSet<string>();
        readonly Dictionary<string, float> fetched = new Dictionary<string, float>();
        readonly Func<bool> inMenu;
        // the newest load: an older one that is still going stops at its next step and touches nothing
        int newest;
        public LoadedMap Loaded { get; private set; }

        public Maps(Uri server, Func<string> key, Func<bool> inMenu)
        {
            this.key = key;
            this.inMenu = inMenu;
            files = server.ToString().TrimEnd('/');
        }

        static string Root => Path.Combine(Application.dataPath, "CustomLevels");

        UnityWebRequest Get(string path, DownloadHandler to)
        {
            var r = new UnityWebRequest(files + path, "GET", to, null) { redirectLimit = 0 };
            r.SetRequestHeader("Authorization", "Bearer " + key());
            return r;
        }

        const string Busy = "In another song.";

        public IEnumerator Load(Run run, Action<int> percent, Action<string> done)
        {
            var mine = ++newest;
            Loaded = null;
            while (!SongCore.Loader.AreSongsLoaded || SongCore.Loader.AreSongsLoading) yield return null;
            if (mine != newest) yield break;

            var folder = Path.Combine(Root, "One Fifteen " + run.hash);
            for (var again = false; SongCore.Loader.GetLevelByHash(run.hash) == null; again = true)
            {
                // a map that turned out to be another version is not fetched over and over
                var just = fetched.TryGetValue(run.hash, out var at) && Time.realtimeSinceStartup - at < 60;
                if (again && just) { done("The downloaded map is not the version this match uses."); yield break; }
                if (!just && (again || !File.Exists(Path.Combine(folder, "Info.dat"))))
                {
                    string failed = null;
                    yield return Download(run.hash, folder, () => mine == newest, percent, e => failed = e);
                    if (mine != newest) yield break;
                    if (failed != null) { done(failed); yield break; }
                    fetched[run.hash] = Time.realtimeSinceStartup;
                }
                // SongCore looks for new maps in the menu only, and says nothing when it does not
                if (!inMenu()) { done(Busy); yield break; }
                SongCore.Loader.Instance.RefreshSongs(false);
                yield return null;
                while (SongCore.Loader.AreSongsLoading) yield return null;
                if (mine != newest) yield break;
            }
            var level = SongCore.Loader.GetLevelByHash(run.hash);

            // SongCore says it is done a moment before the game itself knows the new map
            var model = SongCore.Loader.BeatmapLevelsModelSO;
            var until = Time.realtimeSinceStartup + 15;
            while (model.GetBeatmapLevel(level.levelID) == null && Time.realtimeSinceStartup < until) yield return null;
            if (mine != newest) yield break;
            if (!inMenu()) { done(Busy); yield break; }

            var found = level.GetBeatmapKeys().Where(k => k.beatmapCharacteristic.serializedName == run.mode && k.difficulty.SerializedName() == run.difficulty).ToList();
            if (found.Count == 0) { done("The map does not have the difficulty this match uses."); yield break; }

            var work = Read(level, found[0]);
            while (!work.IsCompleted) yield return null;
            if (mine != newest) yield break;
            if (work.IsFaulted || work.Result <= 0)
            {
                if (work.Exception != null) Plugin.Log.Error(work.Exception);
                done("The map's files could not be read.");
                yield break;
            }
            Loaded = new LoadedMap { RunId = run.id, Hash = run.hash.ToLowerInvariant(), Level = level, Key = found[0], MaxScore = work.Result };
            done(null);
        }

        /// <summary>The notes and the sound, once through the game's own loaders: what they keep is what the song will use.</summary>
        static async Task<int> Read(BeatmapLevel level, BeatmapKey beatmap)
        {
            var model = SongCore.Loader.BeatmapLevelsModelSO;
            var data = await model.LoadBeatmapLevelDataAsync(level.levelID, BeatmapLevelDataVersion.Original, CancellationToken.None);
            if (data.isError || data.beatmapLevelData == null) { Plugin.Log.Warn("The game has no data for " + level.levelID); return 0; }
            var container = BeatSaberMarkupLanguage.BeatSaberUI.DiContainer;
            var notes = await container.Resolve<BeatmapDataLoader>().LoadBeatmapDataAsync(data.beatmapLevelData, beatmap, level.beatsPerMinute, false, null, null, BeatmapLevelDataVersion.Original, null, null, false);
            if (notes == null) Plugin.Log.Warn("No notes in " + beatmap.SerializedName());
            return notes == null ? 0 : ScoreModel.ComputeMaxMultipliedScoreForBeatmap(notes);
        }

        IEnumerator Download(string hash, string folder, Func<bool> wanted, Action<int> percent, Action<string> failed)
        {
            var temp = Path.Combine(Path.GetTempPath(), "onefifteen-" + Guid.NewGuid().ToString("N") + ".zip");
            using (var r = Get("/maps/" + hash + ".zip", new DownloadHandlerFile(temp) { removeFileOnAbort = true }))
            {
                var going = r.SendWebRequest();
                var heardAt = Time.realtimeSinceStartup;
                ulong bytes = 0;
                percent(0);
                while (!going.isDone)
                {
                    if (!wanted()) { r.Abort(); yield break; }
                    // the player went into a song of their own: it is fetched again after it
                    if (!inMenu() && !SongCore.Loader.AreSongsLoading) { r.Abort(); failed(Busy); yield break; }
                    if (r.downloadedBytes != bytes) { bytes = r.downloadedBytes; heardAt = Time.realtimeSinceStartup; percent(Mathf.Clamp((int)(r.downloadProgress * 100), 0, 100) / 5 * 5); }
                    // not a limit on the whole: a slow line may take as long as it needs
                    else if (Time.realtimeSinceStartup - heardAt > 30) r.Abort();
                    yield return null;
                }
                if (r.result != UnityWebRequest.Result.Success)
                {
                    Plugin.Log.Warn("Map " + hash + ": " + r.responseCode + " " + r.error);
                    failed("The map could not be downloaded.");
                    yield break;
                }
            }
            var unpack = Task.Run(() => Unpack(temp, folder));
            while (!unpack.IsCompleted) yield return null;
            if (unpack.IsFaulted) { Plugin.Log.Error(unpack.Exception); failed("The map could not be saved."); yield break; }
            while (SongCore.Loader.AreSongsLoading) yield return null;
        }

        static void Unpack(string zip, string folder)
        {
            // beside its place first, so a crash never leaves half a map where the game looks
            var part = Path.Combine(Path.GetTempPath(), "onefifteen-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(part);
            using (var a = ZipFile.OpenRead(zip))
                foreach (var e in a.Entries)
                {
                    // maps are flat; a name with a path in it has no business here
                    if (e.Name == "" || e.Name != Path.GetFileName(e.FullName) || e.Length > 200L * 1024 * 1024) continue;
                    e.ExtractToFile(Path.Combine(part, e.Name), true);
                }
            Directory.CreateDirectory(folder);
            // Info.dat last: without it a folder is not a map, to the game and to us
            foreach (var f in Directory.GetFiles(part).OrderBy(f => Path.GetFileName(f).Equals("Info.dat", StringComparison.OrdinalIgnoreCase))) File.Copy(f, Path.Combine(folder, Path.GetFileName(f)), true);
            Directory.Delete(part, true);
            File.Delete(zip);
        }

        /// <summary>A map's cover, or null for now: `later` is called when it has come.</summary>
        public Sprite Cover(string hash, Action later)
        {
            if (covers.TryGetValue(hash, out var s)) return s;
            if (asked.Add(hash)) Host.Instance.StartCoroutine(FetchCover(hash, later));
            return null;
        }

        IEnumerator FetchCover(string hash, Action later)
        {
            using (var r = Get("/covers/" + hash, new DownloadHandlerTexture(true)))
            {
                yield return r.SendWebRequest();
                // a picture is made on the game's thread: not while a song is on
                while (Host.Instance.Session.InSong || Host.Instance.InOtherSong) yield return null;
                if (r.result != UnityWebRequest.Result.Success) { yield return new WaitForSecondsRealtime(20); asked.Remove(hash); yield break; }
                var t = DownloadHandlerTexture.GetContent(r);
                covers[hash] = Sprite.Create(t, new Rect(0, 0, t.width, t.height), new Vector2(0.5f, 0.5f), 100, 0, SpriteMeshType.FullRect);
                later();
            }
        }
    }
}
