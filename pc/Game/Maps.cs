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

    /// <summary>Gets maps and pictures, and gets a map into memory. Everything slow is off the game's thread.</summary>
    public sealed class Maps
    {
        readonly string files;
        readonly Func<string> key;
        // covers, logos and players' pictures, by their path on the server
        readonly Dictionary<string, Texture2D> pictures = new Dictionary<string, Texture2D>();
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

        /// <summary>What is on its way is not wanted any more. What was asked to be told of it is not.</summary>
        public void Drop() => newest++;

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

        /// <summary>Somebody's whole play of a map that is over. Null when there is none to be had.</summary>
        public IEnumerator Play(string matchMap, string player, Func<bool> wanted, Action<List<Core.Piece>> done)
        {
            byte[] all;
            using (var r = Get("/plays/" + Uri.EscapeDataString(matchMap) + "/" + Uri.EscapeDataString(player), new DownloadHandlerBuffer()))
            {
                var going = r.SendWebRequest();
                var heardAt = Time.realtimeSinceStartup;
                ulong bytes = 0;
                while (!going.isDone)
                {
                    if (!wanted()) { r.Abort(); yield break; }
                    if (r.downloadedBytes != bytes) { bytes = r.downloadedBytes; heardAt = Time.realtimeSinceStartup; }
                    if (bytes > MostPlay || Time.realtimeSinceStartup - heardAt > 30) r.Abort();
                    yield return null;
                }
                if (!wanted()) yield break;
                if (r.result != UnityWebRequest.Result.Success) { Plugin.Log.Warn("A play is not to be had: " + r.responseCode); done(null); yield break; }
                all = r.downloadHandler.data;
            }
            var read = Task.Run(() => Core.Piece.All(all));
            while (!read.IsCompleted) yield return null;
            if (!wanted()) yield break;
            if (read.IsFaulted) Plugin.Log.Warn(read.Exception.GetBaseException());
            done(read.IsFaulted ? null : read.Result);
        }
        // 4 KB for each second of a song
        const ulong MostPlay = 16 * 1024 * 1024;

        IEnumerator Download(string hash, string folder, Func<bool> wanted, Action<int> percent, Action<string> failed)
        {
            var from = Time.realtimeSinceStartup;
            ulong size;
            var temp = Path.Combine(Path.GetTempPath(), "onefifteen-" + Guid.NewGuid().ToString("N") + ".zip");
            using (var r = Get("/maps/" + hash + ".zip", new DownloadHandlerFile(temp) { removeFileOnAbort = true }))
            {
                var going = r.SendWebRequest();
                var heardAt = Time.realtimeSinceStartup;
                ulong bytes = 0;
                percent(0);
                while (!going.isDone)
                {
                    if (r.downloadedBytes > Taken.MostFile) r.Abort();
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
                    _ = Task.Run(() => File.Delete(temp));
                    failed("The map could not be downloaded.");
                    yield break;
                }
                size = r.downloadedBytes;
            }
            Plugin.Log.Info("Map " + hash + " downloaded in " + (int)((Time.realtimeSinceStartup - from) * 1000) + " ms, " + size / 1024 + " KB");
            var unpack = Task.Run(() => Taken.Unpack(temp, folder));
            while (!unpack.IsCompleted) yield return null;
            if (unpack.IsFaulted) { Plugin.Log.Error(unpack.Exception); failed("The map could not be saved."); yield break; }
            while (SongCore.Loader.AreSongsLoading) yield return null;
        }

        /// <summary>A map's cover, or null for now: CoverCame is called when there is one more.</summary>
        public Texture2D Cover(string hash) => Picture("covers/" + hash);
        /// <summary>The same for a team's logo or a player's picture.</summary>
        public Texture2D Photo(string id) => Picture("pictures/" + id);
        Texture2D Picture(string path)
        {
            if (pictures.TryGetValue(path, out var t)) return t;
            if (asked.Add(path))
            {
                wanted.Enqueue(path);
                if (!fetching) Host.Instance.StartCoroutine(FetchPictures());
            }
            return null;
        }
        public event Action CoverCame;

        /// <summary>Lets go of every picture but those of these matches, and of what was still to be fetched. Before a map of our own is loaded nothing else may stay.</summary>
        public void Keep(params Match[] matches)
        {
            var keep = new HashSet<string>(matches.Where(m => m != null).SelectMany(m => m.maps.Select(x => "covers/" + x.hash).Concat(m.teams.SelectMany(t => t.players.Select(p => p.picture).Append(t.picture)).Where(p => p != null).Select(p => "pictures/" + p))));
            foreach (var path in asked.Where(p => !keep.Contains(p)).ToList())
            {
                asked.Remove(path);
                missed.Remove(path);
                if (!pictures.TryGetValue(path, out var t)) continue;
                pictures.Remove(path);
                UnityEngine.Object.Destroy(t);
            }
            var still = wanted.Where(keep.Contains).ToList();
            wanted.Clear();
            foreach (var path in still) wanted.Enqueue(path);
        }

        /// <summary>Another site is in use now: nothing more is fetched from this one.</summary>
        public void Close() { newest++; Loaded = null; CoverCame = null; Keep(); }

        static bool SongOn => Host.Instance.Session.InSong || Host.Instance.InOtherSong;

        /// <summary>One after the other, so that a whole pool of them never comes in one frame.</summary>
        IEnumerator FetchPictures()
        {
            fetching = true;
            while (wanted.Count > 0)
            {
                // nothing is fetched, read or made while a song is on
                while (SongOn) yield return null;
                if (wanted.Count == 0) break;
                var path = wanted.Dequeue();
                // (let go of and asked for again while it was on its way: it came all the same)
                if (pictures.ContainsKey(path)) continue;
                var size = path.StartsWith("covers/") ? CoverSize : PhotoSize;
                var broken = false;
                Task<byte[]> work = null;
                using (var r = Get("/" + path, new DownloadHandlerBuffer()))
                {
                    r.timeout = 30;
                    var going = r.SendWebRequest();
                    while (!going.isDone)
                    {
                        if (!broken && SongOn) { broken = true; r.Abort(); }
                        if (r.downloadedBytes > Taken.MostPicture) r.Abort();
                        yield return null;
                    }
                    if (!broken && r.result == UnityWebRequest.Result.Success) { var file = r.downloadHandler.data; work = Task.Run(() => Pixels(file, size)); }
                }
                // (not wanted any more meanwhile)
                if (!asked.Contains(path)) continue;
                if (broken) { wanted.Enqueue(path); continue; }
                while (work != null && !work.IsCompleted) yield return null;
                while (SongOn) yield return null;
                if (!asked.Contains(path)) continue;
                if (work == null || work.IsFaulted)
                {
                    if (work != null) Plugin.Log.Warn(path + ": " + work.Exception.GetBaseException().Message);
                    Host.Instance.StartCoroutine(Again(path));
                    continue;
                }
                var t = new Texture2D(size, size, TextureFormat.BGRA32, true) { name = "One Fifteen " + path, wrapMode = TextureWrapMode.Clamp, hideFlags = HideFlags.DontUnloadUnusedAsset };
                t.SetPixelData(work.Result, 0);
                t.Apply(true, true);
                pictures[path] = t;
                CoverCame?.Invoke();
                yield return null;
            }
            fetching = false;
        }

        IEnumerator Again(string path)
        {
            missed.TryGetValue(path, out var n);
            missed[path] = ++n;
            yield return new WaitForSecondsRealtime(Mathf.Min(300, 20 * n));
            if (pictures.ContainsKey(path) || !asked.Remove(path)) yield break;
            Picture(path);
        }

        const int CoverSize = 400, PhotoSize = 128;

        /// <summary>The middle of the picture as a square, lowest row first as the game wants it. Not on the game's thread.</summary>
        static byte[] Pixels(byte[] file, int size)
        {
            if (!Taken.Fits(file)) throw new InvalidDataException("not a picture to open");
            using (var from = new MemoryStream(file))
            using (var all = new Bitmap(from))
            using (var square = new Bitmap(size, size, PixelFormat.Format32bppArgb))
            {
                using (var g = System.Drawing.Graphics.FromImage(square))
                using (var edge = new ImageAttributes())
                {
                    // else the outermost pixels are mixed with nothing and come out half clear
                    edge.SetWrapMode(System.Drawing.Drawing2D.WrapMode.TileFlipXY);
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    var side = Math.Min(all.Width, all.Height);
                    g.DrawImage(all, new Rectangle(0, 0, size, size), (all.Width - side) / 2, (all.Height - side) / 2, side, side, GraphicsUnit.Pixel, edge);
                }
                var bits = square.LockBits(new Rectangle(0, 0, size, size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                var to = new byte[size * size * 4];
                for (var y = 0; y < size; y++) Marshal.Copy(bits.Scan0 + y * bits.Stride, to, (size - 1 - y) * size * 4, size * 4);
                square.UnlockBits(bits);
                return to;
            }
        }
    }
}
