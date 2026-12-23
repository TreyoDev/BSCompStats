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
        const int Waiting = 5000, LongestLine = 4000, Old = 10;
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
                    Put(to, new Line { at = DateTime.UtcNow, level = "INFO", text = "Start " + Id });
                    if (crashed) Put(to, new Line { at = DateTime.UtcNow, level = "WARN", text = "Last time the game ended without closing" });
                    to.Flush();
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

        /// <summary>One start of the game: its id, and all of its log as it is now.</summary>
        public struct Begun { public string id; public byte[] text; }

        /// <summary>This start of the game.</summary>
        public string Id { get; } = Guid.NewGuid().ToString();

        /// <summary>The starts there still is a log of, oldest first. Not on the game's thread.</summary>
        /// <param name="wanted">Whether one with this id and length is to be read.</param>
        public List<Begun> Starts(Func<string, long, bool> wanted)
        {
            var all = new List<Begun>();
            lock (gate)
                for (var n = Old; n >= 0; n--)
                {
                    if (!File.Exists(Name(n))) continue;
                    using (var f = new FileStream(Name(n), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    {
                        var head = new byte[200];
                        var id = Regex.Match(Encoding.ASCII.GetString(head, 0, f.Read(head, 0, head.Length)), @"\A\S+ INFO  Start ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\n");
                        if (!id.Success) continue;
                        var b = new Begun { id = id.Groups[1].Value };
                        // (the one that is being written may grow meanwhile: as long as it was when it was looked at)
                        var length = f.Length;
                        if (wanted(b.id, length))
                        {
                            b.text = new byte[length];
                            f.Position = 0;
                            for (int at = 0, r; at < length && (r = f.Read(b.text, at, (int)length - at)) > 0;) at += r;
                        }
                        all.Add(b);
                    }
                }
            return all;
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

    /// <summary>
    /// Sends the logs to one site, by itself, once the player has said yes; until then nothing. Only while the game is quiet, and off its thread.
    /// The answer stands in the site's own folder. PROTOCOL.md, "Logs"; design/V3.md.
    /// </summary>
    public sealed class LogSender
    {
        const int Most = 2 * 1024 * 1024;
        readonly LogFile logs;
        readonly string file, address, home;
        readonly Func<string> key, who;
        /// <summary>Whose the logs are that are not in the list: older ones do not change any more.</summary>
        readonly Dictionary<string, string> whose = new Dictionary<string, string>();
        readonly Mod mod;
        readonly object gate = new object();
        readonly SemaphoreSlim signal = new SemaphoreSlim(0);
        readonly Dictionary<string, long> there = new Dictionary<string, long>();
        readonly HashSet<string> never = new HashSet<string>();
        CancellationTokenSource going = new CancellationTokenSource();
        bool quiet, started, stopped, none;
        volatile string choice;
        static readonly HttpClient http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = Timeout.InfiniteTimeSpan, MaxResponseContentBufferSize = 64 * 1024 };

        /// <summary>Seconds: between two looks, the least between two, for an answer, and between tries that failed.</summary>
        public double Every = 120, Least = 10, Answer = 30;
        public double[] Waits = { 15, 60, 300 };

        /// <param name="dir">The site's folder.</param>
        /// <param name="server">.../mod/ws</param>
        /// <param name="who">The player this game is linked to now, or null.</param>
        /// <param name="game">The folder the game is in. What is above it is left out of what is sent.</param>
        public LogSender(LogFile logs, string dir, Uri server, Func<string> key, Func<string> who, Mod mod, string game)
        {
            this.logs = logs;
            this.key = key;
            this.who = who;
            this.mod = mod;
            file = Path.Combine(dir, "send-logs.txt");
            address = Session.FilesAt(server).ToString().TrimEnd('/') + "/logs/";
            home = string.IsNullOrEmpty(game) ? null : Path.GetDirectoryName(game.TrimEnd('/', '\\'));
            try
            {
                if (!File.Exists(file)) return;
                var lines = File.ReadAllLines(file);
                choice = lines.Length > 0 && lines[0].Trim() == "on" ? "on" : "off";
                foreach (var l in lines.Skip(1).Select(l => l.Trim().Split(' '))) if (l.Length == 2 && l[0].Length == 36 && long.TryParse(l[1], out var n)) there[l[0]] = n;
                // before anything can happen to the game: a start that ends in a crash is one that is wanted
                if (choice == "on") Task.Run(Cover);
            }
            catch (Exception e) { choice = "off"; Log.Warn("Whether logs may be sent could not be read: " + e.Message); }
        }

        /// <summary>"on", "off", or null: never asked.</summary>
        public string Choice => choice;

        /// <summary>The player's answer.</summary>
        public void Set(bool on)
        {
            if (choice == (on ? "on" : "off")) return;
            choice = on ? "on" : "off";
            Log.Info("Logs are sent from now on: " + (on ? "yes" : "no"));
            Task.Run(() => { if (on) Cover(); else Write(); });
            if (on) signal.Release(); else Break();
        }

        /// <summary>The game is not linked any more: whoever is next is asked again.</summary>
        public void Forget()
        {
            if (choice == null) return;
            choice = null;
            Task.Run(Write);
            Break();
        }

        public void Start()
        {
            if (started) return;
            started = true;
            Task.Run(Run);
        }

        /// <summary>For good.</summary>
        public void Stop() { stopped = true; Quiet(false); signal.Release(); }

        /// <summary>Said by the game's thread whenever it changes: whether anything may be sent.</summary>
        public void Quiet(bool now)
        {
            if (quiet == now) return;
            quiet = now;
            if (now) signal.Release(); else Break();
        }

        /// <summary>Something happened that is worth sending.</summary>
        public void Sooner() => signal.Release();

        void Break()
        {
            CancellationTokenSource old;
            lock (gate) { old = going; going = new CancellationTokenSource(); }
            Task.Run(() => old.Cancel());
        }

        /// <summary>This start is one of those that are sent. On the disk before anything else can happen to the game.</summary>
        void Cover()
        {
            lock (there) if (!there.ContainsKey(logs.Id)) there[logs.Id] = 0;
            Write();
        }

        void Write()
        {
            lock (there)
                try
                {
                    var now = choice;
                    if (now != "on") there.Clear();
                    if (now == null) { if (File.Exists(file)) File.Delete(file); return; }
                    Store.Replace(file, now + "\n" + string.Concat(there.Select(t => t.Key + " " + t.Value + "\n")));
                }
                catch (Exception e) { Log.Warn("Whether logs may be sent could not be written: " + e.Message); }
        }

        async Task Run()
        {
            var failed = 0;
            var last = double.NegativeInfinity;
            while (!stopped)
            {
                CancellationToken token;
                lock (gate) token = going.Token;
                if (quiet && choice == "on" && !none)
                {
                    last = Clock.Local;
                    var wrong = await All(token).ConfigureAwait(false);
                    if (wrong == null) { if (failed > 0) Log.Info("Logs are sent again"); failed = 0; }
                    else if (!token.IsCancellationRequested) { if (failed++ == 0) Log.Info("The log was not sent: " + wrong); }
                }
                await signal.WaitAsync(TimeSpan.FromSeconds(failed > 0 ? Waits[Math.Min(failed, Waits.Length) - 1] : Every)).ConfigureAwait(false);
                while (signal.Wait(0)) { }
                // what comes close together goes as one
                var soon = last + Least * 1000 - Clock.Local;
                if (soon > 0 && !stopped) await Task.Delay((int)soon).ConfigureAwait(false);
            }
        }

        /// <summary>Everything the server has not got to its end. Null when that went well.</summary>
        async Task<string> All(CancellationToken token)
        {
            try
            {
                Older();
                Dictionary<string, long> known;
                lock (there) known = new Dictionary<string, long>(there);
                var starts = logs.Starts((id, length) => known.TryGetValue(id, out var n) && n != length && !never.Contains(id));
                lock (there) foreach (var id in there.Keys.Where(k => k != logs.Id && starts.All(s => s.id != k)).ToList()) there.Remove(id);
                foreach (var s in starts.Where(s => s.text != null))
                {
                    if (token.IsCancellationRequested) return null;
                    var wrong = await Put(s, token).ConfigureAwait(false);
                    if (wrong != null) return wrong;
                    if (none || never.Contains(s.id)) continue;
                    lock (there) if (there.ContainsKey(s.id)) there[s.id] = s.text.Length;
                    Write();
                }
                return null;
            }
            catch (OperationCanceledException) { return "no answer"; }
            catch (Exception e) { return e.GetBaseException().Message; }
        }

        /// <summary>A yes is for what happened before it too, as far as it is this player's own or nobody's.</summary>
        void Older()
        {
            var starts = logs.Starts((id, length) => { lock (there) return id != logs.Id && !there.ContainsKey(id) && !whose.ContainsKey(id); });
            foreach (var s in starts.Where(s => s.text != null))
            {
                var said = Regex.Matches(Encoding.UTF8.GetString(s.text), @"^\S+ INFO  This is .* \(([^()\s]+)\), match", RegexOptions.Multiline);
                whose[s.id] = said.Count == 0 ? "" : said[said.Count - 1].Groups[1].Value;
            }
            var now = who();
            var more = false;
            lock (there)
                // (off again meanwhile: nothing is added)
                if (choice == "on")
                    foreach (var s in starts)
                        if (!there.ContainsKey(s.id) && (s.id == logs.Id || (whose.TryGetValue(s.id, out var w) && (w == "" || w == now)))) { there[s.id] = 0; more = true; }
            if (more) Write();
        }

        async Task<string> Put(LogFile.Begun s, CancellationToken token)
        {
            var k = key();
            var body = Encoding.UTF8.GetBytes(LogFile.Clean(Encoding.UTF8.GetString(s.text), new[] { k, home }));
            if (body.Length > Most) { never.Add(s.id); return null; }
            using (var limit = CancellationTokenSource.CreateLinkedTokenSource(token))
            using (var m = new HttpRequestMessage(HttpMethod.Put, address + s.id) { Content = new ByteArrayContent(body) })
            {
                limit.CancelAfter(TimeSpan.FromSeconds(Answer + body.Length / 20000.0));
                m.Content.Headers.ContentType = new MediaTypeHeaderValue("text/plain") { CharSet = "utf-8" };
                m.Headers.ExpectContinue = false;
                m.Headers.TryAddWithoutValidation("X-Game", mod.platform + " " + mod.version + " " + mod.gameVersion);
                if (k != null) m.Headers.TryAddWithoutValidation("Authorization", "Bearer " + k);
                using (var r = await http.SendAsync(m, HttpCompletionOption.ResponseContentRead, limit.Token).ConfigureAwait(false))
                {
                    if (r.StatusCode == HttpStatusCode.OK) return null;
                    if (r.StatusCode == HttpStatusCode.NotFound) { none = true; return null; }
                    if ((int)r.StatusCode == 413) { never.Add(s.id); return null; }
                    return "the site said " + (int)r.StatusCode;
                }
            }
        }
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
