using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace OneFifteen.Core
{
    /// <summary>One player of the run that is watched.</summary>
    public sealed class Watched
    {
        public readonly RunPlayer Who;
        public readonly Timeline Line;
        /// <summary>What their game says four times a second, 10 seconds ahead of the picture. Null: nothing yet.</summary>
        public volatile FeedNumbers Live;
        /// <summary>All of those so far, when only they are asked for.</summary>
        public readonly Beside.Past Told;
        public bool Playing => Who.state == "playing" && !Line.Ended;
        public Watched(RunPlayer who, Watched before) { Who = who; Line = before?.Line ?? new Timeline(); Live = before?.Live; Told = before?.Told ?? new Beside.Past(); }
    }

    /// <summary>
    /// Watching a match: its own connection to /mod/watch, which reads everything on other threads. The game's thread calls Frame and looks at the
    /// timelines. Made for one match and one time; after Stop nothing of it is left.
    /// </summary>
    public sealed class Watch
    {
        /// <summary>A run, and who is in it. Never changed: another one takes its place.</summary>
        public sealed class Show { public Run Run; public Watched[] Players = new Watched[0]; public PictureClock Clock; }

        readonly Uri uri;
        readonly Func<string> key;
        readonly string matchId;
        readonly object gate = new object();
        readonly CancellationTokenSource end = new CancellationTokenSource();
        readonly Clock clock = new Clock();
        readonly Random random = new Random();
        volatile Show show = new Show();
        volatile bool stopped, open;
        bool saidUnreadable;

        public int[] Waits = { 1000, 2000, 4000, 5000 };
        public double Behind = 10;
        /// <summary>For Beside: the site lets it in while the player is in their song, and says only who else is in that.</summary>
        public bool Beside;
        /// <summary>Only what everybody's game says of their score, at once, and nothing to draw them with.</summary>
        public bool ScoresOnly;
        /// <summary>No more than this is kept of all players' pictures, in bytes.</summary>
        public long Room = 40 * 1024 * 1024;
        const int SilentMs = 10000, PingMs = 2000, TextMost = 1024 * 1024;

        public Watch(Uri uri, Func<string> key, string matchId) { this.uri = uri; this.key = key; this.matchId = matchId; }

        /// <summary>".../mod/ws" is where games talk, ".../mod/watch" beside it is for watching.</summary>
        public static Uri AddressOf(Uri server) => new Uri(server, "watch");

        public Show Now => show;
        public bool Open => open;
        /// <summary>The site took back the key: nothing more will come.</summary>
        public volatile bool Refused;
        /// <summary>What is said of the whole: nothing while it goes on. The same words in the same order as on Quest.</summary>
        public string Status(double t)
        {
            var s = show;
            var any = s.Players.Any(p => p.Line.Reach(out _, out _, out _, out _));
            if (Refused || (any ? s.Clock.Over : s.Run?.phase == "done")) return "Over";
            if (!open && s.Run != null) return "Reconnecting";
            return any ? (double.IsNaN(t) || s.Clock.Rate == 0 || t < 0 ? "Waiting" : "") : s.Players.Any(p => p.Live != null) ? "" : "Waiting";
        }
        public long Held => show.Players.Sum(p => p.Line.Bytes);

        public void Start()
        {
            // the key goes over an encrypted line only, but for this computer itself
            if (uri.Scheme != "wss" && !uri.IsLoopback) { Log.Warn("Not watching: the site's address is not encrypted"); return; }
            Task.Run(Run);
        }

        /// <summary>At once, and as often as anybody likes. Taking down the connection is left to another thread, so the game's does not wait for it.</summary>
        public void Stop()
        {
            lock (gate)
            {
                if (stopped) return;
                stopped = true;
                open = false;
                show = new Show();
            }
            Task.Run(() => end.Cancel());
        }

        /// <summary>Every frame, on the game's thread: moves the picture's clock on. The song time to show, NaN when there is none.</summary>
        public double Frame()
        {
            var s = show;
            if (s.Clock == null) return double.NaN;
            s.Clock.Frame(Clock.Local, clock.Server, s.Players);
            return s.Clock.Time;
        }

        // ------------------------------------------------------------ the connection

        async Task Run()
        {
            var failures = 0;
            while (!stopped)
            {
                var began = Clock.Local;
                var was = false;
                using (var socket = new ClientWebSocket())
                using (var line = CancellationTokenSource.CreateLinkedTokenSource(end.Token))
                {
                    try
                    {
                        if (await Talk(socket, line.Token).ConfigureAwait(false)) { Log.Info("Watching ended: the site took back the key"); open = false; Refused = true; return; }
                    }
                    catch (Exception e) { if (!stopped && failures == 0) Log.Info("Watching: not connected: " + e.GetBaseException().Message); }
                    was = open;
                    open = false;
                    try { line.Cancel(); socket.Abort(); } catch (Exception) { }
                }
                failures = was && Clock.Local - began > 5000 ? 0 : failures + 1;
                var wait = Waits[Math.Min(Math.Max(failures - 1, 0), Waits.Length - 1)];
                try { await Task.Delay((int)(wait * (0.75 + random.NextDouble() / 2)), end.Token).ConfigureAwait(false); } catch (OperationCanceledException) { }
            }
        }

        /// <summary>True when trying again is no use.</summary>
        async Task<bool> Talk(ClientWebSocket socket, CancellationToken token)
        {
            var k = key();
            if (k != null) socket.Options.SetRequestHeader("Authorization", "Bearer " + k);
            if (Beside) socket.Options.SetRequestHeader("X-Beside", "1");
            await InTime(socket.ConnectAsync(uri, token)).ConfigureAwait(false);
            if (stopped) return false;
            await Say(socket, WatchAgain(), token).ConfigureAwait(false);
            open = true;
            var heardAt = new double[] { Clock.Local };
            var receive = Receive(socket, heardAt, token);
            var ended = await Task.WhenAny(receive, Ping(socket, heardAt, token)).ConfigureAwait(false);
            await ended.ConfigureAwait(false);
            return receive.IsCompleted && !receive.IsFaulted && receive.Result == 4003;
        }

        /// <summary>What is here already is not sent again.</summary>
        WatchMessage WatchAgain()
        {
            var s = show;
            return new WatchMessage { matchId = matchId, picture = ScoresOnly ? false : (bool?)null, have = s.Players.Select(p => new Have { runId = s.Run.id, playerId = p.Who.id, next = p.Line.Next }).ToList() };
        }

        static async Task InTime(Task work)
        {
            if (await Task.WhenAny(work, Task.Delay(SilentMs)).ConfigureAwait(false) != work)
            {
                _ = work.ContinueWith(t => t.Exception, TaskContinuationOptions.OnlyOnFaulted);
                throw new TimeoutException("no answer");
            }
            await work.ConfigureAwait(false);
        }

        static Task Say(ClientWebSocket socket, object message, CancellationToken token) =>
            InTime(socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(Json.Write(message))), WebSocketMessageType.Text, true, token));

        // (alone in saying anything once the connection is there: two at once are not allowed)
        static async Task Ping(ClientWebSocket socket, double[] heardAt, CancellationToken token)
        {
            for (var i = 0; ; i++)
            {
                await Say(socket, new { type = "ping", t = Clock.Local }, token).ConfigureAwait(false);
                await Task.Delay(i < 5 ? 200 : PingMs, token).ConfigureAwait(false);
                if (Clock.Local - Volatile.Read(ref heardAt[0]) > SilentMs) throw new TimeoutException("nothing heard for 10 seconds");
            }
        }

        /// <summary>Until the server closes: the code it gave.</summary>
        async Task<int> Receive(ClientWebSocket socket, double[] heardAt, CancellationToken token)
        {
            var whole = new byte[32 * 1024];
            var at = 0;
            var many = 0;
            while (true)
            {
                if (at == whole.Length)
                {
                    if (at >= TextMost) throw new InvalidDataException("a message larger than any should be");
                    Array.Resize(ref whole, at * 2);
                }
                var r = await socket.ReceiveAsync(new ArraySegment<byte>(whole, at, whole.Length - at), token).ConfigureAwait(false);
                if (stopped) return 0;
                if (r.MessageType == WebSocketMessageType.Close) return (int)(r.CloseStatus ?? 0);
                Volatile.Write(ref heardAt[0], Clock.Local);
                at += r.Count;
                if (!r.EndOfMessage) continue;
                try
                {
                    if (r.MessageType == WebSocketMessageType.Text) Hear(Encoding.UTF8.GetString(whole, 0, at));
                    else Take(whole, at);
                }
                catch (Exception e) { Log.Warn("Watching: a message could not be read: " + e.Message); }
                at = 0;
                // the song so far may come all at once: with a breath now and then the game has its processor, and its memory is not filled in one go
                if (++many % 64 == 0) await Task.Delay(2, token).ConfigureAwait(false);
            }
        }

        void Hear(string text)
        {
            var m = Json.Read<FeedMessage>(text);
            if (m.type == "pong") clock.Pong(m.t, m.time);
            else if (m.type == "watching") Watching(m);
            else if (m.type == "error") Log.Warn("Watching: " + m.message);
            else if (m.type == "numbers" && show.Run?.id == m.runId && m.runId != null)
                foreach (var n in m.players) foreach (var p in show.Players) if (p.Who.id == n.playerId)
                {
                    p.Live = n;
                    if (ScoresOnly && !(n.songTime <= p.Told.Newest)) p.Told.Add(n.songTime, n.score, n.maxSoFar, n.misses, n.failed);
                }
        }

        void Watching(FeedMessage m)
        {
            if (m.matchId != matchId) return;
            lock (gate)
            {
                if (stopped) return;
                if (m.run == null) { show = new Show(); return; }
                var old = show.Run?.id == m.run.id ? show : null;
                show = new Show
                {
                    Run = m.run, Clock = old?.Clock ?? new PictureClock { Behind = Behind },
                    Players = m.run.players.Select(p => new Watched(p, old?.Players.FirstOrDefault(o => o.Who.id == p.id))).ToArray(),
                };
            }
        }

        /// <summary>A batch as it comes: 2, the length of the player's id, the id, and what their game sent.</summary>
        internal void Take(byte[] b, int length)
        {
            var n = length < 2 ? 0 : b[1];
            var piece = n == 0 || b[0] != 2 || 2 + n > length ? null : Piece.Read(b, 2 + n, length - 2 - n);
            if (piece == null) { Unreadable("a batch without a header"); return; }
            var s = show;
            if (s.Run?.id != piece.RunId) return;
            foreach (var w in s.Players)
            {
                if (!Same(w.Who.id, b, 2, n)) continue;
                w.Line.Add(piece, Clock.Local);
                if (!piece.Whole) Unreadable("batch " + piece.Seq + " of " + w.Who.name);
                MakeRoom(s);
                return;
            }
        }

        static bool Same(string id, byte[] b, int at, int n)
        {
            if (id == null || id.Length != n) return false;
            for (var i = 0; i < n; i++) if (id[i] != b[at + i]) return false;
            return true;
        }

        void Unreadable(string what)
        {
            if (saidUnreadable) return;
            saidUnreadable = true;
            Log.Warn("Watching: " + what + " could not be read; more of these will not be told");
        }

        /// <summary>The oldest goes first: 40 MB are over half an hour of four fast players, so it was shown long ago.</summary>
        void MakeRoom(Show s)
        {
            while (s.Players.Sum(p => p.Line.Bytes) > Room)
            {
                var oldest = s.Players[0];
                foreach (var p in s.Players) if (p.Line.Oldest < oldest.Line.Oldest) oldest = p;
                if (double.IsPositiveInfinity(oldest.Line.Oldest)) return;
                oldest.Line.Drop();
            }
        }

        /// <summary>The name of the song's sound file, from a map's Info.dat of any version. Null when it does not say, or when it is a path.</summary>
        public static string SoundFile(string info)
        {
            var j = JObject.Parse(info);
            var name = (string)j["_songFilename"] ?? (string)(j["audio"] as JObject)?["songFilename"];
            return string.IsNullOrEmpty(name) || name != Path.GetFileName(name) || name.IndexOf('\\') >= 0 ? null : name;
        }
    }
}
