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
        /// <summary>The pool map an organiser or captain has chosen.</summary>
        public string map;
        /// <summary>What was on when it was chosen: another pick, ban or start, and it is chosen no more.</summary>
        public string mapFor;
        /// <summary>The press that is asked about first.</summary>
        public Can sure;
        /// <summary>How many picks and bans there were when it was asked.</summary>
        public int after;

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

        /// <summary>The question whether the player's logs may be sent is open.</summary>
        public bool log;
        /// <summary>The question whether this mod may update itself is open.</summary>
        public bool update;

        /// <summary>For mapFor.</summary>
        public static string For(Page p) => For(p?.manage, p?.run);
        public static string For(Manage m, Run r) => m == null ? null : m.after + " " + r?.id;

        public Step Last => path.Count == 0 ? null : path[path.Count - 1];
        public At At => Last?.at;
        internal Open Copy() { var o = (Open)MemberwiseClone(); o.path = path.ToList(); return o; }
    }

    /// <summary>Everything that can be pressed in the room.</summary>
    public interface IRoom
    {
        void Back();
        void GoIn(); void Take(); void Unlink();
        void ReadyUp(bool on);
        /// <summary>The game's own player options, on the left in place of ours, or ours again.</summary>
        void Setup();
        void Home(); void Tournament(string id); void Match(string id); void Scroll(int first);
        void Watch(); void Sound(); void Inside();
        void Choose(string map); void Press(Can what); void Yes(); void No();
        void ShowSites(bool on); void ScrollSites(int first); void Use(string host); void AskRemove(string host); void Remove();
        void StartTyping(); void Type(string what); void Erase(); void Typed(); void Trust();
        void AskLogs(); void Logs(bool on);
        void AskUpdates(); void Updates(bool on); void UpdateNow();
        /// <summary>The others beside the player while they play: off, scores or lanes.</summary>
        void Beside();
    }
}
