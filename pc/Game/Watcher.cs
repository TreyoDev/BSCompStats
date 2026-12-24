using System;
using System.Collections;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using BeatSaberMarkupLanguage;
using OneFifteen.Core;
using UnityEngine;
using UnityEngine.Networking;

namespace OneFifteen
{
    /// <summary>Somebody else's match, live: the connection, the picture's clock, the stage and the sound. Nothing of it is there while nothing is watched.</summary>
    public sealed class Watcher
    {
        readonly Func<Uri> server;
        readonly Func<string> key;
        readonly Func<Match> match;
        Watch watch;
        Stage stage;
        Tune tune;
        Watch.Show show;
        float speed, tellAt;

        /// <param name="server">The address of the site in use, as the session has it (".../mod/ws").</param>
        /// <param name="key">This game's key there.</param>
        /// <param name="match">The match on the page that is open, for its maps and the teams' colours. May say null.</param>
        public Watcher(Func<Uri> server, Func<string> key, Func<Match> match)
        {
            this.server = server;
            this.key = key;
            this.match = match;
        }

        /// <summary>Null when nothing is watched.</summary>
        public WatchNow Now { get; private set; }
        /// <summary>A map that is over has been watched, or was left.</summary>
        public event Action Finished;
        /// <summary>At most four times a second.</summary>
        public event Action Changed;

        /// <param name="past">A map of it that is over. Null: live.</param>
        public void Begin(string matchId, MatchMap past)
        {
            End();
            Plugin.Log.Info("Watching match " + matchId + (past != null ? ", a map that is over: " + past.matchMapId : ", live"));
            if (past != null) { Past(past); return; }
            try
            {
                var at = server();
                // this site's, for as long as this is watched: after a change of site `key` is another one's
                var with = key();
                watch = new Watch(Watch.AddressOf(at), () => with, matchId);
                Now = new WatchNow { status = "Waiting" };
                stage = Stage.Make(Frame, p => TimeOf(p, show?.Clock?.Time ?? double.NaN), End);
                if (Sound) tune = new Tune(Session.FilesAt(at), () => with);
                watch.Start();
            }
            catch (Exception e) { Plugin.Log.Error("Not watching: " + e); End(); }
        }

        /// <summary>At once, whenever and as often as anybody likes.</summary>
        public void End()
        {
            // each by itself: what fails in one keeps nothing of the others
            if (way != null) { way = null; Host.Instance.Maps.Drop(); }
            if (Now != null) Plugin.Log.Info("Not watching any more");
            var i = inside;
            inside = null;
            try { if (i != null && i == Theatre.Now) i.Leave(); } catch (Exception e) { Plugin.Log.Error(e); }
            var (w, s, t) = (watch, stage, tune);
            watch = null; stage = null; tune = null; show = null; Now = null; tellAt = 0;
            try { w?.Stop(); } catch (Exception e) { Plugin.Log.Error(e); }
            try { t?.End(); } catch (Exception e) { Plugin.Log.Error(e); }
            try { if (s != null) s.End(); } catch (Exception e) { Plugin.Log.Error(e); }
        }

        const string Choice = "OneFifteen.WatchSound";
        /// <summary>Off until it is asked for; kept from then on.</summary>
        public bool Sound
        {
            get => PlayerPrefs.GetInt(Choice, 0) == 1;
            set
            {
                if (Sound == value) return;
                PlayerPrefs.SetInt(Choice, value ? 1 : 0);
                if (watch == null) return;
                tune?.End();
                // (in the map there is the map's own)
                tune = value && inside == null ? new Tune(Session.FilesAt(server()), key) : null;
                tune?.Play(show?.Run?.hash);
            }
        }

        static double TimeOf(Watched p, double now) => p.Line.Reach(out _, out var to, out _, out _) ? Math.Min(now, to) : now;

