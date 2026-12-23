using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace OneFifteen.Core
{
    /// <summary>
    /// Replays on the player's own disk: `unsent` until the server has said what becomes of them, then beside it. Sent one at a time and
    /// only while the game is quiet (no song loaded, held or playing). All of it off the game's thread.
    /// </summary>
    public sealed class Replays
    {
        const long KeepBytes = 500L * 1024 * 1024, MostBytes = 32L * 1024 * 1024;
        const int KeepDays = 30;

        readonly string kept, unsent;
        readonly Uri server;
        readonly Func<string> key;
        readonly Func<string, bool> resultWaits;
        readonly SemaphoreSlim signal = new SemaphoreSlim(0);
        readonly object gate = new object();
        readonly Random random = new Random();
        readonly HttpClient http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = Timeout.InfiniteTimeSpan, MaxResponseContentBufferSize = 64 * 1024 };
        CancellationTokenSource going = new CancellationTokenSource();
        bool quiet, started, stopped, sooner;

        /// <summary>Seconds between tries.</summary>
        public double[] Waits = { 5, 15, 60, 300 };

        /// <param name="server">.../mod</param>
        /// <param name="resultWaits">Whether the run's result has not been confirmed yet: its replay waits for that.</param>
        public Replays(string dir, Uri server, Func<string> key, Func<string, bool> resultWaits)
        {
            kept = Path.Combine(dir, "replays");
            unsent = Path.Combine(kept, "unsent");
            this.server = server;
            this.key = key;
            this.resultWaits = resultWaits;
            http.DefaultRequestHeaders.ExpectContinue = false;
        }

        public void Start()
        {
            if (started) return;
            started = true;
            Task.Run(Run);
        }

        /// <summary>For good: the game is closing.</summary>
        public void Stop() { stopped = true; Quiet(false); }

        /// <summary>Said by the game's thread whenever it changes: whether anything may be sent.</summary>
        public void Quiet(bool now)
        {
            CancellationTokenSource old = null;
            lock (gate)
            {
                if (quiet == now) return;
                quiet = now;
                if (!now) { old = going; going = new CancellationTokenSource(); }
            }
            if (old != null) Task.Run(() => old.Cancel());
            else signal.Release();
        }

        /// <summary>Something happened that makes another try worth it: a connection, a confirmed result.</summary>
        public void Sooner() { sooner = true; signal.Release(); }

        /// <summary>On the recorder's thread.</summary>
        public void Save(string runId, Bsor replay)
        {
            Directory.CreateDirectory(unsent);
            var file = Path.Combine(unsent, runId + ".bsor");
            using (var f = new FileStream(file + ".new", FileMode.Create, FileAccess.Write)) { replay.Write(f); f.Flush(true); }
            if (File.Exists(file)) File.Delete(file);
            File.Move(file + ".new", file);
            Sooner();
        }

        async Task Run()
        {
            var tries = 0;
            try { Directory.CreateDirectory(unsent); Clean(); } catch (Exception e) { Log.Warn("Replays: " + e.Message); }
            while (!stopped)
            {
                var pending = false;
                var token = going.Token;
                if (sooner) { sooner = false; tries = 0; }
                if (quiet && key() != null)
                {
                    foreach (var file in Files(unsent).OrderBy(f => f.LastWriteTimeUtc))
                    {
                        if (!quiet || token.IsCancellationRequested) break;
                        var run = Path.GetFileNameWithoutExtension(file.Name);
                        if (resultWaits(run)) continue;
                        try
                        {
                            if (await Final(run, file, token).ConfigureAwait(false)) { Keep(file); continue; }
                        }
                        catch (Exception e) { if (!token.IsCancellationRequested && tries == 0) Log.Info("A replay was not sent yet: " + (e.InnerException ?? e).Message); }
                        pending = true;
                    }
                }
                if (!pending || token.IsCancellationRequested) await signal.WaitAsync().ConfigureAwait(false);
                else
                {
                    double wait;
                    lock (random) wait = Waits[Math.Min(tries++, Waits.Length - 1)] * (0.75 + random.NextDouble() / 2);
                    await signal.WaitAsync(TimeSpan.FromSeconds(wait)).ConfigureAwait(false);
                }
            }
        }

        static IEnumerable<FileInfo> Files(string dir) => Directory.Exists(dir) ? new DirectoryInfo(dir).GetFiles("*.bsor") : new FileInfo[0];

#pragma warning disable 649
        sealed class Answer { public string status, reason; }
#pragma warning restore 649

        /// <summary>Asks, sends if it is wanted. True when the server has said the last word about it.</summary>
        async Task<bool> Final(string run, FileInfo file, CancellationToken token)
        {
            if (file.Length > MostBytes) { Log.Warn("The replay of " + run + " is too large to send"); return true; }
            var a = await Say(new HttpRequestMessage(HttpMethod.Get, Address(run)), 30, token).ConfigureAwait(false);
            if (a?.status == "wanted")
            {
                using (var f = new FileStream(file.FullName, FileMode.Open, FileAccess.Read, FileShare.Read, 16 * 1024))
                {
                    string sum;
                    using (var sha = SHA256.Create()) sum = string.Concat(sha.ComputeHash(f).Select(b => b.ToString("x2")));
                    f.Position = 0;
                    var put = new HttpRequestMessage(HttpMethod.Put, Address(run)) { Content = new StreamContent(f, 16 * 1024) };
                    put.Content.Headers.ContentLength = file.Length;
                    put.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
                    put.Headers.Add("X-Sha256", sum);
                    // half a minute, and time for a line of 20 KB a second
                    a = await Say(put, 30 + file.Length / 20000.0, token).ConfigureAwait(false);
                }
            }
            if (a?.status == "kept") Log.Info("The replay of " + run + " is on the server");
            if (a?.status == "not-kept") Log.Info("The server does not keep the replay of " + run + ": " + a.reason);
            return a?.status == "kept" || a?.status == "not-kept";
        }

        string Address(string run) => server.ToString().TrimEnd('/') + "/replays/" + Uri.EscapeDataString(run);

        async Task<Answer> Say(HttpRequestMessage m, double seconds, CancellationToken token)
        {
            using (m)
            using (var limit = CancellationTokenSource.CreateLinkedTokenSource(token))
            {
                limit.CancelAfter(TimeSpan.FromSeconds(seconds));
                m.Headers.TryAddWithoutValidation("Authorization", "Bearer " + key());
                using (var r = await http.SendAsync(m, HttpCompletionOption.ResponseContentRead, limit.Token).ConfigureAwait(false))
                {
                    var text = await r.Content.ReadAsStringAsync().ConfigureAwait(false);
                    try { return Json.Read<Answer>(text); } catch (Exception) { return null; }
                }
            }
        }

        void Keep(FileInfo file)
        {
            var to = Path.Combine(kept, file.Name);
            if (File.Exists(to)) File.Delete(to);
            File.Move(file.FullName, to);
            Clean();
        }

        void Clean()
        {
            foreach (var f in Files(unsent).Where(f => f.LastWriteTimeUtc < DateTime.UtcNow.AddDays(-KeepDays)).ToList())
            {
                var to = Path.Combine(kept, f.Name);
                if (File.Exists(to)) f.Delete(); else f.MoveTo(to);
            }
            long sum = 0;
            foreach (var f in Files(kept).OrderByDescending(f => f.LastWriteTimeUtc)) if ((sum += f.Length) > KeepBytes) f.Delete();
        }
    }
}
