using System;
using System.Collections.Generic;
using System.Linq;

namespace OneFifteen.Core
{
    /// <summary>One page on the way from the player's own match to where they are, and how far down its list.</summary>
    public sealed class Step { public At at; public int first; }

    /// <summary>What is open in the room besides the player's own match. Never changed: every step makes another one.</summary>
    public sealed class Open
    {
        public List<Step> path = new List<Step>();
        public bool watching;
        /// <summary>The pool map an organiser has chosen.</summary>
        public string map;
        /// <summary>The press that is asked about first.</summary>
        public Can sure;
        /// <summary>How many picks and bans there were when it was asked.</summary>
        internal int after;

        /// <summary>The list of sites, on the left.</summary>
        public bool sites;
        public int firstSite;
        /// <summary>The site that is to be removed: asked about first.</summary>
        public string remove;
        /// <summary>What has been typed for another site. Null: no keyboard.</summary>
        public string typed;
        /// <summary>The site that is to be added: asked about first.</summary>
        public string trust;
        /// <summary>What was wrong with it.</summary>
        public string note;

        public Step Last => path.Count == 0 ? null : path[path.Count - 1];
        public At At => Last?.at;
        internal Open Copy() { var o = (Open)MemberwiseClone(); o.path = path.ToList(); return o; }
    }

    /// <summary>
    /// Going around in the room: what each button does. The screens show `Now`; what a page holds is the session's. It all closes at once when a
    /// run of the player's own comes, and it has no say in that.
    /// </summary>
    public sealed class Around
    {
        readonly Sites sites;
        readonly Action<string> watch;
        readonly Action unwatch;
        Session session;
        public Open Now { get; private set; } = new Open();
        public event Action Changed;

        /// <param name="watch">Begins watching a match.</param>
        /// <param name="unwatch">Ends it at once, with everything it had.</param>
        public Around(Sites sites, Action<string> watch, Action unwatch)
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
        public void Watch()
        {
            if (Now.watching || !CanWatch) return;
            watch(session.Page.match.id);
            Set(o => { o.watching = true; o.sure = null; });
        }

        // ---- organisers

        /// <summary>A map's tile: pressed again it is let go of.</summary>
        public void Choose(string map) => Set(o => { o.map = o.map == map ? null : map; o.sure = null; });

        public void Press(Can what)
        {
            if (session.Acting) return;
            if (what.sure != null && Now.sure != what) { Set(o => { o.sure = what; o.after = session.Page?.manage?.after ?? 0; }); return; }
            Yes(what);
        }
        public void Yes() { if (Now.sure != null) Yes(Now.sure); }
        public void No() => Set(o => { o.sure = null; o.remove = null; o.trust = null; });

        void Yes(Can what)
        {
            var page = session.Page;
            // the page may be a newer one than the question. "Take back the last ban?" was about the last one then
            if (Now.sure != null && page?.manage != null && page.manage.after != Now.after) page = null;
            var same = page?.manage?.can.FirstOrDefault(c => c.action == what.action && c.mapId == what.mapId && c.runId == what.runId);
            if (Now.sure != null) Set(o => o.sure = null);
            if (same != null) session.Act(page, same);
        }

        // ---- sites

        public void ShowSites(bool on) { if (!on || !session.Busy) Set(o => { o.sites = on; o.remove = o.trust = o.typed = o.note = null; o.firstSite = 0; }); }
        public void ScrollSites(int first) => Set(o => o.firstSite = Math.Max(0, first));
        public void Use(string host)
        {
            if (sites.Use(host)) { Close(); Set(o => o.sites = true); }
        }
        public void AskRemove(string host) => Set(o => { o.remove = host; o.note = null; });
        public void Remove()
        {
            var host = Now.remove;
            Set(o => o.remove = null);
            if (host != null && !sites.Remove(host, session.Mod)) Set(o => o.note = "Not possible now");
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
        }
    }
}
