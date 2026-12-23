using System;
using System.Collections.Generic;
using System.Diagnostics;

namespace OneFifteen.Core
{
    /// <summary>
    /// The server's clock, kept from pongs. Built on a timer that only goes forward: changing the PC's clock changes nothing.
    /// </summary>
    public sealed class Clock
    {
        static readonly Stopwatch Watch = Stopwatch.StartNew();
        readonly object gate = new object();
        readonly Queue<(double trip, double offset)> samples = new Queue<(double, double)>();
        double offset = double.NaN;

        /// <summary>Milliseconds since the game started.</summary>
        public static double Local => Watch.Elapsed.TotalMilliseconds;

        /// <summary>A first idea of the time, until the first pong.</summary>
        public void Welcome(long serverTime)
        {
            lock (gate) if (double.IsNaN(offset)) offset = serverTime - Local;
        }

        public void Pong(double sentAt, long serverTime)
        {
            var now = Local;
            var trip = now - sentAt;
            if (trip < 0 || trip > 10000) return;
            lock (gate)
            {
                samples.Enqueue((trip, serverTime + trip / 2 - now));
                while (samples.Count > 12) samples.Dequeue();
                // the quickest answer is the one with the least waiting in it, so the most exact
                var best = (trip: double.MaxValue, offset: 0.0);
                foreach (var s in samples) if (s.trip < best.trip) best = s;
                offset = best.offset;
            }
        }

        /// <summary>For the log: how long the way there and back takes, and how far this computer's clock is off.</summary>
        public string Tell()
        {
            lock (gate)
            {
                if (samples.Count == 0) return "not measured yet";
                double least = double.MaxValue, most = 0;
                foreach (var s in samples) { least = Math.Min(least, s.trip); most = Math.Max(most, s.trip); }
                return "there and back " + (int)Math.Round(least) + " to " + (int)Math.Round(most) + " ms, this computer's clock is " + (long)Math.Round(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - Local - offset) + " ms ahead";
            }
        }

        public long Server
        {
            get { lock (gate) return (long)(double.IsNaN(offset) ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : Local + offset); }
        }

        /// <summary>A moment on the server's clock, on ours.</summary>
        public double ToLocal(long serverTime)
        {
            lock (gate) return serverTime - (double.IsNaN(offset) ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - Local : offset);
        }
    }
}
