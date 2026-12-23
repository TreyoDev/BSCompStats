using System;
using System.Collections.Concurrent;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace OneFifteen.Core
{
    /// <summary>
    /// The line to the server. Runs by itself on other threads, comes back by itself, and hands over what it heard when asked.
    /// </summary>
    public sealed class Connection
    {
        public struct Heard { public ServerMessage message; public State state; public PageMessage page; public bool opened, closed; }

        readonly Uri uri;
        readonly Func<string> key;
        readonly Func<object> hello;
        readonly Clock clock;
        readonly ConcurrentQueue<Heard> heard = new ConcurrentQueue<Heard>();
        readonly object gate = new object();
        readonly Random random = new Random();
        CancellationTokenSource stop;
        Line line;

        volatile Picture picture;
        /// <summary>The live picture to send when the server asks for it. Text always goes first.</summary>
        public Picture Picture
        {
            get => picture;
            set { picture = value; if (value != null) value.Wake = () => line?.Wake(); }
        }

        /// <summary>Something is open to look at. Else a page is not even read: nobody waits for it, and there may be a song on.</summary>
        public volatile bool Looking;

        /// <summary>Waits between tries, in milliseconds.</summary>
        public int[] Waits = { 1000, 2000, 4000, 5000 };
        const int SilentMs = 10000, PingMs = 2000, MostMessage = 8 * 1024 * 1024;

        public Connection(Uri uri, Func<string> key, Func<object> hello, Clock clock)
        {
            this.uri = uri;
            this.key = key;
            this.hello = hello;
            this.clock = clock;
        }

        public bool Open { get { var l = line; return l != null && l.ready; } }

        public void Start()
        {
            lock (gate)
            {
                if (stop != null) return;
                stop = new CancellationTokenSource();
                var token = stop.Token;
                Task.Run(() => Run(token));
            }
        }

        public void Stop()
        {
            lock (gate)
            {
                stop?.Cancel();
                stop = null;
                line?.Break();
            }
        }

        /// <summary>Lets go of this connection and makes another: with a new key, say.</summary>
        public void Again() => line?.Break();

        public bool TryHear(out Heard h) => heard.TryDequeue(out h);

        /// <summary>False when there is no connection. Nothing is kept for later: whatever matters is said again after a reconnect.</summary>
        public bool Say(object message)
        {
            var l = line;
            if (l == null || !l.ready) return false;
            l.Queue(message);
            return true;
        }

        async Task Run(CancellationToken token)
        {
            var failures = 0;
            while (!token.IsCancellationRequested)
            {
                var began = Clock.Local;
                string why = null;
                var l = new Line();
                line = l;
                try { await Talk(l, token).ConfigureAwait(false); }
                catch (Exception e) { why = Reason(e); }
                var was = l.ready;
                l.Break();
                if (was) Log.Info("Connection lost after " + (int)((Clock.Local - l.readyAt) / 1000) + " s: " + (token.IsCancellationRequested ? "let go of here" : why ?? "closed by the server"));
                else if (!token.IsCancellationRequested && failures % 10 == 0) Log.Info("Not connected to " + uri.Host + (failures > 0 ? " (try " + (failures + 1) + ")" : "") + ": " + (why ?? "closed"));
                // (stopped and started again meanwhile: the line is the new one's by now)
                Interlocked.CompareExchange(ref line, null, l);
                if (was) heard.Enqueue(new Heard { closed = true });
                // a connection that held for a while starts the waiting over
                failures = was && Clock.Local - began > 5000 ? 0 : failures + 1;
                var wait = Waits[Math.Min(Math.Max(failures - 1, 0), Waits.Length - 1)];
                lock (random) wait = (int)(wait * (0.75 + random.NextDouble() / 2));
                try { await Task.Delay(wait, token).ConfigureAwait(false); } catch (OperationCanceledException) { }
            }
        }

        static string Reason(Exception e)
        {
            while (e.InnerException != null) e = e.InnerException;
            return e.Message;
        }

        async Task Talk(Line l, CancellationToken token)
        {
            var k = key();
            if (k != null) l.socket.Options.SetRequestHeader("Authorization", "Bearer " + k);
            var from = Clock.Local;
            var connecting = l.socket.ConnectAsync(uri, l.token);
            await OrGiveUp(connecting, SilentMs).ConfigureAwait(false);
            if (token.IsCancellationRequested) return;

            l.heardAt = Clock.Local;
            picture?.NewLine();
            l.Queue(hello());
            l.readyAt = Clock.Local;
            l.ready = true;
            Log.Info("Connected to " + uri.Host + (k != null ? " with a key" : " without a key") + ", in " + (int)(l.readyAt - from) + " ms");
            heard.Enqueue(new Heard { opened = true });
            var ends = await Task.WhenAny(Receive(l), Send(l), Watch(l)).ConfigureAwait(false);
            await ends.ConfigureAwait(false);
        }

        static async Task OrGiveUp(Task work, int ms)
        {
            if (await Task.WhenAny(work, Task.Delay(ms)).ConfigureAwait(false) != work)
            {
                _ = work.ContinueWith(t => t.Exception, TaskContinuationOptions.OnlyOnFaulted);
                throw new TimeoutException("no answer");
            }
            await work.ConfigureAwait(false);
        }

        async Task Receive(Line l)
        {
            var buffer = new byte[16 * 1024];
            var whole = new MemoryStream();
            while (true)
            {
                var r = await l.socket.ReceiveAsync(new ArraySegment<byte>(buffer), l.token).ConfigureAwait(false);
                if (r.MessageType == WebSocketMessageType.Close) return;
                l.heardAt = Clock.Local;
                // no message of a proper server comes near this
                if (whole.Length + r.Count > MostMessage) throw new InvalidDataException("a message larger than any should be");
                whole.Write(buffer, 0, r.Count);
                if (!r.EndOfMessage) continue;
                var text = Encoding.UTF8.GetString(whole.GetBuffer(), 0, (int)whole.Length);
                whole.SetLength(0);
                try { Read(text); }
                catch (Exception e) { Log.Warn("A message from the server could not be read: " + e.Message); }
            }
        }

        void Read(string text)
        {
            if (!Looking && text.StartsWith("{\"type\":\"page\"", StringComparison.Ordinal)) return;
            var m = Json.Read<ServerMessage>(text);
            if (m.type == "pong") { clock.Pong(m.t, m.time); return; }
            if (m.type == "welcome") clock.Welcome(m.time);
            // between the picture and the line alone: the game's thread never hears of it
            if (m.type == "live.send" || m.type == "live.have")
            {
                var p = picture;
                if (p == null || p.RunId != m.runId) return;
                if (m.type == "live.send") p.Send(m.next); else if (m.next is int n) p.Have(n);
                return;
            }
            if (m.type == "page" && !Looking) return;
            // read here, so the game's thread gets it ready made
            heard.Enqueue(new Heard { message = m, state = m.type == "state" ? Json.Read<State>(text) : null, page = m.type == "page" ? Json.Read<PageMessage>(text) : null });
        }

        async Task Send(Line l)
        {
            while (true)
            {
                if (l.TryNext(out var message))
                {
                    var bytes = new ArraySegment<byte>(Encoding.UTF8.GetBytes(Json.Write(message)));
                    await OrGiveUp(l.socket.SendAsync(bytes, WebSocketMessageType.Text, true, l.token), SilentMs).ConfigureAwait(false);
                }
                else if (picture is Picture p && p.TryNext(out var batch))
                    await OrGiveUp(l.socket.SendAsync(batch, WebSocketMessageType.Binary, true, l.token), SilentMs).ConfigureAwait(false);
                else await l.Something().ConfigureAwait(false);
            }
        }

        async Task Watch(Line l)
        {
            // a few quick ones first, for a good idea of the server's clock
            for (var i = 0; ; i++)
            {
                l.Queue(new Ping());
                await Task.Delay(i < 5 ? 200 : PingMs, l.token).ConfigureAwait(false);
                if (Clock.Local - l.heardAt > SilentMs) throw new TimeoutException("nothing heard for 10 seconds");
            }
        }

        sealed class Ping { public string type = "ping"; public double t; }

        sealed class Line
        {
            public readonly ClientWebSocket socket = new ClientWebSocket();
            public volatile bool ready;
            public double readyAt;
            public double heardAt;
            readonly CancellationTokenSource end = new CancellationTokenSource();
            readonly ConcurrentQueue<object> queue = new ConcurrentQueue<object>();
            readonly SemaphoreSlim waiting = new SemaphoreSlim(0);
            public CancellationToken token => end.Token;

            public void Queue(object m) { queue.Enqueue(m); waiting.Release(); }
            public void Wake() => waiting.Release();
            /// <summary>Until there may be something to send.</summary>
            public Task Something() => waiting.WaitAsync(end.Token);

            public bool TryNext(out object m)
            {
                if (!queue.TryDequeue(out m)) return false;
                // timed as it leaves, not as it was queued
                if (m is Ping p) p.t = Clock.Local;
                return true;
            }

            public void Break()
            {
                ready = false;
                try { end.Cancel(); } catch (Exception) { }
                try { socket.Abort(); } catch (Exception) { }
            }
        }
    }
}
