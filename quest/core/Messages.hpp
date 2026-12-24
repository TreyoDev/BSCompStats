#pragma once
#include <map>
#include <memory>

#include "Text.hpp"

namespace OneFifteen::Core {
    inline constexpr int Protocol = 3;

    // What the server says, as in protocol/PROTOCOL.md. Fields not listed there are ignored.
    using Text = std::string;
    using MaybeText = std::optional<std::string>;

    struct You { Text id, name; MaybeText avatar, teamId, teamName, teamColor; };
    struct Named { Text id, name; };
    struct Player : Named { MaybeText avatar, picture; };
    struct Team : Named { Text color, color2; MaybeText logo, picture; int wins = 0; std::vector<Player> players; };
    struct Turn { Text teamId, action; MaybeText waitingForMapId; };
    struct MapScore { Text playerId, teamId; double accuracy = 0; };
    struct MatchMap : Named {
        Text hash, difficulty, mode, label, status;
        MaybeText artist, mapper, category, teamId, winnerId;
        double bpm = 0, duration = 0;
        std::optional<int64_t> order;
        bool played = false;
        std::map<Text, std::vector<Text>> lineups;
        std::vector<MapScore> scores;
        /// It is over, and these players' plays of it can be watched. Empty: nobody's.
        std::vector<Text> plays;
        /// Its place in the match, to ask for those plays by.
        MaybeText matchMapId;
        /// What counts as a perfect score on it, where the match goes by points. None: not known.
        std::optional<double> perfectAcc;
    };
    /// What a map is decided on.
    struct Scoring { Text mode; bool doubleFails = false; double padding = 0, slope = 0, perfectPoints = 0; };
    struct Match : Named {
        Text state;
        MaybeText winnerId;
        std::optional<int64_t> scheduledAt;
        std::vector<Team> teams;
        std::optional<Turn> turn;
        std::vector<MatchMap> maps;
        /// None: an older server.
        std::optional<Scoring> scoring;
        const Team* TeamOf(const MaybeText& id) const;
        const MatchMap* MapOf(const MaybeText& id) const;
    };
    struct RunPlayer : Named { Text teamId, state; MaybeText error; bool online = false; std::optional<int64_t> percent; /* started without them; older servers do not say */ std::optional<bool> waived; /* has pressed Ready, once the map is there; none: an older server, which knows of no such button */ std::optional<bool> readied; };
    struct Run {
        Text id, mapId, hash, difficulty, mode, phase;
        MaybeText waitingFor;
        int attempt = 0;
        bool mine = false, enter = false, noFail = false;
        /// It begins by itself once everyone has pressed Ready.
        std::optional<bool> autoStart;
        std::optional<int64_t> startAt;
        std::vector<RunPlayer> players;
    };
    /// Something an organiser can press now. `label` is ready to show; `sure` is the question to ask first.
    struct Can {
        Text action, label;
        MaybeText mapId, runId, sure;
        bool operator==(const Can&) const = default;
    };
    struct Manage {
        /// Picks and bans so far.
        int after = 0;
        std::vector<Can> can;
        bool operator==(const Manage&) const = default;
    };
    struct State {
        int64_t rev = 0;
        You you;
        bool active = false;
        std::optional<Named> event;
        std::optional<Match> match;
        std::optional<Run> run;
        std::vector<Text> stopped;
        /// The picks or bans the player may press now, as their team's captain. None: none.
        std::optional<Core::Manage> manage;
        bool Stopped(const Text& runId) const;
    };

    // ---- looking around (protocol 3)

    /// What the site calls itself, and what it has beyond playing.
    struct Site {
        Text name;
        /// "look", "watch", "manage": only these parts are shown.
        std::vector<Text> can;
        bool Can(std::string_view what) const;
    };

    /// What can be open besides the player's own match. `page`: "home", "tournament" or "match"; no id with "home".
    struct At {
        Text page, id;
        bool operator==(const At&) const = default;
    };

