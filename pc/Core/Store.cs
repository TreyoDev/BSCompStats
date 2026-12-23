using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

namespace OneFifteen.Core
{
    /// <summary>
    /// What outlives the game: this device's key, and results the server has not confirmed. Files are written beside the old one and
    /// then moved over it, so a crash leaves one or the other and never half of one.
    /// </summary>
    public sealed class Store
    {
        readonly string dir, keyFile, resultsDir;
        readonly object gate = new object();
        readonly Dictionary<string, Result> unsent = new Dictionary<string, Result>();
        Task writing = Task.CompletedTask;
        string key;

        public Store(string dir)
        {
            this.dir = dir;
            keyFile = Path.Combine(dir, "device.key");
            resultsDir = Path.Combine(dir, "results");
            Directory.CreateDirectory(resultsDir);
            if (File.Exists(keyFile)) key = File.ReadAllText(keyFile).Trim();
            if (key == "") key = null;
            foreach (var f in Directory.GetFiles(resultsDir, "*.json"))
            {
                try
                {
                    var r = Json.Read<Result>(File.ReadAllText(f));
                    if (r?.id != null && r.runId != null) unsent[r.id] = r;
                }
                catch (Exception e) { Log.Warn("A saved result could not be read: " + Path.GetFileName(f) + ": " + e.Message); }
            }
        }

        public string Key { get { lock (gate) return key; } }

        public void SaveKey(string value)
        {
            lock (gate) key = value;
            Later(() => Replace(keyFile, value ?? ""));
        }

        public List<Result> Unsent { get { lock (gate) return unsent.Values.OrderBy(r => r.endedAt).ToList(); } }

        /// <summary>Keeps a result; `then` runs once it is on the disk (or could not be written: it is still sent).</summary>
        public void Add(Result r, Action then)
        {
            lock (gate) unsent[r.id] = r;
            Later(() => { try { Replace(FileOf(r.id), Json.Write(r)); } finally { then(); } });
        }

        public void Confirmed(string id)
        {
            lock (gate) if (!unsent.Remove(id)) return;
            Later(() => File.Delete(FileOf(id)));
        }

        string FileOf(string id) => Path.Combine(resultsDir, id + ".json");

        internal static void Replace(string path, string text)
        {
            var part = path + ".new";
            using (var f = new FileStream(part, FileMode.Create, FileAccess.Write))
            using (var w = new StreamWriter(f))
            {
                w.Write(text);
                w.Flush();
                f.Flush(true);
            }
            if (File.Exists(path)) File.Replace(part, path, null);
            else File.Move(part, path);
        }

        /// <summary>One after the other, off the game's thread.</summary>
        void Later(Action work)
        {
            lock (gate)
                writing = writing.ContinueWith(_ =>
                {
                    try { work(); }
                    catch (Exception e) { Log.Warn("Could not write to " + dir + ": " + e.Message); }
                }, TaskScheduler.Default);
        }

        public void Finish() { Task t; lock (gate) t = writing; t.Wait(3000); }
    }

    public static class Log
    {
        public static Action<string> Info = _ => { }, Warn = _ => { }, Error = _ => { };
    }
}