        /// <summary>Every frame, asked by the stage: the song's time to show.</summary>
        double Frame()
        {
            if (watch == null) return double.NaN;
            var t = watch.Frame();
            var s = watch.Now;
            if (s != show) Another(s);
            tune?.Follow(t, s.Clock?.Rate ?? 0);
            if (Time.unscaledTime < tellAt) return t;
            tellAt = Time.unscaledTime + 0.25f;
            Tell(s, t);
            Changed?.Invoke();
            return t;
        }

        /// <summary>Another run, or something new about who is in it.</summary>
        void Another(Watch.Show s)
        {
            var other = show?.Run?.id != s.Run?.id;
            show = s;
            var m = match();
            if (other)
            {
                // another song: that map is not the place for it. What is going on is on the board outside
                if (inside != null) inside.Leave();
                if (way != null) { way = null; Now.going = null; Host.Instance.Maps.Drop(); }
                speed = s.Run == null ? 0 : SpeedOf(s.Run);
                Now.runId = s.Run?.id;
                Now.map = s.Run == null ? null : m?.maps.FirstOrDefault(x => x.id == s.Run.mapId) ?? new MatchMap { id = s.Run.mapId, hash = s.Run.hash, difficulty = s.Run.difficulty, mode = s.Run.mode };
                tune?.Play(s.Run?.hash);
            }
            Now.players = s.Players.Select(p => new WatchPlayer { id = p.Who.id, name = p.Who.name, teamId = p.Who.teamId }).ToList();
            stage.Cast(s.Players, m != null && m.teams.Count == 2 ? Side.Of(m) : null, speed);
        }

        // ------------------------------------------------------------ in the map itself

        /// <summary>The way into a map that is being prepared: what comes for another one is let go of.</summary>
        object way;
        Theatre inside;

        // the hash becomes the name of a folder, and not every site is ours
        static bool Fit(string hash) => hash != null && System.Text.RegularExpressions.Regex.IsMatch(hash, "^[0-9a-fA-F]{40}\\z");

        void Going(string how, bool trouble = false)
        {
            if (Now == null) return;
            Now.going = how; Now.trouble = trouble;
            Changed?.Invoke();
        }
        void Stuck(string why) { Plugin.Log.Warn("Not into the map: " + why); way = null; Going(why, true); }

        /// <summary>From the live picture into its map.</summary>
        public void Inside()
        {
            var run = show?.Run;
            if (watch == null || run == null || way != null || inside != null || !Host.Instance.CanEnter) return;
            if (!Fit(run.hash)) { Stuck("The map cannot be loaded"); return; }
            var mine = way = new object();
            Going("Loading");
            Host.Instance.StartCoroutine(Host.Instance.Maps.Load(run, n => { if (way == mine) Going("Downloading " + n + "%"); }, wrong =>
            {
                if (way != mine) return;
                if (wrong != null) { Stuck(wrong); return; }
                Enter(run.mapId, show.Players, () => { var t = Frame(); return new Theatre.Moment { time = t, rate = show?.Clock?.Rate ?? 0, status = watch?.Status(t) }; }, p => TimeOf(p, show?.Clock?.Time ?? double.NaN));
            }));
        }

