#pragma once
#include "Timeline.hpp"

namespace OneFifteen::Core {
    struct WatchPlayer : Named {
        Text teamId;
        /// waiting: nothing of theirs for this moment. failed: No Fail was needed.
        bool playing = false, waiting = false, failed = false;
        /// 0 to 1.
        double accuracy = 0;
        int misses = 0, combo = 0, score = 0;
        bool operator==(const WatchPlayer& o) const { return id == o.id && name == o.name && teamId == o.teamId && playing == o.playing && waiting == o.waiting && failed == o.failed && accuracy == o.accuracy && misses == o.misses && combo == o.combo && score == o.score; }
    };
    /// What the watching board shows, at the moment the picture is at.
    struct WatchNow {
        /// "" while it goes on, "Waiting", "Over", "Reconnecting".
        Text status = "Waiting";
        /// None when no run is to be shown. From here no more than id, hash, difficulty and mode: the match's page knows the rest.
        std::optional<MatchMap> map;
        Text runId;
        std::vector<WatchPlayer> players;
    };
    /// What the stage shows of one player. In the order of WatchNow::players.
    struct Lane {
        /// There is a picture of them.
        bool any = false;
        Places places;
        std::vector<Block> blocks;
        std::optional<std::pair<Text, Text>> colors;
        bool leftHanded = false;
    };

    /// Somebody else's match, watched: a connection of its own to /mod/watch, and what it brought. PROTOCOL.md, "Viewers". One of these is one
    /// match; when it goes, connection, thread and memory go with it, and the game waits for none of them.
    class Watch {
        struct Inner;
        std::shared_ptr<Inner> inner;

    public:
        static constexpr size_t MostBytes = 40 << 20;
        /// `server`: the session's, with its key. Both are taken now, so that neither can be another site's later.
        Watch(const Text& server, const Text& key, const Text& matchId, std::vector<int> waits = {1000, 2000, 4000, 5000}, size_t most = MostBytes);
        /// At once: nothing is read, kept or said after it.
        ~Watch();
        Watch(const Watch&) = delete;

        /// Goes on to this moment (Clock::Local): once a frame, on the game's thread. `speed`: the map's jump speed, 0 when not known.
        void Move(double now, float speed = 0);
        /// The song time that is shown. None: no picture yet.
        const std::optional<double>& Time() const;
        const WatchNow& Now() const;
        const std::vector<Lane>& Lanes() const;
        /// Whether the server said that this cannot be watched, and why.
        MaybeText Error() const;
        /// What is held, for tests.
        size_t Bytes() const;
    };
}
