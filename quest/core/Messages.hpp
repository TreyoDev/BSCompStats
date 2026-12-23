#pragma once
#include <map>
#include <memory>

#include "Text.hpp"

namespace OneFifteen::Core {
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
    };
    struct Match : Named {
        Text state;
        MaybeText winnerId;
        std::optional<int64_t> scheduledAt;
        std::vector<Team> teams;
        std::optional<Turn> turn;
        std::vector<MatchMap> maps;
        const Team* TeamOf(const MaybeText& id) const;
        const MatchMap* MapOf(const MaybeText& id) const;
    };
    struct RunPlayer : Named { Text teamId, state; MaybeText error; bool online = false; std::optional<int64_t> percent; /* started without them; older servers do not say */ std::optional<bool> waived; };
    struct Run {
        Text id, mapId, hash, difficulty, mode, phase;
        MaybeText waitingFor;
        int attempt = 0;
        bool mine = false, enter = false, noFail = false;
        std::optional<int64_t> startAt;
        std::vector<RunPlayer> players;
    };
    struct State {
        int64_t rev = 0;
        You you;
        bool active = false;
        std::optional<Named> event;
        std::optional<Match> match;
        std::optional<Run> run;
        std::vector<Text> stopped;
        bool Stopped(const Text& runId) const;
    };

    struct ServerMessage {
        Text type;
        bool linked = false, counted = false;
        int64_t time = 0, expiresAt = 0;
        double t = 0;
        MaybeText message, linkId, secret, code, by, key, player, id, reason, runId;
        /// live.send, live.have. Not there: the live picture is not wanted.
        std::optional<int64_t> next;
        /// Only with "state".
        std::shared_ptr<const State> state;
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
    Text Progress(const Text& runId, const char* state, const MaybeText& error = {}, std::optional<int> percent = {});
}