        /// <summary>A map that is over: it and everybody's play of it are fetched, and in.</summary>
        void Past(MatchMap map)
        {
            var m = match();
            Now = new WatchNow { past = true, map = map };
            if (m == null || !Fit(map.hash)) { Stuck("The map cannot be loaded"); return; }
            var mine = way = new object();
            Going("Loading");
            var people = m.teams.SelectMany(t => t.players.Where(p => map.plays.Contains(p.id)).Take(m.teams.Count > 1 ? Lane.Most / 2 : Lane.Most).Select(p => new Watched(new RunPlayer { id = p.id, name = p.name, teamId = t.id, state = "done" }, null))).ToArray();
            int open = people.Length;
            var loaded = false;
            var maps = Host.Instance.Maps;
            void Ready()
            {
                if (way != mine || !loaded || open > 0) return;
                var here = people.Where(p => p.Line.Start != null).ToArray();
                if (here.Length == 0) { Stuck("The plays could not be loaded"); return; }
                double Until(Watched p) => p.Line.Reach(out _, out var to, out _, out _) ? to : 0;
                Enter(map.id, here, null, p => Math.Min(Until(p), inside == null ? 0 : inside.Time));
            }
            foreach (var p in people)
                Host.Instance.StartCoroutine(maps.Play(map.matchMapId, p.Who.id, () => way == mine, all =>
                {
                    if (all != null) foreach (var piece in all) p.Line.Add(piece, 0);
                    open--;
                    Ready();
                }));
            Host.Instance.StartCoroutine(maps.Load(new Run { id = "past", hash = map.hash, mode = map.mode, difficulty = map.difficulty }, n => { if (way == mine) Going("Downloading " + n + "%"); }, wrong =>
            {
                if (way != mine) return;
                if (wrong != null) { Stuck(wrong); return; }
                loaded = true;
                Ready();
            }));
        }

        void Enter(string mapId, Watched[] people, Func<Theatre.Moment> clock, Func<Watched, double> time)
        {
            var m = match();
            var map = Host.Instance.Maps.Loaded;
            way = null;
            if (!Host.Instance.CanEnter || map == null) { Stuck("Not possible now"); return; }
            var sides = m != null && m.teams.Count == 2 ? Side.Of(m) : null;
            // a team beside each other, and of each as many as there is room for
            var order = sides == null ? people : sides.SelectMany(s => people.Where(p => p.Who.teamId == s.Team.id).Take(Lane.Most / 2)).ToArray();
            if (order.Length == 0) order = people;
            tune?.End();
            tune = null;
            if (stage != null) stage.gameObject.SetActive(false);
            Theatre t = null;
            try { t = inside = Theatre.Enter(map.Level, map.Key, order, sides, Deciding.Of(m, mapId), clock, time, () => Outside(t)); Going(null); Plugin.Log.Info("Into the map, with " + order.Length + " players"); }
            catch (Exception e)
            {
                Plugin.Log.Error(e);
                // live, the board goes on as before; a map that is over has the reason on it
                if (!Now.past) Outside(null);
                Stuck("The map cannot be loaded");
            }
        }

        /// <summary>The menu comes back. Not told when it was ended from here: then nothing is watched any more.</summary>
        void Outside(Theatre t)
        {
            if (Now == null || inside != t) return;
            inside = null;
            if (Now.past) { Finished?.Invoke(); return; }
            if (stage != null) stage.gameObject.SetActive(true);
            if (Sound && watch != null) { tune = new Tune(Session.FilesAt(server()), key); tune.Play(show?.Run?.hash); }
        }

        /// <summary>The map's jump speed, when the player has the map. 0: not known.</summary>
        static float SpeedOf(Run run)
        {
            try
            {
                var level = Level(run.hash);
                if (level != null)
                    foreach (var k in level.GetBeatmapKeys())
                        if (k.beatmapCharacteristic.serializedName == run.mode && k.difficulty.SerializedName() == run.difficulty) return level.GetDifficultyBeatmapData(k.beatmapCharacteristic, k.difficulty)?.noteJumpMovementSpeed ?? 0;
            }
            catch (Exception e) { Plugin.Log.Warn("The map's jump speed: " + e.Message); }
            return 0;
        }

        internal static BeatmapLevel Level(string hash) => hash == null || !SongCore.Loader.AreSongsLoaded ? null : SongCore.Loader.GetLevelByHash(hash);

