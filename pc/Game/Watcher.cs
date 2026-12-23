using System;
using OneFifteen.Core;

namespace OneFifteen
{
    /// <summary>Somebody else's match, live: the connection, the picture's clock, the stage and the sound. Nothing of it is there while nothing is watched.</summary>
    public sealed class Watcher
    {
        readonly Func<Uri> server;
        readonly Func<string> key;
        readonly Func<string, MatchMap> map;

        /// <param name="server">The address of the site in use, as the session has it (".../mod/ws").</param>
        /// <param name="key">This game's key there.</param>
        /// <param name="map">A map of the match by its id, from the page that is open. May say null.</param>
        public Watcher(Func<Uri> server, Func<string> key, Func<string, MatchMap> map)
        {
            this.server = server;
            this.key = key;
            this.map = map;
        }

        public void Begin(string matchId) { End(); }
        public void End() { }
        public bool Sound { get; set; }
        public WatchNow Now => null;
        public event Action Changed;
    }
}
