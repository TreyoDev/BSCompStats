#pragma once
#include <deque>
#include <span>

#include "Play.hpp"

namespace OneFifteen::Core {
    struct Pose { float time = 0; Places places; };

    /// One batch of somebody's live picture, read: what Play.cpp writes. PROTOCOL.md, "The bytes".
    struct Piece {
        Text runId;
        uint32_t seq = 0;
        bool last = false;
        /// Server time when it was closed, and the frames a second the game drew.
        double at = 0;
        int fps = 0;
        /// Song time it covers, in seconds.
        double from = 0, to = 0;
        std::optional<Core::Begin> begin;
        std::vector<Pose> poses;
        std::vector<Note> notes;
        std::vector<Core::Numbers> numbers;
        std::vector<Wall> walls;
        std::vector<Height> heights;
        std::vector<Pause> pauses;
        /// "clear", "fail", "quit", "stopped" or "full". With `last` only.
        MaybeText end;

        /// Null when any of it cannot be read.
        static std::unique_ptr<const Piece> Read(std::span<const uint8_t> bytes);
        /// A whole play: all its batches, each behind its length. Empty when anything about it is wrong.
        static std::vector<std::unique_ptr<const Piece>> All(std::span<const uint8_t> bytes);
        /// Only the header: enough to know what is missing when the rest is not whole.
        static std::unique_ptr<Piece> Head(std::span<const uint8_t> bytes);
        /// Roughly the memory it takes.
        size_t Size() const;
    };
    /// A batch as a viewer gets it: whose it is, and the batch.
    std::optional<std::pair<Text, std::span<const uint8_t>>> Unwrap(std::span<const uint8_t> bytes);

    /// One player's song as far as it has come. For one thread at a time.
    class Timeline {
        std::deque<std::unique_ptr<const Piece>> pieces;
        std::optional<Core::Begin> start;
        // how things stood where the oldest that is still here begins
        std::optional<Pose> posedBefore;
        std::optional<Core::Numbers> before;
        int64_t next = 0;
        size_t size = 0;
        bool ended = false, any = false;
        double from = 0, to = 0, at = 0, came = 0;

        size_t Find(double t) const;

    public:
        Timeline() = default;
        Timeline(Timeline&&) = default;
        Timeline& operator=(Timeline&&) = default;

        /// `now`: Clock::Local.
        void Add(std::unique_ptr<const Piece> p, double now);
        /// One that cannot be read leaves a hole, and is not asked for again: it would be the same.
        void Skip(uint32_t seq, bool last) { next = static_cast<int64_t>(seq) + 1; ended |= last; }
        /// Takes the oldest out. The newest always stays.
        std::unique_ptr<const Piece> Drop();

        /// The next batch that is missing.
        int64_t Next() const { return next; }
        /// The last batch is in.
        bool Ended() const { return ended; }
        bool Any() const { return any; }
        /// From where and up to where it goes, the server's time when that was closed, and when it came here.
        double From() const { return from; }
        double To() const { return to; }
        double At() const { return at; }
        double Came() const { return came; }
        /// Where the oldest piece ends; none when there is none that may go.
        std::optional<double> Oldest() const { return pieces.size() > 1 ? std::optional(pieces.front()->to) : std::nullopt; }
        size_t Size() const { return size; }
        const std::optional<Core::Begin>& Start() const { return start; }

        /// Head and hands at a moment, between the two poses around it. False when there is none.
        bool PoseAt(double t, Places& out) const;
        /// The numbers as they stood at a moment. None before the first.
        std::optional<Core::Numbers> NumbersAt(double t) const;
        /// Calls `f` for every note whose own time lies between two moments. In no strict order.
        template <class F> void Notes(double after, double until, F f) const {
            // a cut is told when its swing is over, up to a second after it, and is made or missed around the note's own time
            constexpr double Early = 1, Late = 2;
            for (auto i = Find(after - Early); i < pieces.size() && pieces[i]->from <= until + Late; i++)
                for (auto& n : pieces[i]->notes) if (n.noteTime >= after && n.noteTime <= until) f(n);
        }
    };

    /// How far one player's picture goes, for the clock.
    struct Reach { double from = 0, to = 0, at = 0, came = 0; bool playing = false; };