        void Tell(Watch.Show s, double t)
        {
            var c = s.Clock;
            for (var i = 0; i < s.Players.Length; i++)
            {
                var p = s.Players[i];
                var o = Now.players[i];
                o.playing = p.Who.state == "playing";
                var any = p.Line.Reach(out _, out var to, out _, out _);
                if (any && !double.IsNaN(t))
                {
                    // they may have finished by now, but not in what is shown
                    o.playing |= t < to - 0.05;
                    o.waiting = !c.Over && !p.Line.Ended && t > to - 0.05;
                    p.Line.Numbers(t, out var n);
                    Put(o, n.score, n.maxSoFar, n.combo, n.misses, n.failed);
                }
                else
                {
                    // an old mod, or the picture is still to come: what their game says itself
                    var n = p.Live;
                    o.waiting = n == null;
                    if (n != null) Put(o, n.score, n.maxSoFar, n.combo, n.misses, n.failed);
                }
            }
            Now.status = watch.Status(t);
        }

        static void Put(WatchPlayer o, int score, int most, int combo, int misses, bool failed)
        {
            o.score = score; o.combo = combo; o.misses = misses; o.failed = failed;
            o.accuracy = most > 0 ? (double)score / most : 0;
        }

        /// <summary>The song itself, beside the picture. The picture never waits for it.</summary>
        sealed class Tune
        {
            readonly Uri files;
            readonly Func<string> key;
            readonly CancellationTokenSource stop = new CancellationTokenSource();
            CancellationTokenSource one;
            AudioSource source;
            SongPreviewPlayer menu;
            Action free;
            bool quiet, paused;

            public Tune(Uri files, Func<string> key) { this.files = files; this.key = key; }

            /// <summary>Another song, or none.</summary>
            public void Play(string hash)
            {
                Silence();
                // (it becomes part of an address)
                if (hash == null || stop.IsCancellationRequested || !System.Text.RegularExpressions.Regex.IsMatch(hash, "^[0-9a-fA-F]{40}\\z")) return;
                one = new CancellationTokenSource();
                _ = Get(hash.ToLowerInvariant(), one.Token);
            }

            public void End() { stop.Cancel(); Silence(); }

            void Silence()
            {
                one?.Cancel();
                one = null;
                if (source != null) { source.Stop(); source.clip = null; UnityEngine.Object.Destroy(source.gameObject); }
                source = null;
                var f = free;
                free = null;
                f?.Invoke();
                if (quiet && menu != null) menu.UnPauseCurrentChannel();
                quiet = false;
            }

            /// <summary>On the game's thread throughout, but for what is said to be elsewhere. What comes too late is let go of.</summary>
            async Task Get(string hash, CancellationToken token)
            {
                Action drop = null;
                try
                {
                    var loader = BeatSaberUI.DiContainer.Resolve<AudioClipAsyncLoader>();
                    AudioClip clip = null;
                    var level = Level(hash);
                    if (level != null)
                    {
                        var data = (await SongCore.Loader.BeatmapLevelsModelSO.LoadBeatmapLevelDataAsync(level.levelID, BeatmapLevelDataVersion.Original, CancellationToken.None)).beatmapLevelData;
                        if (token.IsCancellationRequested) return;
                        if (data != null) { drop = () => loader.UnloadSong(data); clip = await loader.LoadSong(data); }
                    }
                    if (clip == null && !token.IsCancellationRequested)
                    {
                        drop?.Invoke();
                        drop = null;
                        var file = await Fetch(hash, token);
                        if (file == null) return;
                        drop = () => { loader.Unload(file); Task.Run(() => Away(file)); };
                        if (!token.IsCancellationRequested) clip = await loader.Load(file);
                    }
                    if (clip == null || token.IsCancellationRequested) return;
                    menu = Resources.FindObjectsOfTypeAll<SongPreviewPlayer>().FirstOrDefault(p => p.isActiveAndEnabled);
                    source = new GameObject("One Fifteen sound").AddComponent<AudioSource>();
                    source.playOnAwake = false;
                    source.spatialBlend = 0;
                    // through the same mixer as the menu's music, so as loud as the player has that
                    var theirs = menu == null ? null : menu.GetComponentInChildren<AudioSource>(true);
                    if (theirs != null) source.outputAudioMixerGroup = theirs.outputAudioMixerGroup;
                    if (menu != null) { menu.PauseCurrentChannel(); quiet = true; }
                    source.clip = clip;
                    free = drop;
                    drop = null;
                    paused = true;
                }
                catch (Exception e) { if (!token.IsCancellationRequested) Plugin.Log.Warn("No sound for what is watched: " + e.Message); }
                finally { drop?.Invoke(); }
            }

