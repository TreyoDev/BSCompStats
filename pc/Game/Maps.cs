using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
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
        readonly Dictionary<string, Texture2D> covers = new Dictionary<string, Texture2D>();
        readonly HashSet<string> asked = new HashSet<string>();
        readonly Queue<string> wanted = new Queue<string>();
        readonly Dictionary<string, int> missed = new Dictionary<string, int>();
        bool fetching;
        readonly Dictionary<string, float> fetched = new Dictionary<string, float>();
        // maps here whose sound could not be played, by the game's own ids
        readonly HashSet<string> silent = new HashSet<string>();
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
            BeatmapLevel level;
            for (var again = false; ; again = true)
            {
                level = Find(run.hash);
                if (level != null)
                {
                    if (!inMenu()) { done(Busy); yield break; }
                    var plays = Plays(level);
                    while (!plays.IsCompleted) yield return null;
                    if (mine != newest) yield break;
                    if (plays.Result) break;
                    // the hash does not cover the sound. A copy of the player's own is left as it is: ours goes beside it
                    Plugin.Log.Warn("The sound of " + level.levelID + " cannot be played");
                    silent.Add(level.levelID);
                }

                // a map that turned out to be another version is not fetched over and over
                var just = fetched.TryGetValue(run.hash, out var at) && Time.realtimeSinceStartup - at < 60;
                if (again && just) { done(silent.Any(id => Is(id, run.hash)) ? "The map's sound cannot be played." : "The downloaded map is not the version this match uses."); yield break; }
                if (!just && (again || level != null || !File.Exists(Path.Combine(folder, "Info.dat"))))
                {
                    string failed = null;
                    yield return Download(run.hash, folder, () => mine == newest, percent, e => failed = e);
                    if (mine != newest) yield break;
                    if (failed != null) { done(failed); yield break; }
                    fetched[run.hash] = Time.realtimeSinceStartup;
                    if (Ours(run.hash) is BeatmapLevel replaced) silent.Remove(replaced.levelID);
                }
                // SongCore looks for new maps in the menu only, and says nothing when it does not
                if (!inMenu()) { done(Busy); yield break; }
                SongCore.Loader.Instance.RefreshSongs(false);
                yield return null;
                while (SongCore.Loader.AreSongsLoading) yield return null;
                if (mine != newest) yield break;
            }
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

        static bool Is(string levelId, string hash) => levelId.StartsWith("custom_level_" + hash, StringComparison.OrdinalIgnoreCase);
        static BeatmapLevel Ours(string hash) => SongCore.Loader.CustomLevels.FirstOrDefault(l => Path.GetFileName(l.Key) == "One Fifteen " + hash && Is(l.Value.levelID, hash)).Value;

        /// <summary>The map, from any folder. Of two copies SongCore gives one the plain id; ours is asked for by its folder.</summary>
        BeatmapLevel Find(string hash) => new[] { SongCore.Loader.GetLevelByHash(hash), Ours(hash) }.FirstOrDefault(l => l != null && !silent.Contains(l.levelID));

        /// <summary>
        /// Opens the sound as the song will and asks what the game asks once the song would begin, when it is too late to say so.
        /// Anything else that is wrong is Read's to say.
        /// </summary>
        static async Task<bool> Plays(BeatmapLevel level)
        {
            // SongCore says it is done a moment before the game itself knows the new map
            var model = SongCore.Loader.BeatmapLevelsModelSO;
            var until = Time.realtimeSinceStartup + 15;
            while (model.GetBeatmapLevel(level.levelID) == null && Time.realtimeSinceStartup < until) await Task.Yield();
            AudioClipAsyncLoader loader = null;
            IBeatmapLevelData files = null;
            try
            {
                files = (await model.LoadBeatmapLevelDataAsync(level.levelID, BeatmapLevelDataVersion.Original, CancellationToken.None)).beatmapLevelData;
                if (files == null) return true;
                loader = BeatSaberMarkupLanguage.BeatSaberUI.DiContainer.Resolve<AudioClipAsyncLoader>();
                var clip = await loader.LoadSong(files);
                if (clip == null) return false;
                clip.LoadAudioData();
                until = Time.realtimeSinceStartup + 15;
                while (clip.loadState == AudioDataLoadState.Loading && Time.realtimeSinceStartup < until) await Task.Yield();
                return clip.loadState != AudioDataLoadState.Failed && clip.samples != 0 && clip.length != 0;
            }
            catch (Exception e) { Plugin.Log.Warn(e); return false; }
            finally { loader?.UnloadSong(files); }
        }

        /// <summary>The notes, once through the game's own loaders: what they keep is what the song will use.</summary>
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

        /// <summary>A map's cover, or null for now: CoverCame is called when there is one more.</summary>
        public Texture2D Cover(string hash)
        {
            if (covers.TryGetValue(hash, out var t)) return t;
            if (asked.Add(hash))
            {
                wanted.Enqueue(hash);
                if (!fetching) Host.Instance.StartCoroutine(FetchCovers());
            }
            return null;
        }
        public event Action CoverCame;

        /// <summary>One after the other, so that a whole pool of them never comes in one frame.</summary>
        IEnumerator FetchCovers()
        {
            fetching = true;
            while (wanted.Count > 0)
            {
                var hash = wanted.Dequeue();
                Task<byte[]> work = null;
                using (var r = Get("/covers/" + hash, new DownloadHandlerBuffer()))
                {
                    r.timeout = 30;
                    yield return r.SendWebRequest();
                    if (r.result == UnityWebRequest.Result.Success) { var file = r.downloadHandler.data; work = Task.Run(() => Pixels(file)); }
                }
                while (work != null && !work.IsCompleted) yield return null;
                // a picture is made on the game's thread: not while a song is on
                while (Host.Instance.Session.InSong || Host.Instance.InOtherSong) yield return null;
                if (work == null || work.IsFaulted)
                {
                    if (work != null) Plugin.Log.Warn("Cover " + hash + ": " + work.Exception.GetBaseException().Message);
                    Host.Instance.StartCoroutine(Again(hash));
                    continue;
                }
                var t = new Texture2D(CoverSize, CoverSize, TextureFormat.BGRA32, true) { name = "Cover " + hash, wrapMode = TextureWrapMode.Clamp, hideFlags = HideFlags.DontUnloadUnusedAsset };
                t.SetPixelData(work.Result, 0);
                t.Apply(true, true);
                covers[hash] = t;
                CoverCame?.Invoke();
                yield return null;
            }
            fetching = false;
        }

        IEnumerator Again(string hash)
        {
            missed.TryGetValue(hash, out var n);
            missed[hash] = ++n;
            yield return new WaitForSecondsRealtime(Mathf.Min(300, 20 * n));
            asked.Remove(hash);
            Cover(hash);
        }

        const int CoverSize = 400;

        /// <summary>The middle of the picture as a square, lowest row first as the game wants it. Not on the game's thread.</summary>
        static byte[] Pixels(byte[] file)
        {
            using (var from = new MemoryStream(file))
            using (var all = new Bitmap(from))
            using (var square = new Bitmap(CoverSize, CoverSize, PixelFormat.Format32bppArgb))
            {
                using (var g = System.Drawing.Graphics.FromImage(square))
                using (var edge = new ImageAttributes())
                {
                    // else the outermost pixels are mixed with nothing and come out half clear
                    edge.SetWrapMode(System.Drawing.Drawing2D.WrapMode.TileFlipXY);
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    var side = Math.Min(all.Width, all.Height);
                    g.DrawImage(all, new Rectangle(0, 0, CoverSize, CoverSize), (all.Width - side) / 2, (all.Height - side) / 2, side, side, GraphicsUnit.Pixel, edge);
                }
                var bits = square.LockBits(new Rectangle(0, 0, CoverSize, CoverSize), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                var to = new byte[CoverSize * CoverSize * 4];
                for (var y = 0; y < CoverSize; y++) Marshal.Copy(bits.Scan0 + y * bits.Stride, to, (CoverSize - 1 - y) * CoverSize * 4, CoverSize * 4);
                square.UnlockBits(bits);
                return to;
            }
        }
    }
}
