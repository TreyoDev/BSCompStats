using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace OneFifteen.Core
{
    /// <summary>
    /// The sites this game can play on, and the session with the one in use. Each has a folder of its own for its key and its results, so
    /// none ever gets another's. Ours keeps its files where they always were. Used on the game's thread.
    /// </summary>
    public sealed class Sites
    {
        public const string Ours = "bs.treyo.dev";
        public const string NotSent = "Results are not sent yet.";

        readonly string dir;
        readonly Uri instead;
        readonly Func<string, Uri, Session> make;
        readonly List<string> others = new List<string>();
        readonly object gate = new object();
        Task writing = Task.CompletedTask;
        Task<Session> coming;
        Task<string> removing;
        bool ended;

        /// <summary>The host in use.</summary>
        public string Host { get; private set; } = Ours;
        public Session Session { get; private set; }
        /// <summary>Ours first, then as they were added.</summary>
        public List<string> All => new[] { Ours }.Concat(others).ToList();
        /// <summary>Another site can be gone to: nothing of ours is loaded, held or playing.</summary>
        public bool CanMove => coming == null && !Session.Busy;
        /// <summary>The site that is being forgotten.</summary>
        public string Removing { get; private set; }
        /// <summary>There is another session now. The old one is stopped.</summary>
        public event Action Moved;
        /// <summary>A site has been forgotten (null), or why it was not.</summary>
        public event Action<string> Removed;

        /// <param name="make">A session with this folder and address.</param>
        /// <param name="instead">For testing: where to go for our own site. Players have no such thing.</param>
        public Sites(string dir, Func<string, Uri, Session> make, Uri instead = null)
        {
            this.dir = dir;
            this.make = make;
            this.instead = instead;
            foreach (var l in Read("sites.txt").Split('\n')) if (Clean(l) is string h && h != Ours && !others.Contains(h)) others.Add(h);
            if (Clean(Read("site.txt")) is string now && others.Contains(now)) Host = now;
            try { Session = make(Folder(Host), Address(Host)); }
            catch (Exception e) when (Host != Ours)
            {
                Log.Warn("No session with " + Host + ": " + e.Message);
                Host = Ours;
                Session = make(dir, Address(Ours));
            }
        }

        string Read(string file)
        {
            try { var f = Path.Combine(dir, file); return File.Exists(f) ? File.ReadAllText(f) : ""; }
            catch (Exception e) { Log.Warn(file + " could not be read: " + e.Message); return ""; }
        }

        static readonly Regex Name = new Regex(@"^(?:\[::1\]|(?=[^:]{1,253}(?::|$))(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?::([0-9]{1,5}))?$", RegexOptions.CultureInvariant);
        static readonly Regex Here = new Regex(@"^(?:localhost|127\.0\.0\.1|\[::1\])(?::|$)", RegexOptions.CultureInvariant);

        /// <summary>"host" or "host:port" from what somebody typed or wrote in the file, in small letters. Null when it is anything but the name of a host.</summary>
        public static string Clean(string typed)
        {
            var s = (typed ?? "").Trim().ToLowerInvariant();
            if (s.StartsWith("https://", StringComparison.Ordinal)) s = s.Substring(8);
            // as a browser copies it
            if (s.EndsWith("/", StringComparison.Ordinal)) s = s.Substring(0, s.Length - 1);
            // ($ would let a line's end through)
            if (s.IndexOf('\n') >= 0) return null;
            var m = Name.Match(s);
            if (!m.Success) return null;
            if (!m.Groups[1].Success) return s;
            var port = int.Parse(m.Groups[1].Value);
            if (port < 1 || port > 65535) return null;
            var host = s.Substring(0, m.Groups[1].Index - 1);
            // one site under two names would have two keys
            return port == (Here.IsMatch(host) ? 80 : 443) ? host : host + ":" + port;
        }

        /// <summary>Encrypted, but for this computer itself.</summary>
        public static Uri AddressOf(string host) => new Uri((Here.IsMatch(host) ? "ws://" : "wss://") + host + "/mod/ws");
        Uri Address(string host) => host == Ours && instead != null ? instead : AddressOf(host);

        /// <summary>No colons, for disks that take none; no other host can have a "_" or "[" in it. Nor would Windows make a folder called "aux.example.org".</summary>
        public string Folder(string host)
        {
            if (host == Ours) return dir;
            var name = host.Replace("[::1]", "[1]").Replace(':', '_');
            if (Regex.IsMatch(name, @"^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:[._]|$)")) name = "_" + name;
            return Path.Combine(dir, "sites", name);
        }

        void Write()
        {
            string list = string.Concat(others.Select(o => o + "\n")), now = Host + "\n";
            lock (gate)
                writing = writing.ContinueWith(_ =>
                {
                    try { Store.Replace(Path.Combine(dir, "sites.txt"), list); Store.Replace(Path.Combine(dir, "site.txt"), now); }
                    catch (Exception e) { Log.Warn("The list of sites could not be written: " + e.Message); }
                }, TaskScheduler.Default);
        }

        /// <summary>False when it is no host. One that is there already is fine.</summary>
        public bool Add(string typed)
        {
            var host = Clean(typed);
            if (host == null) return false;
            if (host == Ours || others.Contains(host)) return true;
            others.Add(host);
            Write();
            return true;
        }

        /// <summary>From now on this one. The old session is stopped first, and the new one is there with Moved. False when that is not possible now.</summary>
        public bool Use(string host)
        {
            if (host == Host) return true;
            if (!CanMove || host == Removing || !All.Contains(host)) return false;
            var old = Session;
            old.Leave();
            Log.Info("Going to the site " + host);
            Host = host;
            Write();
            string folder = Folder(host);
            var address = Address(host);
            // what the old one still has to write is on the disk before anything is read
            coming = Task.Run(() => { old.Stop(); return make(folder, address); });
            return true;
        }

        /// <summary>Takes a site's key back and forgets the site. Not ours, and not the one in use. One that cannot be reached is forgotten all the same.</summary>
        public bool Remove(string host, Mod mod)
        {
            if (host == Host || coming != null || removing != null || !others.Contains(host)) return false;
            Removing = host;
            var folder = Folder(host);
            removing = Task.Run(() => Forget(folder, AddressOf(host), mod));
            return true;
        }

        static string Forget(string folder, Uri address, Mod mod)
        {
            if (!Directory.Exists(folder)) return null;
            var store = new Store(folder);
            if (store.Unsent.Count > 0) return NotSent;
            if (store.Key == null) return null;
            // the same as "Not you?", on a connection made for it
            var line = new Connection(address, () => store.Key, () => new { type = "hello", protocol = Session.Protocol, mod, account = (string)null, fresh = false, runId = (string)null, unsent = new string[0] }, new Clock());
            var done = false;
            line.Start();
            for (var until = Clock.Local + 5000; !done && Clock.Local < until; System.Threading.Thread.Sleep(20))
                while (line.TryHear(out var h))
                {
                    if (h.message?.type == "welcome") line.Say(new { type = "unlink" });
                    done |= h.message?.type == "unlinked";
                }
            line.Stop();
            if (!done) Log.Info("The site was not told that its key is forgotten");
            store.SaveKey(null);
            store.Finish();
            return null;
        }

        /// <summary>Every frame.</summary>
        public void Tick()
        {
            if (removing != null && removing.IsCompleted)
            {
                var why = removing.IsFaulted ? "It could not be removed." : removing.Result;
                if (removing.IsFaulted) Log.Warn("A site was not removed: " + removing.Exception.GetBaseException().Message);
                var host = Removing;
                removing = null;
                Removing = null;
                if (why == null) { others.Remove(host); Write(); }
                Removed?.Invoke(why);
            }
            if (coming != null && coming.IsCompleted)
            {
                var t = coming;
                coming = null;
                if (t.IsFaulted)
                {
                    // no folder to be had there: back to ours, whose folder has been there all along
                    Log.Warn("The site could not be gone to: " + t.Exception.GetBaseException().Message);
                    Host = Ours;
                    Write();
                    Session = make(dir, Address(Ours));
                }
                else Session = t.Result;
                if (ended) Session.Stop();
                else Moved?.Invoke();
            }
            Session.Tick();
        }

        /// <summary>For good: the game is closing.</summary>
        public void Stop()
        {
            ended = true;
            Session.Stop();
            Task t;
            lock (gate) t = writing;
            t.Wait(3000);
        }
    }
}
