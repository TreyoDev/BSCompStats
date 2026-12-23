#pragma once
#include <array>
#include <cmath>
#include <mutex>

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
        /// A map that is over, and not what goes on now.
        bool past = false;
        /// On the way into the map itself: how far that is, or why it did not work. None: not asked for.
        MaybeText going;
        bool trouble = false;
    };
    /// What the stage shows of one player. In the order of WatchNow::players.
    struct Shown {
        /// There is a picture of them at this moment.
        bool any = false;
        Places places;
        /// There are more players than lanes: those without one have neither of these. The trail: where they were, the newest first.
        std::array<Places, Lane::Trail> trail;
        std::vector<Block> blocks;
        /// Their picture goes less far than the others', so they stand still.
        bool still = false;
        /// Their own sabers. None: the map's.
        std::optional<std::pair<Text, Text>> colors;
    };

    /// Somebody's numbers so far, for the moment the others are at. Room for them is made before the song.
    class Past {
        struct One { double time = 0; int score = 0, most = 0, misses = 0; bool failed = false; };
        std::vector<One> all;
        size_t n = 0;

    public:
        explicit Past(size_t room = 4096) : all(room) {}
        void Add(double time, int score, int most, int misses, bool failed) { if (!all.empty()) all[n++ % all.size()] = {time, score, most, misses, failed}; }
        void Clear() { n = 0; }
        /// The newest moment told. NaN: none yet.
        double Newest() const { return n ? all[(n - 1) % all.size()].time : NAN; }
        /// The last known at that moment. False: it is before all of them.
        bool At(double time, WatchPlayer& to) const;
    };

    /// Somebody else's match, watched: a connection of its own to /mod/watch, and what it brought. PROTOCOL.md, "Viewers". One of these is one
    /// match; when it goes, connection, thread and memory go with it, and the game waits for none of them.
    class Watch {
        struct Inner;
        std::shared_ptr<Inner> inner;

    public:
        /// All pictures at one moment. While it is there nothing is added to them, so not for longer than a frame's work.
        class Look {
            friend class Watch;
            std::unique_lock<std::mutex> lock;
            const Inner* in = nullptr;

        public:
            explicit operator bool() const { return in; }
            const std::optional<double>& Time() const;
            /// The run they are of. Empty: none.
            const Text& Run() const;
            /// Null: there is no such player.
            const Timeline* Of(const Text& player) const;
            /// All their game has told so far, when only that is asked for, and whether they still play. None: there is no such player.
            std::optional<std::pair<const Past*, bool>> Told(const Text& player) const;
        };
        /// Lanes and Scores are for Beside: the site lets it in while the player is in their song, and says only who else is in that. Lanes: closer behind than
        /// what is looked at. Scores: only what everybody's game says of their score, at once, and nothing to draw them with.
        enum class For { Looking, Lanes, Scores };

        /// The name of the song's sound file, from a map's Info.dat of any version. Empty when it does not say, or when it is a path.
        static Text SoundFile(std::string_view info);

        /// No more than this is kept.
        static constexpr size_t Room = 40 << 20;
        /// `server`: the session's, with its key. Both are taken now, so that neither can be another site's later.
        Watch(const Text& server, const Text& key, const Text& matchId, std::vector<int> waits = {1000, 2000, 4000, 5000}, size_t room = Room, For what = For::Looking);
        /// At once: nothing is read, kept or said after it. One that is beside a song leaves its memory to its own thread.
        ~Watch();
        Watch(const Watch&) = delete;

        /// Once a frame, on the game's thread: moves the picture's clock on to `now` (Clock::Local) and looks everything up. `speed`: the map's jump speed,
        /// 0 when it is not known.
        /// `lanes`: whether anybody looks at the blocks and trails of the small lanes.
        void Frame(double now, float speed = 0, bool lanes = true);
        /// The same without WatchNow and Shown, for a song: it makes nothing, and waits for nobody. Empty when something is being added just now.
        Look Try(double now);
        /// The song time that is shown, and how fast it runs just now. None: no picture yet.
        const std::optional<double>& Time() const;
        double Rate() const;
        const WatchNow& Now() const;
        const std::vector<Core::Shown>& Shown() const;
        /// The run that is on, for its map. None before the first.
        std::optional<Core::Run> Which() const;
        /// Calls `f` with what is here of one player, while nothing is added to it. Not when there is no such player.
        void Line(const Text& player, const std::function<void(const Timeline&)>& f) const;
        /// The numbers one player had at a moment.
        static void Say(WatchPlayer& w, const Timeline& line, double t);
        /// What is held of all players' pictures, in bytes.
        size_t Held() const;
    };
}
