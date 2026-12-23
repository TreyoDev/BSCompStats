using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Newtonsoft.Json.Linq;

/// <summary>Just enough of the server for the tests, in one file: a WebSocket and the replay addresses, all under the test's control.</summary>
sealed class Server
{
    readonly TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
    readonly object gate = new object();
    NetworkStream ws;
    public int Port => ((IPEndPoint)listener.LocalEndpoint).Port;
    public bool Away, Unknown;
    /// <summary>The address and key of the newest WebSocket.</summary>
    public volatile string Opened;
    /// <summary>What the welcome says about the site. Null: an old server.</summary>
    public JObject Site;
    /// <summary>The Authorization of every connection, "" where there was none.</summary>
    public readonly List<string> Keys = new List<string>();
    public readonly List<JObject> Heard = new List<JObject>();
    public readonly List<byte[]> Batches = new List<byte[]>();
    /// <summary>Whether each message was text, in the order they came.</summary>
    public readonly List<bool> Order = new List<bool>();
    public readonly List<string> Asked = new List<string>();
    /// <summary>What it answers with, first of all.</summary>
    public volatile string Status = "200 OK";
    public Func<string, string, byte[], string> Replay = (method, run, body) => "{\"status\":\"not-kept\",\"reason\":\"test\"}";

    public Server()
    {
        listener.Start();
        new Thread(() => { while (true) { var c = listener.AcceptTcpClient(); new Thread(() => { try { Serve(c); } catch (Exception) { } finally { c.Close(); } }) { IsBackground = true }.Start(); } }) { IsBackground = true }.Start();
    }

    static string Line(Stream s) { var b = new StringBuilder(); int c; while ((c = s.ReadByte()) != '\n') { if (c < 0) throw new IOException(); if (c != '\r') b.Append((char)c); } return b.ToString(); }
    static byte[] Exactly(Stream s, int n) { var b = new byte[n]; for (var at = 0; at < n;) { var r = s.Read(b, at, n - at); if (r <= 0) throw new IOException(); at += r; } return b; }

    void Serve(TcpClient c)
    {
        var s = c.GetStream();
        while (true)
        {
            var first = Line(s).Split(' ');
            var h = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (string l; (l = Line(s)) != "";) h[l.Substring(0, l.IndexOf(':'))] = l.Substring(l.IndexOf(':') + 1).Trim();
            if (Away) return;
            if (h.ContainsKey("Sec-WebSocket-Key")) { var k = h.TryGetValue("Authorization", out var auth) ? auth : ""; Opened = first[1] + " " + k; lock (Asked) Keys.Add(k); Interlocked.Increment(ref lines); try { Socket(s, h["Sec-WebSocket-Key"]); } finally { Interlocked.Decrement(ref lines); } return; }
            var body = Exactly(s, h.TryGetValue("Content-Length", out var n) ? int.Parse(n) : 0);
            lock (Asked) Asked.Add(first[0] + " " + first[1] + " " + string.Join(";", h.Where(x => x.Key.StartsWith("X-") || x.Key == "Authorization" || x.Key == "Transfer-Encoding").Select(x => x.Key + "=" + x.Value)));
            var text = Encoding.UTF8.GetBytes(Replay(first[0], first[1].Split('/').Last(), body));
            var head = Encoding.ASCII.GetBytes("HTTP/1.1 " + Status + "\r\nContent-Type: application/json\r\nContent-Length: " + text.Length + "\r\n\r\n");
            s.Write(head, 0, head.Length);
            s.Write(text, 0, text.Length);
        }
    }

    void Socket(NetworkStream s, string key)
    {
        string accept;
        using (var sha = SHA1.Create()) accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
        var head = Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
        s.Write(head, 0, head.Length);
        lock (gate) ws = s;
        var whole = new MemoryStream();
        var binary = false;
        while (true)
        {
            var two = Exactly(s, 2);
            var op = two[0] & 15;
            long n = two[1] & 127;
            if (n == 126) { var x = Exactly(s, 2); n = x[0] << 8 | x[1]; }
            var mask = Exactly(s, 4);
            var data = Exactly(s, (int)n);
            for (var i = 0; i < data.Length; i++) data[i] ^= mask[i & 3];
            if (op == 8) return;
            if (op > 8) continue;
            if (op != 0) { whole.SetLength(0); binary = op == 2; }
            whole.Write(data, 0, data.Length);
            if ((two[0] & 128) == 0) continue;
            if (binary) { lock (Batches) { Batches.Add(whole.ToArray()); Order.Add(false); } continue; }
            var m = JObject.Parse(Encoding.UTF8.GetString(whole.ToArray()));
            if ((string)m["type"] == "ping") Say(new { type = "pong", t = m["t"], time = Now });
            lock (Batches) { Heard.Add(m); Order.Add(true); }
            if ((string)m["type"] == "hello") Say(Site == null ? (object)new { type = "welcome", protocol = 2, linked = !Unknown, time = Now } : new { type = "welcome", protocol = 3, linked = !Unknown, time = Now, site = Site });
        }
    }

    int lines;
    /// <summary>WebSockets that are open now.</summary>
    public int Lines => Volatile.Read(ref lines);

    public static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    /// <summary>Bytes go out as they are, anything else as JSON.</summary>
    public void Say(object message)
    {
        var b = message as byte[] ?? Encoding.UTF8.GetBytes(message as string ?? Newtonsoft.Json.JsonConvert.SerializeObject(message));
        var f = new List<byte> { (byte)(message is byte[] ? 0x82 : 0x81) };
        if (b.Length < 126) f.Add((byte)b.Length); else if (b.Length > 65535) { f.Add(127); for (var i = 7; i >= 0; i--) f.Add((byte)((long)b.Length >> 8 * i)); } else { f.Add(126); f.Add((byte)(b.Length >> 8)); f.Add((byte)b.Length); }
        f.AddRange(b);
        lock (gate) try { ws.Write(f.ToArray(), 0, f.Count); } catch (Exception) { }
    }

    /// <summary>The way it ends when there is something to say with it.</summary>
    public void Close(int code) { lock (gate) try { ws.Write(new byte[] { 0x88, 2, (byte)(code >> 8), (byte)code }, 0, 4); } catch (Exception) { } }
    public void Cut() { lock (gate) try { ws?.Close(); } catch (Exception) { } }
    public bool Said(string type, string state = null) { lock (Batches) return Heard.Any(m => (string)m["type"] == type && (state == null || (string)m["state"] == state)); }
    public JObject Last(string type) { lock (Batches) return Heard.LastOrDefault(m => (string)m["type"] == type); }
    public int Count(string type) { lock (Batches) return Heard.Count(m => (string)m["type"] == type); }
    public void Forget() { lock (Batches) { Heard.Clear(); } }
    public int BatchCount { get { lock (Batches) return Batches.Count; } }
}
