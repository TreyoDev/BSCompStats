using System;
using System.Collections.Generic;
using System.Linq;

namespace OneFifteen.Core
{
    /// <summary>
    /// Going around in the room: what each button does. The screens show `Now`; what a page holds is the session's. It all closes at once when a
    /// run of the player's own comes, and it has no say in that.
    /// </summary>
    public sealed class Around
    {
        readonly Sites sites;
        readonly Action<string, MatchMap> watch;
        readonly Action unwatch;
        Session session;
        /// <summary>Null: this mod does not update itself.</summary>
        public Updates Updates;
        public Open Now { get; private set; } = new Open();
        public event Action Changed;

        /// <param name="watch">Begins watching a match: live, or a map of it that is over.</param>
        /// <param name="unwatch">Ends it at once, with everything it had.</param>
        public Around(Sites sites, Action<string, MatchMap> watch, Action unwatch)
        {
            this.sites = sites;
            this.watch = watch;
            this.unwatch = unwatch;
            Take();
            sites.Moved += Take;
            sites.Removed += why => Set(o => o.note = why);
        }

        void Take()
        {
            if (session != null) session.Closing -= Close;
            session = sites.Session;
            session.Closing += Close;
            Changed?.Invoke();
        }

        void Set(Action<Open> how)
        {
            var o = Now.Copy();
            how(o);
            Now = o;
            Changed?.Invoke();
        }

        /// <summary>Back to the player's own match, whatever was open. Also when the room is left.</summary>
        public void Close()
        {
            Now = new Open();
            // each by itself: one that fails does not keep the other
            try { unwatch(); } finally { session.Look(null); }
            Changed?.Invoke();
        }

        // ---- pages

        public void Home() => To(new At { page = "home" });
        public void Tournament(string id) => To(new At { page = "tournament", id = id });
        public void Match(string id) => To(new At { page = "match", id = id });

        void To(At at)
        {
            if (Now.watching || !session.Look(at)) return;
            Set(o => { o.path.Add(new Step { at = at }); o.map = null; o.sure = null; });
        }

        /// <summary>One step back. False when nothing was open: then the room itself is left.</summary>
        public bool Back()
        {
            var o = Now;
            if (o.trust != null) Set(n => n.trust = null);
            else if (o.typed != null) Set(n => n.typed = n.note = null);
            else if (o.watching) { unwatch(); Set(n => n.watching = false); }
            else if (o.path.Count > 0)
            {
                var before = o.path.Count > 1 ? o.path[o.path.Count - 2].at : null;
                // (not possible any more, so there is no page to go back to)
                if (!session.Look(before)) { Close(); return true; }
                Set(n => { n.path.RemoveAt(n.path.Count - 1); n.map = null; n.sure = null; });
            }
            else return false;
            return true;
        }

        /// <summary>To another part of the list: `first` is what stands at the top.</summary>
        public void Scroll(int first)
        {
            if (Now.Last == null) return;
            Set(o => o.path[o.path.Count - 1] = new Step { at = o.At, first = Math.Max(0, first) });
        }

        public bool CanWatch => session.Can("watch") && !session.Busy && Now.At?.page == "match" && session.Page?.run?.phase == "playing";
        /// <param name="past">A map that is over, of the match that is open. Null: live.</param>
        public void Watch(string past = null)
        {
            if (Now.watching || !(past == null ? CanWatch : CanPlay(past))) return;
            Set(o => { o.watching = true; o.sure = null; });
            watch(session.Page.match.id, past == null ? null : session.Page.match.maps.First(m => m.id == past));
        }
        bool CanPlay(string map) => !session.Busy && Now.At?.page == "match" && session.Page?.match?.maps.Any(m => m.id == map && m.plays?.Count > 0 && m.matchMapId != null) == true;
        /// <summary>What was watched came to its end by itself.</summary>
        public void Watched() { if (Now.watching) { unwatch(); Set(n => n.watching = false); } }

        /// <summary>Called when a page has come. What is watched may be gone, or not for this player any more: its stage does not stay either.</summary>
        public void Tidy()
        {
            if (!Now.watching || session.Page == null || session.Page.match != null) return;
            unwatch();
            Set(o => o.watching = false);
        }

        // ---- organisers, and captains in their own match

        /// <summary>What can be pressed now: on the page that is open, else in the player's own match.</summary>
        Manage Offered => Now.path.Count > 0 ? session.Page?.manage : session.State?.manage;