    /// The one song time that is shown, for all players: 10 seconds behind the newest that anybody who is playing has sent. It runs evenly, by at
    /// most 3% faster or slower, stands still when there is nothing left to show, and jumps only when it is far off.
    class PictureClock {
        std::optional<double> time, was, waitedFrom;
        double rate = 0;
        bool over = false, started = false, putting = false, holding = false, byArrival = false;

    public:
        static constexpr double Behind = 10;
        /// Song time in seconds. None: nothing to show yet.
        const std::optional<double>& Time() const { return time; }
        /// How fast it runs just now; 0 while it stands still.
        double Rate() const { return rate; }
        /// Everybody's picture has ended and has been shown.
        bool Over() const { return over; }
        /// Every frame. `now` is Clock::Local, `server` the server's time, both in milliseconds. `players`: those of whom there is anything. `behind`: by
        /// how much, in seconds, the same every time.
        void Frame(double now, double server, std::span<const Reach> players, double behind = Behind);
    };

    /// One block, bomb or flash on a lane: metres of the real game from the player's own origin, x right, y up, z ahead.
    struct Block {
        enum What : uint8_t { Arrow, Dot, Link, Bomb, Flash, BadFlash } what = Arrow;
        /// 0 left, 1 right; a bomb has none.
        uint8_t side = 0;
        /// Missed, and going away.
        bool faded = false;
        /// Around z, anticlockwise from "cut downwards", in degrees.
        float x = 0, y = 0, z = 0, turn = 0, size = 0;
    };

    /// Where a lane stands in front of the viewer, in metres of their room, turned to them by `turn` degrees and its far end lifted by `tilt`.
    struct Seat { float x = 0, y = 0, z = 0, turn = 0, tilt = 0; };

    /// The stage's sums, without the game: where blocks are at a moment, and where the lanes stand. The same numbers as in pc/Core/Timeline.cs.
    namespace Lane {
        inline constexpr float Scale = 0.2f, Line = 0.6f;
        inline constexpr int Most = 4;
        /// The game's usual colours, for who uses the map's.
        inline constexpr auto Left = "#c81414", Right = "#288ed2";
        /// When the map does not say.
        inline constexpr float Distance = 18, Speed = 16;
        /// On one lane at once. No map has as many in sight, but what a game sends is its own word.
        constexpr size_t MostBlocks = 96;
        /// The lane's floor, from behind the player to where blocks come from. The menu's screen is not far behind that.
        inline constexpr float Near = -0.5f, Far = 6.8f, Wide = 2.7f;
        inline constexpr float BlockSize = 0.44f, BlockDeep = 0.36f, HeadWide = 0.22f, HeadHigh = 0.27f, Blade = 1, BladeThick = 0.045f;
        /// Where the name is.
        inline constexpr float Name = 2.65f;
        /// In the map itself: how far apart they stand, in metres.
        inline constexpr float Apart = 3.6f;
        /// A trail goes through this many moments, this far apart.
        inline constexpr int Trail = 7;
        inline constexpr double TrailStep = 0.014;

        /// Lanes stand on a part of a circle around the viewer, so that everybody is seen from right behind. High and far enough for somebody standing
        /// to see the lower half of the menu's screen (4.35 m away) under them, and tilted so that somebody sitting still looks onto the floor.
        Seat At(int i, int count);
        /// How a cut direction is turned, "down" being 0. None: a dot, for any direction.
        std::optional<float> Turn(int direction);
        /// A block at a moment: it comes at an even speed, rising to its place, and turns to its direction early on. None when there is nothing to
        /// be seen of it. `lift`: how much higher everything is for a tall player.
        std::optional<Block> At(const Note& n, double t, float distance, float speed, float lift);
        /// Everything on one lane at a moment, into `out`, which is emptied first.
        void All(const Timeline& line, double t, float distance, float speed, std::vector<Block>& out);

        /// In the map itself: where one stands, to the right of the middle.
        float FullX(int i, int count);
        /// How much higher everything is for a tall player, and lower for a small one.
        float Lift(const Begin& b);
        /// The same in the map itself: as far as it really is, from half the jump distance away. What is cut is gone at once; a missed one goes on past them.
        std::optional<Block> Full(const Note& n, double t, float distance, float speed, float lift);
    }
}
