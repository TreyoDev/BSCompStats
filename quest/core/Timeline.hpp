#pragma once
#include <deque>
#include <span>

#include "Play.hpp"

namespace OneFifteen::Core {
    struct Pose { float time = 0; Places places; };

    /// One piece of somebody's live picture, read: what Play.cpp writes. PROTOCOL.md, "The bytes".
    struct Batch {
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
        static std::unique_ptr<const Batch> Read(std::span<const uint8_t> bytes);
        /// Only which run's it is and its number.
        static std::optional<std::pair<Text, uint32_t>> Head(std::span<const uint8_t> bytes);
        /// Roughly the memory it takes.
        size_t Size() const;
    };
    /// A batch as a viewer gets it: whose it is, and the batch.
    std::optional<std::pair<Text, std::span<const uint8_t>>> Unwrap(std::span<const uint8_t> bytes);

    /// How a map's blocks come. What is not known is as usual.
    struct Motion { float jumpDistance = 18, speed = 16; };

    /// A block at a moment, in metres in front of the player's own origin, as the game moves it.
    struct Block {
        enum State : uint8_t { Coming, Cut, Missed };
        Note note;
        State state = Coming;
        float x = 0, y = 0, z = 0;
        /// Which way its arrow points, in degrees around z: 0 is down. Dots have one too when the map turns them.
        float angle = 0;
        /// Seconds since it was cut or missed.
        float since = 0;
        /// The arrow is a dot.
        bool dot = false;
    };
    /// Where a block is at song time `t`. `raised`: how much higher blocks fly for this player (RaisedBy).
    Block Fly(const Note& note, const Motion& motion, double t, float raised = 0);
    float RaisedBy(float playerHeight);

    /// What one player did, as far as it has come. Any song time in it can be asked for. For one thread at a time.
    class Timeline {
        std::deque<std::unique_ptr<const Batch>> batches;
        std::optional<Core::Begin> begin;
        MaybeText end;
        // what was so where the oldest that is still here begins
        Core::Numbers before;
        float heightBefore = 0;
        int64_t next = 0;
        size_t size = 0;
        double to = 0;

        size_t Find(double t) const;

    public:
        /// How long a cut or a missed block can still be asked for, in seconds.
        static constexpr double Lasts = 0.5;

        Timeline() = default;
        Timeline(Timeline&&) = default;
        Timeline& operator=(Timeline&&) = default;

        void Add(std::unique_ptr<const Batch> b);
        /// One that could not be read: the picture goes on after it.
        void Skip() { next++; }
        /// Takes the oldest out.
        std::unique_ptr<const Batch> Drop();

        /// The first batch that is not here.
        int64_t Next() const { return next; }
        bool Any() const { return !batches.empty(); }
        /// Up to where it is known.
        double To() const { return to; }
        /// The song time where the oldest that is still here ends.
        double Oldest() const { return batches.empty() ? 0 : batches.front()->to; }
        size_t Count() const { return batches.size(); }
        size_t Size() const { return size; }
        /// Nothing comes after To().
        const MaybeText& End() const { return end; }
        const std::optional<Core::Begin>& Begin() const { return begin; }

        /// False: nothing is known of where they were.
        bool PlacesAt(double t, Places& out) const;
        Core::Numbers NumbersAt(double t) const;
        float HeightAt(double t) const;
        /// Every block that is to be seen at `t`, into `out` (which is emptied first).
        void BlocksAt(double t, float speed, std::vector<Block>& out) const;
    };

    /// The song time that is shown, the same for all players: ten seconds behind the newest, evenly.
    class Playhead {
        std::optional<double> at;
        double last = 0, off = 0;

    public:
        static constexpr double Behind = 10, Jump = 3, Most = 0.03;
        /// `newest`: how far the song is, `end`: up to where anything is known, `now` in milliseconds.
        double Move(double newest, double end, double now);
        const std::optional<double>& At() const { return at; }
    };
}