        /// <summary>A map's tile: pressed again it is let go of. In a captain's own match it asks at once whether that one is picked or banned.</summary>
        public void Choose(string map)
        {
            if (Now.path.Count == 0)
            {
                if (session.Acting) return;
                var it = Offered?.can.FirstOrDefault(c => c.mapId == map);
                if (it != null) Set(o => { o.map = map; o.mapFor = Open.For(Offered, session.State.run); o.sure = it; o.after = Offered.after; });
                return;
            }
            Set(o =>
            {
                var on = Open.For(session.Page);
                o.map = o.map == map && o.mapFor == on ? null : map;
                o.mapFor = on;
                o.sure = null;
            });
        }

        public void Press(Can what)
        {
            if (session.Acting) return;
            if (what.sure != null && Now.sure != what) { Set(o => { o.sure = what; o.after = Offered?.after ?? 0; }); return; }
            Yes(what);
        }
        public void Yes() { if (Now.sure != null) Yes(Now.sure); }
        public void No() => Set(o => { o.sure = null; if (o.path.Count == 0) o.map = null; o.remove = null; o.trust = null; });

        void Yes(Can what)
        {
            var on = Offered;
            // the page may be a newer one than the question. "Take back the last ban?" was about the last one then
            if (Now.sure != null && on != null && on.after != Now.after) on = null;
            var same = on?.can.FirstOrDefault(c => c.action == what.action && c.mapId == what.mapId && c.runId == what.runId);
            if (Now.sure != null) Set(o => o.sure = null);
            if (same != null) session.Act(on, same);
        }

        // ---- whether the player's logs are sent

        /// <summary>The button among the sites: off at once, on only after the question.</summary>
        public void AskLogs()
        {
            if (session.Logs == null) return;
            if (session.Logs.Choice == "on") Logs(false);
            else if (!session.Busy) Set(o => { o.log = true; o.remove = null; o.note = null; });
        }

        public void Logs(bool on)
        {
            session.Logs?.Set(on);
            Set(o => o.log = false);
        }

        // ---- whether this mod updates itself: the same way

        public void AskUpdates()
        {
            if (Updates == null) return;
            if (Updates.Choice == "on") Update(false);
            else if (!session.Busy) Set(o => { o.update = true; o.remove = null; o.note = null; });
        }

        public void Update(bool on)
        {
            Updates?.Set(on);
            Set(o => o.update = false);
        }

        /// <summary>The newest version, this once, without being asked about always.</summary>
        public void UpdateNow() { if (!session.Busy) Updates?.Now(); }

        // ---- sites

        public void ShowSites(bool on)
        {
            if (on && session.Busy) return;
            if (on) Updates?.Peek();
            Set(o => { o.sites = on; o.remove = o.trust = o.typed = o.note = null; o.log = o.update = false; o.firstSite = 0; });
        }
        public void ScrollSites(int first) => Set(o => o.firstSite = Math.Max(0, first));
        public void Use(string host)
        {
            if (sites.Use(host)) { Close(); Set(o => o.sites = true); }
        }
        public void AskRemove(string host) => Set(o => { o.remove = host; o.note = null; });
        public void Remove()
        {
            var host = Now.remove;
            if (host == null) return;
            var going = sites.Remove(host, session.Mod);
            Set(o => { o.remove = null; o.note = going ? null : "Not possible now"; });
        }

        public void StartTyping() { if (!session.Busy) Set(o => { o.typed = ""; o.note = null; o.remove = null; }); }
        public void Type(string what) => Set(o => { if (o.typed != null && (o.typed + what).Length <= 80) o.typed += what; o.note = null; });
        public void Erase() => Set(o => { if (!string.IsNullOrEmpty(o.typed)) o.typed = o.typed.Substring(0, o.typed.Length - 1); o.note = null; });
        public void Typed()
        {
            var host = Sites.Clean(Now.typed);
            if (host == null) Set(o => o.note = "Not a site's name");
            else if (sites.All.Contains(host)) Set(o => o.note = "Already there");
            else Set(o => { o.trust = host; o.note = null; });
        }
        public void Trust()
        {
            var host = Now.trust;
            if (host == null) return;
            sites.Add(host);
            Set(o => { o.trust = o.typed = null; o.sites = true; });
            // whoever adds one wants to go there. Its list stays open, with the way back in it
            Use(host);
        }
    }
}