    /// A match in a list. Its teams have no players and no `logo` here.
    struct Card : Named {
        Text state;
        MaybeText winnerId;
        std::optional<int64_t> scheduledAt;
        std::vector<Team> teams;
        /// A map of it is being played right now: there is something to watch.
        bool live = false;
        /// The player is on one of its teams.
        bool mine = false;
    };
    struct Tournament : Named {
        MaybeText picture;
        int live = 0, matches = 0;
        bool mine = false, manage = false, playable = false;
    };

    /// `page`: as in At, or "gone": no such thing, or not for this player.
    struct Page {
        Core::At at;
        Text page;
        // home
        std::vector<Tournament> tournaments;
        std::vector<Card> live;
        // tournament, and in a match only its id and name
        std::optional<Core::Tournament> tournament;
        std::vector<Card> matches;
        // match
        std::optional<Core::Match> match;
        std::optional<Core::Run> run;
        /// Not there: nothing to press here, ever.
        std::optional<Core::Manage> manage;
    };

    struct ServerMessage {
        Text type;
        bool linked = false, counted = false, ok = false;
        int64_t time = 0, expiresAt = 0;
        double t = 0;
        MaybeText message, linkId, secret, code, by, key, player, id, reason, runId, error;
        /// live.send, live.have. Not there: the live picture is not wanted.
        std::optional<int64_t> next;
        /// Only with "state".
        std::shared_ptr<const State> state;
        /// Only with "welcome", from a server that has it.
        std::optional<Core::Site> site;
        /// Only with "page".
        std::shared_ptr<const Core::Page> page;
        static std::optional<ServerMessage> From(std::string_view json);
    };

    /// How a song went, as the game tells it. Saved to disk, and sent until the server has it.
    struct Result {
        Text id, runId, end, hash;
        int score = 0, maxScore = 0, shownScore = 0;
        bool failed = false;
        std::vector<Text> modifiers;
        int goodCuts = 0, badCuts = 0, misses = 0, bombs = 0, walls = 0, maxCombo = 0, pauses = 0;
        double songTime = 0;
        int64_t startedAt = 0, endedAt = 0;
        Text Json() const;
        static std::optional<Result> From(std::string_view json);
    };

    /// Numbers while playing.
    struct Live {
        double songTime = 0;
        int score = 0, maxSoFar = 0, combo = 0, misses = 0;
        float health = 0;
        bool failed = false, paused = false;
        Text Json(const Text& runId) const;
    };

    struct Mod { Text version, platform, gameVersion; };
    struct Account { Text id, name; };
    Text Hello(const Mod& mod, const std::optional<Account>& account, bool fresh, const Text& runId, const std::vector<Text>& unsent);
    /// Null: nothing.
    Text Look(const std::optional<At>& at);
    /// Names what was on screen when it was pressed: the run, or how many picks and bans there were.
    Text Act(const Text& id, const Text& matchId, const Can& can, int after);
    /// Ready for the map, or not after all.
    Text ReadyUp(const Text& runId, bool ready);
    Text Progress(const Text& runId, const char* state, const MaybeText& error = {}, std::optional<int> percent = {});

    // ---- watching: what the server says to a viewer

    struct FeedNumbers : Live { Text playerId; };
    /// "watching" (matchId, run or none), "numbers" (time, runId, players), "pong", "error". A run here has no more than PROTOCOL.md lists.
    struct FeedMessage {
        Text type;
        // watching
        Text matchId;
        std::optional<Run> run;
        // numbers
        Text runId;
        std::vector<FeedNumbers> players;
        // pong; numbers have `at` in `time`
        double t = 0;
        int64_t time = 0;
        MaybeText message;
        static std::optional<FeedMessage> From(std::string_view json);
    };
    /// What a viewer has already: `next` is the first batch it lacks.
    struct Have { Text runId, playerId; int64_t next = 0; };
    Text WatchMatch(const Text& matchId, const std::vector<Have>& have, bool picture = true);
}
