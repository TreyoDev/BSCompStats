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
        /// <summary>Since 3: what the site is called and has beyond playing. Null: an older server, nothing.</summary>
        public Site site;
        // done
        public bool ok;
        public string error;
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
        /// <summary>The picks or bans the player may press now, as their team's captain. Null: none.</summary>
        public Manage manage;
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
        /// <summary>On a match's page, since 3: whose play of it can be watched, and what to ask for them with. Null: nobody's.</summary>
        public List<string> plays;
        public string matchMapId;
        /// <summary>What counts as a perfect score on it, where the match goes by points. Null: not known.</summary>
        public double? perfectAcc;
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
        /// <summary>What a map is decided on. Null: an older server.</summary>
        public Scoring scoring;
    }

    public sealed class Scoring
    {
        public string mode;
        public bool doubleFails;
        public double padding, slope, perfectPoints;
    }

    public sealed class RunPlayer : Named
    {
        public string teamId, state, error;
        public bool online;
        /// <summary>Started without them. Older servers do not say.</summary>
        public bool? waived;
        /// <summary>Has pressed Ready, once the map is there. Null: an older server, which knows of no such button.</summary>
        public bool? readied;
        public int? percent;
    }

    public sealed class Run
    {
        public string id, mapId, hash, difficulty, mode, phase, waitingFor;
        public int attempt;
        public bool mine, enter, noFail;
        /// <summary>It begins by itself once everyone has pressed Ready.</summary>
        public bool? autoStart;
        public long? startAt;
        public List<RunPlayer> players = new List<RunPlayer>();
    }

    // ---- since 3: looking around

    public sealed class Site
    {
        public string name;
        /// <summary>"look", "watch", "manage": only these parts are shown.</summary>
        public List<string> can = new List<string>();
    }

    /// <summary>What the player has open: "home", or a "tournament" or "match" with its id.</summary>
    public sealed class At
    {
        public string page, id;
        public bool Same(At b) => b != null && b.page == page && b.id == id;
    }

    /// <summary>`page` as it comes: `at` says which question it answers.</summary>
    public sealed class PageMessage { public string type; public At at; public Page page; }

    public sealed class Tournament : Named
    {
        public string picture;
        public int live, matches;
        public bool mine, manage, playable;
    }

    /// <summary>A match in a list. Its teams have no players.</summary>
    public sealed class Card : Named
    {
        public string state, winnerId;
        public long? scheduledAt;
        public List<Team> teams = new List<Team>();
        public bool live, mine;
    }

    /// <summary>One thing an organiser may press now. `label` is ready to show, `sure` the question to ask first.</summary>
    public sealed class Can { public string action, mapId, runId, label, sure; }
    public sealed class Manage { public int after; public List<Can> can = new List<Can>(); }

    /// <summary>One of four, by `page`: home (tournaments, live), tournament (tournament, matches), match (tournament, match, run, manage), gone.</summary>
    public sealed class Page
    {
        public string page;
        public List<Tournament> tournaments = new List<Tournament>();
        public List<Card> live = new List<Card>();
        public Tournament tournament;
        public List<Card> matches = new List<Card>();
        public Match match;
        public Run run;
        public Manage manage;
    }

    // ---- since 3: what /mod/watch says

    /// <summary>"watching" (matchId, run or null), "numbers" (at, runId, players), "pong", "error". A run here has no more than PROTOCOL.md lists.</summary>
    public sealed class FeedMessage
    {
        public string type, matchId, runId, message;
        public Run run;
        public long at, time;
        public double t;
        public List<FeedNumbers> players = new List<FeedNumbers>();
    }

    public sealed class FeedNumbers
    {
        public string playerId;
        public double songTime;
        public int score, maxSoFar, combo, misses;
        public double? health;
        public bool failed, paused;
    }
#pragma warning restore 649

    // ---- since 3: what the game says

    public sealed class LookMessage
    {
        public string type = "look";
        /// <summary>Null is said, not left out: nothing is open any more.</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Include)] public At at;
    }

    /// <summary>An organiser's press, with what was on screen then. Only what its action needs is filled in.</summary>
    public sealed class ActMessage
    {
        public string type = "act", id, matchId, action, mapId, runId;
        public int? after;
    }

    public sealed class Have { public string runId, playerId; public int next; }
    public sealed class WatchMessage
    {
        public string type = "watch", matchId;
        public List<Have> have = new List<Have>();
        /// <summary>False: only `watching` and `numbers`.</summary>
        public bool? picture;
    }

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