            /// <summary>Only the sound, from the map as the site has it, into a file of its own: the map does not go among the player's.</summary>
            async Task<string> Fetch(string hash, CancellationToken token)
            {
                byte[] zip;
                using (var r = new UnityWebRequest(files.ToString().TrimEnd('/') + "/maps/" + hash + ".zip", "GET", new DownloadHandlerBuffer(), null) { redirectLimit = 0 })
                {
                    r.SetRequestHeader("Authorization", "Bearer " + key());
                    // broken off in the same moment as everything else, not a frame later
                    using (token.Register(r.Abort))
                    {
                        var going = r.SendWebRequest();
                        while (!going.isDone)
                        {
                            if (r.downloadedBytes > Taken.MostFile) r.Abort();
                            await Task.Yield();
                        }
                    }
                    if (token.IsCancellationRequested) return null;
                    if (r.result != UnityWebRequest.Result.Success) { Plugin.Log.Info("The sound of what is watched is not to be had: " + r.responseCode); return null; }
                    zip = r.downloadHandler.data;
                }
                return await Task.Run(() =>
                {
                    using (var a = new ZipArchive(new MemoryStream(zip)))
                    {
                        var info = a.Entries.FirstOrDefault(e => e.FullName.Equals("Info.dat", StringComparison.OrdinalIgnoreCase));
                        if (info == null) return null;
                        string name;
                        using (var s = new MemoryStream()) { Taken.Copy(info, s, 1024 * 1024); s.Position = 0; name = Watch.SoundFile(new StreamReader(s).ReadToEnd()); }
                        var sound = a.Entries.FirstOrDefault(e => e.FullName.Equals(name, StringComparison.OrdinalIgnoreCase));
                        if (sound == null || token.IsCancellationRequested) return null;
                        var file = Path.Combine(Path.GetTempPath(), "onefifteen-watch-" + Guid.NewGuid().ToString("N") + (Path.GetExtension(name).Equals(".wav", StringComparison.OrdinalIgnoreCase) ? ".wav" : ".ogg"));
                        try { using (var f = new FileStream(file, FileMode.CreateNew, FileAccess.Write)) Taken.Copy(sound, f, Taken.MostFile); }
                        catch (Exception) { File.Delete(file); throw; }
                        return file;
                    }
                });
            }

            static void Away(string file)
            {
                // the game may still have it open for a moment
                for (var i = 0; i < 10; i++) { try { File.Delete(file); return; } catch (Exception) { Thread.Sleep(300); } }
            }

            /// <summary>Every frame: runs with the picture, stands still with it, and is put right when it is more than 60 ms off.</summary>
            public void Follow(double t, double rate)
            {
                if (source == null || source.clip == null) return;
                if (double.IsNaN(t) || rate == 0 || t < 0 || t >= source.clip.length - 0.1)
                {
                    if (!paused) { source.Pause(); paused = true; }
                    return;
                }
                // the picture hurries or slows by at most 3%: with it, so that it need not be put right again and again
                source.pitch = (float)rate;
                if (paused) { source.time = (float)t; source.Play(); paused = false; look = Time.unscaledTime + 0.5f; }
                else if (Math.Abs(source.time - t) > 0.06 && Time.unscaledTime > look) { source.time = (float)t; look = Time.unscaledTime + 0.5f; }
            }
            float look;
        }
    }
}
