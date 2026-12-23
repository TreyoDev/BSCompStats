using System.Collections.Generic;

namespace OneFifteen.Core
{
    /// <summary>What the watching board shows, at the moment the picture is at. The same objects are kept and changed until another run comes. Alone in this file, so that pc/paper can have it.</summary>
    public sealed class WatchNow
    {
        /// <summary>"" while it goes on, "Waiting", "Over", "Reconnecting".</summary>
        public string status = "";
        /// <summary>Null when no run is to be shown. From the match's page when that is open, else no more than hash, difficulty and mode.</summary>
        public MatchMap map;
        public string runId;
        /// <summary>A map that is over, watched from its beginning. False: live.</summary>
        public bool past;
        /// <summary>How far the way into the map is, or why there is none. Null: not asked for.</summary>
        public string going;
        public bool trouble;
        public List<WatchPlayer> players = new List<WatchPlayer>();
    }

    public sealed class WatchPlayer
    {
        public string id, name, teamId;
        /// <summary>waiting: nothing of theirs for this moment. failed: No Fail was needed.</summary>
        public bool playing, waiting, failed;
        /// <summary>0 to 1.</summary>
        public double accuracy;
        public int misses, combo, score;
    }
}
