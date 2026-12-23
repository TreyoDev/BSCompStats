using System.Collections.Generic;
using Newtonsoft.Json;

namespace OneFifteen.Core
{
    // What the server says, as in protocol/PROTOCOL.md. Fields not listed there are ignored.
#pragma warning disable 649
    public sealed class ServerMessage
    {
        public string type;
        // welcome
        public bool linked;
        public long time;
        // update, error
        public string message;
        // link.*
        public string linkId, secret, code, by, key, player;
        public long expiresAt;
        // pong
        public double t;
        // ack
        public string id, reason;
        public bool counted;
        // live.send, live.have
        public string runId;
        public int? next;
    }

    public sealed class State
    {
        public int rev;
        public You you;
        public bool active;
        public Named @event;
        public Match match;
        public Run run;
        public List<string> stopped = new List<string>();
    }

    public sealed class You { public string id, name, avatar, teamId, teamName, teamColor; }
    public class Named { public string id, name; }
    public sealed class Player : Named { public string avatar, picture; }

    public sealed class Team : Named
    {
        public string color, color2, logo, picture;
        public int wins;
        public List<Player> players = new List<Player>();
    }

    public sealed class Turn { public string teamId, action, waitingForMapId; }
    public sealed class MapScore { public string playerId, teamId; public double accuracy; }

    public sealed class MatchMap : Named
    {
        public string hash, difficulty, mode, artist, mapper, label, category, status, teamId, winnerId;
        public double bpm, duration;
        public int? order;
        public bool played;
        public Dictionary<string, List<string>> lineups = new Dictionary<string, List<string>>();
        public List<MapScore> scores = new List<MapScore>();
    }

    public sealed class Match : Named
    {
        public string state, winnerId;
        public long? scheduledAt;
        public List<Team> teams = new List<Team>();
        public Turn turn;
        public List<MatchMap> maps = new List<MatchMap>();
    }

    public sealed class RunPlayer : Named
    {
        public string teamId, state, error;
        public bool online;
        /// <summary>Started without them. Older servers do not say.</summary>
        public bool? waived;
        public int? percent;
    }

    public sealed class Run
    {
        public string id, mapId, hash, difficulty, mode, phase, waitingFor;
        public int attempt;
        public bool mine, enter, noFail;
        public long? startAt;
        public List<RunPlayer> players = new List<RunPlayer>();
    }
#pragma warning restore 649

    /// <summary>How a song went, as the game tells it. Saved to disk, and sent until the server has it.</summary>
    public sealed class Result
    {
        public string type = "result";
        public string id, runId, end, hash;
        public int score, maxScore, shownScore;
        public bool failed;
        public List<string> modifiers = new List<string>();
        public int goodCuts, badCuts, misses, bombs, walls, maxCombo, pauses;
        public double songTime;
        public long startedAt, endedAt;
    }

    /// <summary>Numbers while playing. A struct, so telling the connection about them costs the game nothing.</summary>
    public struct Live
    {
        public string type => "live";
        public string runId;
        public double songTime;
        public int score, maxSoFar, combo, misses;
        public float health;
        public bool failed, paused;
    }

    public static class Json
    {
        static readonly JsonSerializerSettings Settings = new JsonSerializerSettings { NullValueHandling = NullValueHandling.Ignore, DateParseHandling = DateParseHandling.None };
        public static string Write(object o) => JsonConvert.SerializeObject(o, Settings);
        public static T Read<T>(string s) => JsonConvert.DeserializeObject<T>(s, Settings);
    }
}
