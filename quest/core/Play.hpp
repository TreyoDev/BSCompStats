#pragma once
#include <functional>
#include <memory>
#include <mutex>

#include "Clock.hpp"
#include "Messages.hpp"
#include "Net.hpp"
#include "Worker.hpp"

namespace OneFifteen::Core {
    /// Metres and a rotation (x y z w), in Unity's axes, relative to the player's own origin.
    struct Place { float x = 0, y = 0, z = 0, qx = 0, qy = 0, qz = 0, qw = 1; };
    struct Places { Place head, left, right; };

    /// What became of one note. `cut` holds, in this order: saber speed, saber direction (3), time deviation, direction deviation,
    /// cut point (3), cut normal (3), distance to centre, angle, rating before, rating after.
    struct Note {
        enum End : uint8_t { Good, Bad, Miss, Bomb };
        float time = 0, noteTime = 0;
        End end = Miss;
        int8_t color = 0;
        int16_t lane = 0, layer = 0, direction = 0;
        int8_t scoring = 0;
        uint8_t gameplay = 0, saber = 0;
        bool speedOk = false, directionOk = false, saberOk = false, tooSoon = false;
        float cut[16] = {};
    };
    struct Numbers {
        float time = 0;
        uint32_t score = 0, maxSoFar = 0;
        uint16_t combo = 0, misses = 0;
        float energy = 0, progress = 0;
        uint8_t multiplier = 1;
        bool failed = false;
        bool SameAs(const Numbers& o) const;
    };
    struct Wall { float time = 0, wallTime = 0, duration = 0; int16_t lane = 0, layer = 0, width = 0, height = 0; float energy = 0; };
    struct Height { float time = 0, height = 0; };
    struct Pause { double at = 0; float time = 0; bool paused = false; };

    /// What the song was begun with.
    struct Begin {
        Text runId;
        Mod mod;
        Text hash, difficulty, mode;
        std::vector<Text> modifiers;
        int64_t startedAt = 0;
        bool leftHanded = false;
        float height = 0, jumpDistance = 0;
        Text environment;
        /// The player's own sabers ("#rrggbb"), or none where the map's are used.
        std::optional<std::pair<Text, Text>> colors;
        // for the replay file only
        Text playerId, playerName, platform, tracking, headset, controller, songName, mapper;
    };
    struct Ending { Text end; int shownScore = 0; bool failed = false; float songTime = 0; };

    /// The live picture of the newest run, whole, until the server has it. Any thread.
    class Picture {
        mutable std::mutex gate;
        Text run;
        std::vector<std::shared_ptr<const Net::Bytes>> batches;
        double overAt = 0;

    public:
        void Start(const Text& runId);
        void Add(const Text& runId, Net::Bytes batch, bool last);
        /// Null: there is none (yet).
        std::shared_ptr<const Net::Bytes> At(const Text& runId, int64_t seq) const;
        /// The server has everything before `next`.
        void Have(const Text& runId, int64_t next);
        /// Lets go of a picture nobody asked for in two minutes.
        void Tidy();
    };

    /// Takes down what happens in a song. Everything here is called on the game's thread and only copies numbers into room that is
    /// already there; what becomes of them is made on the worker.
    class Recorder {
    public:
        static constexpr int64_t MostBytes = 8 << 20;
        Recorder(Worker& worker, Picture& picture, const Clock& clock, std::function<void()> batchMade, std::function<void(const Text&, Net::Bytes)> replayMade);
        ~Recorder();

        void Start(Begin begin);
        /// Once for every frame. Without places while the song stands still.
        void Drawn(float songTime, float fps, const Places* places, double now = Clock::Local());
        void Add(const Note& n);
        /// Only taken down when something changed.
        void Add(const Numbers& n);
        void Add(const Wall& w);
        /// Automatic height drifts all the time: a millimetre is worth telling.
        void Add(const Height& h);
        void Add(const Pause& p);
        void Stop(Ending ending);
        /// Without an ending there is nothing to keep: only for a song nobody could finish taking down.
        void Drop();
        bool Running() const { return running; }

        struct Chunk;
        struct Made;

    private:
        void Close(std::optional<Ending> ending = {});
        void Room(size_t bytes);

        Worker& worker;
        const Clock& clock;
        std::shared_ptr<Made> made;
        std::unique_ptr<Chunk> now;
        bool running = false;
        float songTime = 0;
        double closedAt = 0;
        int64_t lastPose = INT64_MIN;
        Numbers last;
        bool anyNumbers = false;
        float lastHeight = -1;

        friend struct Made;
    };
}
