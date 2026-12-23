using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace OneFifteen.Core
{
    /// <summary>
    /// What this mod did, in a file of its own, so that it can be understood afterwards. A thread of its own writes it: whoever says something
    /// only puts it in a queue. What has been written is there after a crash too. See design/V3.md, "The log, and sending it".
    /// </summary>
    public sealed class LogFile
    {
        /// <summary>From here on only what went wrong; from there on nothing more.</summary>
        public long FullAt = 1024 * 1024, EndAt = 1536 * 1024;
        const int Waiting = 5000, LongestLine = 4000, Old = 3;
        const string Closed = "closed";

        struct Line { public DateTime at; public string level, text; }
        readonly string dir;
        readonly ConcurrentQueue<Line> queue = new ConcurrentQueue<Line>();
        readonly AutoResetEvent some = new AutoResetEvent(false);
        readonly object gate = new object();
        Thread thread;
        int waiting;
        volatile bool closing;

        public LogFile(string dir) { this.dir = dir; }

        string Name(int n) => Path.Combine(dir, n == 0 ? "log.txt" : "log." + n + ".txt");

        public void Start()
        {
            thread = new Thread(Run) { IsBackground = true, Name = "One Fifteen log", Priority = ThreadPriority.BelowNormal };
            thread.Start();
        }

        /// <summary>From any thread. Never waits, never throws.</summary>
        public void Write(string level, string text)
        {
            if (closing || text == null) return;
            // a disk that does not answer is not to fill the memory
            if (Interlocked.Increment(ref waiting) > Waiting) { Interlocked.Decrement(ref waiting); return; }
            queue.Enqueue(new Line { at = DateTime.UtcNow, level = level, text = text });
            some.Set();
        }

        /// <summary>The game closes: what is waiting is written, a second at most.</summary>
        public void Close()
        {
            if (closing) return;
            Write("INFO", Closed);
            closing = true;
            some.Set();
            thread?.Join(1000);
        }

        static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

        void Run()
        {
            FileStream to = null;
            var full = false;
            try
            {
                lock (gate)
                {
                    Directory.CreateDirectory(dir);
                    var crashed = EndedBadly(Name(0));
                    for (var n = Old; n > 0; n--)
                    {
                        if (!File.Exists(Name(n - 1))) continue;
                        if (File.Exists(Name(n))) File.Delete(Name(n));
                        File.Move(Name(n - 1), Name(n));
                    }
                    to = new FileStream(Name(0), FileMode.Create, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
                    if (crashed) Put(to, new Line { at = DateTime.UtcNow, level = "WARN", text = "Last time the game ended without closing" });
                }
            }
            catch (Exception) { /* no log then: the game's own has the same lines */ }
            while (true)
            {
                var last = closing;
                try
                {
                    var any = false;
                    while (queue.TryDequeue(out var l))
                    {
                        Interlocked.Decrement(ref waiting);
                        if (to == null || to.Length >= EndAt || (to.Length >= FullAt && l.level == "INFO" && l.text != Closed)) continue;
                        any = true;
                        Put(to, l);
                        if (!full && to.Length >= FullAt) { full = true; Put(to, new Line { at = l.at, level = "WARN", text = "This log is full: from here on only what goes wrong" }); }
                    }
                    if (any) to.Flush();
                }
                catch (Exception) { }
                if (last) break;
                some.WaitOne();
            }
            try { to?.Dispose(); } catch (Exception) { }
        }

        static void Put(Stream to, Line l)
        {
            var text = l.text.Length > LongestLine ? l.text.Substring(0, LongestLine) + " ..." : l.text;
            // (the system's own messages come with empty characters behind them)
            text = Regex.Replace(text, @"[\x00-\x08\x0b-\x1f\x7f]", "");
            var b = Utf8.GetBytes(l.at.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", System.Globalization.CultureInfo.InvariantCulture) + " " + l.level.PadRight(5) + " " + text.TrimEnd().Replace("\r", "").Replace("\n", "\n    ") + "\n");
            to.Write(b, 0, b.Length);
        }

        static bool EndedBadly(string file)
        {
            if (!File.Exists(file)) return false;
            using (var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                if (f.Length == 0) return false;
                f.Position = Math.Max(0, f.Length - 64);
                return !new StreamReader(f).ReadToEnd().TrimEnd().EndsWith(" " + Closed, StringComparison.Ordinal);
            }
        }

        /// <summary>The newest of it, and of the game's last start before it, without what is nobody's business. Not on the game's thread.</summary>
        public byte[] Newest(int most, IEnumerable<string> hide)
        {
            var text = new StringBuilder();
            lock (gate)
                foreach (var file in new[] { Name(1), Name(0) })
                {
                    if (!File.Exists(file)) continue;
                    using (var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) text.Append(new StreamReader(f, Utf8).ReadToEnd());
                    if (text.Length > 0 && text[text.Length - 1] != '\n') text.Append('\n');
                }
            var all = Utf8.GetBytes(Clean(text.ToString(), hide));
            if (all.Length <= most) return all;
            var from = Array.IndexOf(all, (byte)'\n', all.Length - most - 1) + 1;
            // (one line longer than everything that may be sent: there is none)
            return from <= 0 ? new byte[0] : all.Skip(from).ToArray();
        }

        /// <param name="hide">What is taken out wherever it stands: the key, and the folder the game is in.</param>
        public static string Clean(string text, IEnumerable<string> hide)
        {
            foreach (var h in hide)
            {
                if (string.IsNullOrEmpty(h) || h.Length < 3) continue;
                text = Regex.Replace(text, string.Join(@"[\\/]+", Regex.Split(h, @"[\\/]+").Select(Regex.Escape)), "...", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            }
            text = Regex.Replace(text, @"Bearer\s+\S+", "Bearer ...", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            text = Regex.Replace(text, @"\bof15_[A-Za-z0-9_-]{8,}", "...");
            // whoever's computer it is
            return Regex.Replace(text, @"(?<=[\\/](?:users|home)[\\/]+)[^\\/\r\n:""'<>|]+", "...", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        }
    }

    /// <summary>Sends the log to a site, once, because the player said so. PROTOCOL.md, "Logs".</summary>
    public sealed class LogPost
    {
        public const int Most = 512 * 1024;
        readonly LogFile file;
        readonly string[] hide;
        public double Seconds = 20;
        static readonly HttpClient http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = Timeout.InfiniteTimeSpan, MaxResponseContentBufferSize = 64 * 1024 };

        /// <param name="folder">Where the game is. What is above it is left out.</param>
        public LogPost(LogFile file, string folder)
        {
            this.file = file;
            hide = new[] { string.IsNullOrEmpty(folder) ? null : Path.GetDirectoryName(folder.TrimEnd('/', '\\')) };
        }

        public struct Said { public string code, error; }

#pragma warning disable 649
        sealed class Answer { public string code, error; }
#pragma warning restore 649

        /// <summary>Never fails: what went wrong is what it says.</summary>
        public Task<Said> Send(Uri server, string key, Mod mod, CancellationToken token) => Task.Run(async () =>
        {
            try
            {
                using (var limit = CancellationTokenSource.CreateLinkedTokenSource(token))
                {
                    limit.CancelAfter(TimeSpan.FromSeconds(Seconds));
                    var body = file.Newest(Most, hide.Concat(new[] { key }));
                    if (body.Length == 0) return new Said { error = "There is no log" };
                    using (var m = new HttpRequestMessage(HttpMethod.Post, Session.FilesAt(server).ToString().TrimEnd('/') + "/logs") { Content = new ByteArrayContent(body) })
                    {
                        m.Content.Headers.ContentType = new MediaTypeHeaderValue("text/plain") { CharSet = "utf-8" };
                        m.Headers.ExpectContinue = false;
                        m.Headers.TryAddWithoutValidation("X-Game", mod.platform + " " + mod.version + " " + mod.gameVersion);
                        if (key != null) m.Headers.TryAddWithoutValidation("Authorization", "Bearer " + key);
                        using (var r = await http.SendAsync(m, HttpCompletionOption.ResponseContentRead, limit.Token).ConfigureAwait(false))
                        {
                            Answer a = null;
                            try { a = Json.Read<Answer>(await r.Content.ReadAsStringAsync().ConfigureAwait(false)); } catch (Exception) { }
                            if (r.StatusCode == HttpStatusCode.OK && a?.code != null && Regex.IsMatch(a.code, @"^[A-Za-z0-9-]{1,12}\z")) return new Said { code = a.code };
                            if (r.StatusCode == HttpStatusCode.NotFound) return new Said { error = "This site takes no logs" };
                            return new Said { error = !string.IsNullOrWhiteSpace(a?.error) ? a.error : "The site did not take it" };
                        }
                    }
                }
            }
            catch (OperationCanceledException) { return new Said { error = "No answer" }; }
            catch (Exception e) { Log.Warn("The log was not sent: " + e.GetBaseException().Message); return new Said { error = "No connection" }; }
        });
    }

    /// <summary>How evenly a song ran: noted down in room made before it, worked out after it.</summary>
    public sealed class Smooth
    {
        readonly float[] took, at;
        int n;
        public Smooth(int most = 144 * 60 * 10) { took = new float[most]; at = new float[most]; }

        /// <param name="ms">How long the frame took.</param>
        /// <param name="time">Where the song was.</param>
        public void Add(float ms, float time)
        {
            if (n == took.Length) return;
            took[n] = ms;
            at[n++] = time;
        }

        public string Tell()
        {
            if (n == 0) return "no frames";
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            var sorted = took.Take(n).OrderBy(t => t).ToArray();
            var middle = sorted[n / 2];
            var worst = Enumerable.Range(0, n).OrderByDescending(i => took[i]).Take(5).Select(i => string.Format(inv, "{0:0} ms at {1:0.0} s", took[i], at[i]));
            return string.Format(inv, "{0} frames, middle {1:0.0} ms, longest {2:0} ms, {3} over twice the middle, {4} over four times: {5}", n, middle, sorted[n - 1],
                sorted.Count(t => t > 2 * middle), sorted.Count(t => t > 4 * middle), string.Join(", ", worst));
        }
    }
}
