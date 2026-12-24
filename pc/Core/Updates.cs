using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace OneFifteen.Core
{
    /// <summary>
    /// Newer versions of this mod. It looks whether there is one; only when the player wants that, always or this once, is it fetched, and used from the next start of the game on. All of it on
    /// other threads and only while the game is in its menu with no run on: anything else stops it at once. What is not signed by us is never written anywhere.
    /// </summary>
    public sealed class Updates
    {
        /// <summary>What a release says of itself, in update.json. The signature beside it is of exactly those bytes.</summary>
        public sealed class Release { public string version; public Dictionary<string, Piece> files; }
        public sealed class Piece { public string name, sha256; public int size; }

        /// <summary>The key it has to be signed with (RSA 3072, SHA-256, PKCS #1). Its other half is in no repo and on no site.</summary>
        public const string Ours = "wAK564t1iQqnY+I6Tw+jjB6ffxqbVOREQrslN2EC2W8d1rvS3Cz2s1+Qa1F51tdo0qgOyAU9ohas5TA4Ov6yXpqxtAabB+DdBj+H4h1OriL/n6emLxD/uM5OpjBBvYzgeM0ro8VGA728TPEXeZ4KAa/svV1Iy1WRUviX7/9XA1QZJCvX3M7GJYs4U3bW8MBaZrPC/9b7U+yl7kaM0wiRAUaFos5mAOQ8LvjyYVCFKaswwQ1IE24RawTeW9HMyRc7AXhJDFHOK2f1zTsCS+vRHuA4Jz2kJHafpi0/9KecQwr7x8mK/dxpJPRKAoDiSsR1fWBMfHBcxImZ3JMXxjEIyIy4KzHZ7SO6ShrsNEmNmrvoct+9qqtluAckQ14tS18MNjPHf928NsHMfkazsGkuW7Tqz7tw4KTKXkbiUO58C4CHSRndwxHA+orwO5Lv2fY7AM7CqwVzB7oPreLW/BxaDWLUoXwnVs4hrtbFlDWKqEmbPXLTZUZ08ZyNnaMbA1TZ";
        public const string Home = "https://github.com/TreyoDev/one-fifteen/releases/";
        const int Most = 32 * 1024 * 1024;

        readonly string file, pending, aside, version, platform;
        readonly Uri home;
        readonly RSAParameters key;
        readonly SemaphoreSlim signal = new SemaphoreSlim(0);
        readonly object gate = new object();
        CancellationTokenSource going = new CancellationTokenSource();
        volatile bool allowed, stopped, started, once, again, fetching, failed;
        long looked;
        volatile string choice, newest, ready;
        /// <summary>One of the three has changed. On any thread.</summary>
        public event Action Changed;

        /// <summary>Seconds: between tries that failed, and between looks when nothing did.</summary>
        public double[] Waits = { 60, 600, 3600 };
        public double Every = 600, Answer = 120, Fresh = 30;

        /// <summary>"on", "off", or null: never asked.</summary>
        public string Choice => choice;
        /// <summary>A version newer than this one. Null: none known.</summary>
        public string Newest => newest;
        /// <summary>The version the next start of the game will have. Null: this one.</summary>
        public string Ready => ready;

        /// <summary>"now": it is being fetched. "failed": the player asked for it and it did not come. Null: neither.</summary>
        public string Doing => ready != null && ready == newest ? null : fetching ? "now" : once && failed ? "failed" : null;

        /// <param name="dir">The mod's own folder.</param>
        /// <param name="pending">The file the game's loader takes at its next start.</param>
        /// <param name="platform">"pc 1.40.8": what runs here, for no other file is any use.</param>
        /// <param name="home">Where the releases are.</param>
        /// <param name="key">For tests: another key than ours.</param>
        public Updates(string dir, string pending, string version, string platform, Uri home, string key = Ours)
        {
            file = Path.Combine(dir, "updates.txt");
            aside = Path.Combine(dir, "update.part");
            this.pending = pending; this.version = version; this.platform = platform; this.home = home;
            this.key = new RSAParameters { Modulus = Convert.FromBase64String(key), Exponent = new byte[] { 1, 0, 1 } };
            try { if (File.Exists(file)) choice = File.ReadAllText(file).Trim() == "on" ? "on" : "off"; }
            catch (Exception e) { choice = "off"; Log.Warn("Whether to update could not be read: " + e.Message); }
        }

        public void Set(bool on)
        {
            var now = on ? "on" : "off";
            if (choice == now) return;
            choice = now;
            if (!on) once = fetching = false;
            Log.Info("Updates by itself: " + now);
            Task.Run(() =>
            {
                lock (file)
                    try
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(file));
                        Store.Replace(file, choice + "\n");
                        // what waits for the next start is not wanted any more
                        if (choice == "off" && ready != null) { File.Delete(pending); ready = null; Changed?.Invoke(); }
                    }
                    catch (Exception e) { Log.Warn("Whether to update could not be written: " + e.Message); }
            });
            if (on) signal.Release(); else Break();
        }

        /// <summary>The newest one, this once, whatever the answer to always is.</summary>
        public void Now()
        {
            if (Doing == "now" || (ready != null && ready == newest)) return;
            Log.Info("Pressed: update now");
            once = fetching = again = true;
            failed = false;
            Changed?.Invoke();
            signal.Release();
        }

        /// <summary>The player may be about to look at it: whether there is one is asked anew, if that was not just now.</summary>
        public void Peek()
        {
            if ((DateTime.UtcNow - new DateTime(Interlocked.Read(ref looked))).TotalSeconds < Fresh) return;
            again = true;
            signal.Release();
        }

        public void Start()
        {
            if (started) return;
            started = true;
            Task.Run(Run);
        }

        public void Stop() { stopped = true; Allow(false); signal.Release(); }

        /// <summary>Said by the game's thread, as often as it likes: whether anything may go on now.</summary>
        public void Allow(bool now)
        {
            if (allowed == now) return;
            allowed = now;
            if (now) signal.Release(); else Break();
        }

        void Break()
        {
            CancellationTokenSource old;
            lock (gate) { old = going; going = new CancellationTokenSource(); }
            Task.Run(() => old.Cancel());
        }

        async Task Run()
        {
            int tries = 0;
            var next = DateTime.MinValue;
            string wanted = null;
            while (!stopped)
            {
                // the answer has changed: at once
                if (choice != wanted) { wanted = choice; if (wanted == "on") next = DateTime.MinValue; }
                if (again) { again = false; next = DateTime.MinValue; tries = 0; }
                var wait = (next - DateTime.UtcNow).TotalSeconds;
                if (!allowed || wait > 0)
                {
                    await signal.WaitAsync(allowed ? TimeSpan.FromSeconds(Math.Min(wait, 3600) + 0.01) : Timeout.InfiniteTimeSpan).ConfigureAwait(false);
                    continue;
                }
                CancellationToken token;
                lock (gate) token = going.Token;
                try
                {
                    await Look(token).ConfigureAwait(false);
                    tries = 0;
                    Interlocked.Exchange(ref looked, DateTime.UtcNow.Ticks);
                    // (unless it was asked for in the meantime)
                    if (!again) Fetching(false);
                    next = DateTime.UtcNow.AddSeconds(Every);
                }
                catch (Exception e)
                {
                    // it was told to stop, and goes on when it may
                    if (token.IsCancellationRequested) continue;
                    if (tries == 0) Log.Info("No update: " + e.GetBaseException().Message);
                    next = DateTime.UtcNow.AddSeconds(Waits[Math.Min(tries++, Waits.Length - 1)]);
                    if (again) continue;
                    failed = true;
                    Fetching(false);
                }
            }
        }

        void Fetching(bool on)
        {
            if (fetching == on) return;
            fetching = on;
            Changed?.Invoke();
        }

        bool Wanted => choice == "on" || once;

        async Task Look(CancellationToken token)
        {
            using (var http = new HttpClient(new HttpClientHandler { UseCookies = false }) { Timeout = TimeSpan.FromSeconds(Answer) })
            {
                http.DefaultRequestHeaders.UserAgent.ParseAdd("OneFifteen");
                var said = await Get(http, "latest/download/update.json", 64 * 1024, token).ConfigureAwait(false);
                var signed = await Get(http, "latest/download/update.sig", 4096, token).ConfigureAwait(false);
                var r = Read(said, signed);
                if (!Newer(r.version, version)) return;
                if (r.files == null || !r.files.TryGetValue(platform, out var piece) || piece == null) { Log.Info("Version " + r.version + " is not for this game"); return; }
                if (newest != r.version) { newest = r.version; Log.Info("There is a newer version: " + newest); Changed?.Invoke(); }
                if (!Wanted || ready == r.version) return;
                Fetching(true);
                if (piece.size <= 0 || piece.size > Most || piece.name != Path.GetFileName(piece.name)) throw new InvalidDataException("a file that cannot be right");
                var data = await Get(http, "download/v" + r.version + "/" + piece.name, piece.size, token).ConfigureAwait(false);
                if (data.Length != piece.size || Hash(data) != piece.sha256) throw new InvalidDataException("the file is not the one that was signed");
                lock (file)
                {
                    if (!Wanted || token.IsCancellationRequested) return;
                    // whole on the disk first: the loader takes whatever lies there
                    Directory.CreateDirectory(Path.GetDirectoryName(aside));
                    using (var f = new FileStream(aside, FileMode.Create, FileAccess.Write)) { f.Write(data, 0, data.Length); f.Flush(true); }
                    Directory.CreateDirectory(Path.GetDirectoryName(pending));
                    if (File.Exists(pending)) File.Delete(pending);
                    File.Move(aside, pending);
                    ready = r.version;
                }
                Log.Info("Version " + r.version + " is used from the next start on");
                Changed?.Invoke();
            }
        }

        async Task<byte[]> Get(HttpClient http, string path, int most, CancellationToken token)
        {
            using (var r = await http.GetAsync(new Uri(home, path), HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false))
            {
                if (!r.IsSuccessStatusCode) throw new IOException("the answer was " + (int)r.StatusCode);
                using (var from = await r.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (token.Register(from.Dispose))
                {
                    var all = new MemoryStream();
                    var some = new byte[32 * 1024];
                    int n;
                    while ((n = await from.ReadAsync(some, 0, some.Length, token).ConfigureAwait(false)) > 0)
                    {
                        if (all.Length + n > most) throw new InvalidDataException("more than there should be");
                        all.Write(some, 0, n);
                    }
                    token.ThrowIfCancellationRequested();
                    return all.ToArray();
                }
            }
        }

        /// <summary>Throws when it is not signed with the key.</summary>
        public Release Read(byte[] said, byte[] signature)
        {
            using (var rsa = RSA.Create())
            {
                rsa.ImportParameters(key);
                if (signature.Length != key.Modulus.Length || !rsa.VerifyData(said, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1)) throw new InvalidDataException("it is not signed by us");
            }
            return Json.Read<Release>(System.Text.Encoding.UTF8.GetString(said)) ?? throw new InvalidDataException("it says nothing");
        }

        public static string Hash(byte[] of) { using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(of)).Replace("-", "").ToLowerInvariant(); }

        /// <summary>Three numbers, and nothing else: whatever is not that is never newer.</summary>
        public static bool Newer(string a, string than)
        {
            int[] x = Numbers(a), y = Numbers(than);
            if (x == null || y == null) return false;
            for (var i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] > y[i];
            return false;
        }
        static int[] Numbers(string v)
        {
            var p = (v ?? "").Split('.');
            var n = new int[3];
            if (p.Length != 3) return null;
            for (var i = 0; i < 3; i++) if (p[i].Length == 0 || p[i].Length > 6 || !int.TryParse(p[i], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out n[i])) return null;
            return n;
        }
    }
}
