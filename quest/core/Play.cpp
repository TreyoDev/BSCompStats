#include "Play.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstring>

#include "Log.hpp"

static_assert(std::endian::native == std::endian::little, "numbers are written as they are in memory");

namespace OneFifteen::Core {
    using Net::Bytes;
    // sizes of the protocol: see PROTOCOL.md, "The bytes"
    static constexpr size_t PoseSize = 44, NoteSize = 84, NumbersSize = 24, WallSize = 24, HeightSize = 8, PauseSize = 16;
    static constexpr size_t MostInBatch = 16384, Kept = 2000;  // kept free for the header, the sections' heads, begin and end
    static constexpr double BatchMs = 250;

    static int32_t Ticks(double seconds) { return static_cast<int32_t>(std::llround(std::clamp(seconds, -200000.0, 200000.0) * 10000)); }
    static float Real(float f) { return std::isfinite(f) ? f : 0; }

    template <class T> static void Put(Bytes& b, T v) {
        auto at = b.size();
        b.resize(at + sizeof v);
        std::memcpy(b.data() + at, &v, sizeof v);
    }
    static void PutText(Bytes& b, const Text& s) {
        Put(b, static_cast<int32_t>(s.size()));
        b.insert(b.end(), s.begin(), s.end());
    }

    bool Numbers::SameAs(const Numbers& o) const {
        return score == o.score && maxSoFar == o.maxSoFar && combo == o.combo && misses == o.misses && energy == o.energy && progress == o.progress && multiplier == o.multiplier && failed == o.failed;
    }

    // ------------------------------------------------------------ the picture

    void Picture::Start(const Text& runId) {
        std::lock_guard lock(gate);
        run = runId;
        batches.clear();
        overAt = 0;
    }
    void Picture::Add(const Text& runId, Bytes batch, bool last) {
        auto b = std::make_shared<const Bytes>(std::move(batch));
        std::lock_guard lock(gate);
        if (run != runId) return;
        batches.push_back(std::move(b));
        if (last) overAt = Clock::Local();
    }
    std::shared_ptr<const Bytes> Picture::At(const Text& runId, int64_t seq) const {
        std::lock_guard lock(gate);
        return run == runId && seq >= 0 && seq < static_cast<int64_t>(batches.size()) ? batches[seq] : nullptr;
    }
    void Picture::Have(const Text& runId, int64_t next) {
        std::lock_guard lock(gate);
        if (run == runId && overAt && next >= static_cast<int64_t>(batches.size())) { run.clear(); batches.clear(); }
    }
    void Picture::Tidy() {
        std::lock_guard lock(gate);
        if (overAt && Clock::Local() - overAt > 120000) { run.clear(); batches.clear(); overAt = 0; }
    }

    // ------------------------------------------------------------ a quarter of a second

    struct Recorder::Chunk {
        struct Frame { float time; int fps; bool live; Places places; };
        std::vector<Frame> frames;
        std::vector<Note> notes;
        std::vector<Numbers> numbers;
        std::vector<Wall> walls;
        std::vector<Height> heights;
        std::vector<Core::Pause> pauses;
        float from = 0, to = 0;
        double at = 0, began = 0;
        size_t bytes = 0;
        int drawn = 0;
        double lasted = 0;

        Chunk() { frames.reserve(128); notes.reserve(200); numbers.reserve(128); walls.reserve(32); heights.reserve(32); pauses.reserve(8); }
        void Clear() {
            frames.clear(); notes.clear(); numbers.clear(); walls.clear(); heights.clear(); pauses.clear();
            bytes = 0;
            drawn = 0;
        }
    };

    /// Everything that happens on the worker.
    struct Recorder::Made {
        Picture& picture;
        std::function<void()> batchMade;
        std::function<void(const Text&, Bytes)> replayMade;
        std::mutex gate;
        std::vector<std::unique_ptr<Chunk>> spare;

        Begin begin;
        uint32_t seq = 0;
        int64_t total = 0;
        bool full = false;
        Bytes frames, notes, walls, heights, pauses;
        int32_t frameCount = 0, noteCount = 0, wallCount = 0, heightCount = 0, pauseCount = 0;
        double pausedAt = 0;

        Made(Picture& p, std::function<void()> b, std::function<void(const Text&, Bytes)> r) : picture(p), batchMade(std::move(b)), replayMade(std::move(r)) {}

        std::unique_ptr<Chunk> Take() {
            {
                std::lock_guard lock(gate);
                if (!spare.empty()) {
                    auto c = std::move(spare.back());
                    spare.pop_back();
                    return c;
                }
            }
            return std::make_unique<Chunk>();
        }
        void Give(std::unique_ptr<Chunk> c) {
            c->Clear();
            std::lock_guard lock(gate);
            spare.push_back(std::move(c));
        }

        void Start(Begin b) {
            begin = std::move(b);
            seq = 0;
            total = 0;
            full = false;
            for (auto s : {&frames, &notes, &walls, &heights, &pauses}) s->clear();
            frameCount = noteCount = wallCount = heightCount = pauseCount = 0;
            pausedAt = 0;
        }

        // -------------------------------------------------------- live

        static void Section(Bytes& b, uint8_t kind, size_t size) {
            Put(b, kind);
            Put(b, static_cast<uint16_t>(size));
        }
        static int16_t Small(double v, double limit) { return static_cast<int16_t>(std::lround(std::clamp(v, -limit, limit))); }
        static void PutPlace(Bytes& b, const Place& p) {
            for (auto v : {p.x, p.y, p.z}) Put(b, Small(Real(v) * 4000.0, 32767));
            for (auto v : {p.qx, p.qy, p.qz, p.qw}) Put(b, Small(Real(v) * 32767.0, 32767));
        }

        Text BeginJson() const {
            Write w;
            w.Open("mod").Put("version", begin.mod.version).Put("platform", begin.mod.platform).Put("gameVersion", begin.mod.gameVersion).Close();
            w.Put("hash", begin.hash).Put("difficulty", begin.difficulty).Put("mode", begin.mode).Put("modifiers", begin.modifiers).Put("startedAt", begin.startedAt);
            w.Put("leftHanded", begin.leftHanded).Put("height", static_cast<double>(begin.height)).Put("jumpDistance", static_cast<double>(begin.jumpDistance)).Put("environment", begin.environment);
            if (begin.colors) w.Open("colors").Put("left", begin.colors->first).Put("right", begin.colors->second).Close();
            else w.Put("colors", nullptr);
            return w.Done();
        }

        Bytes Batch(const Chunk& c, const Text& end) {
            Bytes b;
            b.reserve(2048);
            auto from = Ticks(c.from), to = std::max(from, Ticks(c.to));
            Put<uint8_t>(b, 1);
            Put<uint8_t>(b, end.empty() ? 0 : 1);
            Put(b, static_cast<uint8_t>(begin.runId.size()));
            Put<uint8_t>(b, 0);
            Put(b, seq);
            Put(b, c.at);
            Put(b, from);
            Put(b, to);
            Put(b, static_cast<uint16_t>(c.lasted > 0 ? std::clamp(std::lround(c.drawn * 1000 / c.lasted), 0L, 65535L) : 0));
            Put<uint16_t>(b, 0);
            b.insert(b.end(), begin.runId.begin(), begin.runId.end());

            if (seq == 0) {
                auto json = BeginJson();
                Section(b, 1, json.size());
                b.insert(b.end(), json.begin(), json.end());
            }
            if (auto n = std::count_if(c.frames.begin(), c.frames.end(), [](auto& f) { return f.live; })) {
                Section(b, 2, n * PoseSize);
                for (auto& f : c.frames) {
                    if (!f.live) continue;
                    Put(b, static_cast<uint16_t>(std::clamp(Ticks(f.time) - from, 0, 65535)));
                    PutPlace(b, f.places.head);
                    PutPlace(b, f.places.left);
                    PutPlace(b, f.places.right);
                }
            }
            if (!c.notes.empty()) Section(b, 3, c.notes.size() * NoteSize);
            for (auto& n : c.notes) {
                auto cut = n.end == Note::Good || n.end == Note::Bad;
                Put(b, Ticks(n.time));
                Put(b, Real(n.noteTime));
                Put(b, static_cast<uint8_t>(n.end));
                Put(b, n.color);
                Put(b, n.lane);
                Put(b, n.layer);
                Put(b, n.direction);
                Put(b, n.scoring);
                Put(b, n.gameplay);
                Put(b, static_cast<uint8_t>(cut ? n.saber : 0));
                Put(b, static_cast<uint8_t>(cut ? n.speedOk | n.directionOk << 1 | n.saberOk << 2 | n.tooSoon << 3 : 0));
                for (auto v : n.cut) Put(b, cut ? Real(v) : 0.0f);
            }
            if (!c.numbers.empty()) Section(b, 4, c.numbers.size() * NumbersSize);
            for (auto& n : c.numbers) {
                Put(b, Ticks(n.time));
                Put(b, n.score);
                Put(b, n.maxSoFar);
                Put(b, n.combo);
                Put(b, n.misses);
                Put(b, static_cast<uint16_t>(std::lround(std::clamp(Real(n.energy), 0.0f, 1.0f) * 65535)));
                Put(b, n.multiplier);
                Put(b, static_cast<uint8_t>(std::lround(std::clamp(Real(n.progress), 0.0f, 1.0f) * 255)));
                Put(b, static_cast<uint8_t>(n.failed));
                b.insert(b.end(), 3, 0);
            }
            if (!c.walls.empty()) Section(b, 5, c.walls.size() * WallSize);
            for (auto& w : c.walls) {
                Put(b, Ticks(w.time));
                Put(b, Real(w.wallTime));
                Put(b, Real(w.duration));
                for (auto v : {w.lane, w.layer, w.width, w.height}) Put(b, v);
                Put(b, Real(w.energy));
            }
            if (!c.heights.empty()) Section(b, 6, c.heights.size() * HeightSize);
            for (auto& h : c.heights) { Put(b, Ticks(h.time)); Put(b, Real(h.height)); }
            if (!c.pauses.empty()) Section(b, 7, c.pauses.size() * PauseSize);
            for (auto& p : c.pauses) {
                Put(b, p.at);
                Put(b, Ticks(p.time));
                Put(b, static_cast<uint8_t>(p.paused));
                b.insert(b.end(), 3, 0);
            }
            if (!end.empty()) {
                auto json = Write().Put("end", end).Done();
                Section(b, 8, json.size());
                b.insert(b.end(), json.begin(), json.end());
            }
            return b;
        }

        // -------------------------------------------------------- the replay file

        static void PutWhole(Bytes& b, const Place& p) { for (auto v : {p.x, p.y, p.z, p.qx, p.qy, p.qz, p.qw}) Put(b, Real(v)); }

        void Keep(const Chunk& c) {
            for (auto& f : c.frames) {
                Put(frames, f.time);
                Put(frames, static_cast<int32_t>(f.fps));
                PutWhole(frames, f.places.head);
                PutWhole(frames, f.places.left);
                PutWhole(frames, f.places.right);
                frameCount++;
            }
            for (auto& n : c.notes) {
                auto bomb = n.end == Note::Bomb;
                Put(notes, static_cast<int32_t>((n.scoring + 2) * 10000 + n.lane * 1000 + n.layer * 100 + (bomb ? 3 : n.color) * 10 + (bomb ? 9 : n.direction)));
                Put(notes, n.time);
                Put(notes, n.noteTime);
                Put(notes, static_cast<int32_t>(n.end));
                noteCount++;
                if (n.end != Note::Good && n.end != Note::Bad) continue;
                for (auto v : {n.speedOk, n.directionOk, n.saberOk, n.tooSoon}) Put(notes, static_cast<uint8_t>(v));
                for (int i = 0; i < 4; i++) Put(notes, Real(n.cut[i]));
                Put(notes, static_cast<int32_t>(n.saber));
                for (int i = 4; i < 16; i++) Put(notes, Real(n.cut[i]));
            }
            for (auto& w : c.walls) {
                Put(walls, static_cast<int32_t>(w.lane * 100 + w.layer * 10 + w.width));
                Put(walls, Real(w.energy));
                Put(walls, w.time);
                Put(walls, w.wallTime);
                wallCount++;
            }
            for (auto& h : c.heights) { Put(heights, h.height); Put(heights, h.time); heightCount++; }
            for (auto& p : c.pauses) {
                if (p.paused) { pausedAt = p.at; continue; }
                if (!pausedAt) continue;
                Put(pauses, static_cast<int64_t>(std::llround((p.at - pausedAt) / 1000)));
                Put(pauses, p.time);
                pauseCount++;
                pausedAt = 0;
            }
        }

        Bytes Replay(const Ending& e) {
            Bytes b;
            b.reserve(1024 + frames.size() + notes.size() + walls.size() + heights.size() + pauses.size());
            Put(b, 0x442D3D69);
            Put<uint8_t>(b, 1);
            Put<uint8_t>(b, 0);
            auto hash = begin.hash;
            for (auto& c : hash) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
            for (auto& s : {begin.mod.version, begin.mod.gameVersion, std::to_string(begin.startedAt / 1000), begin.playerId, begin.playerName, begin.platform,
                            begin.tracking, begin.headset, begin.controller, hash, begin.songName, begin.mapper, begin.difficulty}) PutText(b, s);
            Put(b, static_cast<int32_t>(e.shownScore));
            Text mods;
            for (auto& m : begin.modifiers) if (m != "NF" || e.failed) mods += (mods.empty() ? "" : ",") + m;
            PutText(b, begin.mode);
            PutText(b, begin.environment);
            PutText(b, mods);
            Put(b, Real(begin.jumpDistance));
            Put(b, static_cast<uint8_t>(begin.leftHanded));
            Put(b, Real(begin.height));
            Put(b, 0.0f);
            Put(b, e.end == "clear" ? 0.0f : e.songTime);
            Put(b, 0.0f);
            uint8_t kind = 1;
            for (auto [count, bytes] : {std::pair{frameCount, &frames}, {noteCount, &notes}, {wallCount, &walls}, {heightCount, &heights}, {pauseCount, &pauses}}) {
                Put(b, kind++);
                Put(b, count);
                b.insert(b.end(), bytes->begin(), bytes->end());
            }
            return b;
        }

        void Take(std::unique_ptr<Chunk> c, const std::optional<Ending>& ending) {
            Keep(*c);
            if (!full) {
                auto b = Batch(*c, ending ? ending->end : Text());
                if (!ending && total + static_cast<int64_t>(b.size() + MostInBatch) > MostBytes) {
                    full = true;
                    b = Batch(*c, "full");
                    Log::Warn("The live picture is full; the replay goes on.");
                }
                seq++;
                total += static_cast<int64_t>(b.size());
                picture.Add(begin.runId, std::move(b), ending || full);
                batchMade();
            }
            Give(std::move(c));
            if (ending) {
                replayMade(begin.runId, Replay(*ending));
                // the room goes back: a song's frames are several megabytes
                for (auto s : {&frames, &notes, &walls, &heights, &pauses}) Bytes().swap(*s);
            }
        }
    };

    // ------------------------------------------------------------ on the game's thread

    Recorder::Recorder(Worker& worker, Picture& picture, const Clock& clock, std::function<void()> batchMade, std::function<void(const Text&, Bytes)> replayMade)
        : worker(worker), clock(clock), made(std::make_shared<Made>(picture, std::move(batchMade), std::move(replayMade))) {
        for (int i = 0; i < 4; i++) made->spare.push_back(std::make_unique<Chunk>());
    }
    Recorder::~Recorder() = default;

    void Recorder::Start(Begin begin) {
        // before the server can hear of the song and ask
        made->picture.Start(begin.runId);
        worker.Do([m = made, b = std::move(begin)]() mutable { m->Start(std::move(b)); });
        if (!now) now = made->Take();
        now->Clear();
        running = true;
        songTime = 0;
        lastPose = INT64_MIN;
        anyNumbers = false;
        lastHeight = -1;
        closedAt = 0;
    }

    void Recorder::Close(std::optional<Ending> ending) {
        auto next = ending ? nullptr : made->Take();
        auto local = Clock::Local();
        now->to = std::max(now->from, songTime);
        now->at = local + clock.Ahead();
        now->lasted = local - now->began;
        if (next) { next->from = now->to; next->began = local; }
        closedAt = local;
        // std::function wants something it can copy
        auto given = now.release();
        worker.Do([m = made, given, ending = std::move(ending)] { m->Take(std::unique_ptr<Chunk>(given), ending); });
        now = std::move(next);
    }

    void Recorder::Room(size_t bytes) {
        if (now->bytes + bytes > MostInBatch - Kept) Close();
        now->bytes += bytes;
    }

    void Recorder::Drawn(float time, float fps, const Places* places, double local) {
        if (!running) return;
        if (!closedAt) {
            closedAt = now->began = local;
            now->from = songTime = time;
        }
        // song time never goes back; where the game corrects it by a hair, it stands still here
        songTime = std::max(songTime, time);
        now->drawn++;
        if (places) {
            // a pose says how far after the batch's beginning it is, in 16 bits: a long hang gets a batch of its own
            if (songTime - now->from > 6) Close();
            auto tick = static_cast<int64_t>(std::floor(songTime * 60.0));
            auto live = tick != lastPose;
            lastPose = tick;
            if (live) Room(PoseSize);
            now->frames.push_back({songTime, static_cast<int>(std::lround(std::clamp(fps, 0.0f, 1000.0f))), live, *places});
        }
        if (local - closedAt >= BatchMs) Close();
    }

    void Recorder::Add(const Note& n) { if (running) { Room(NoteSize); now->notes.push_back(n); } }
    void Recorder::Add(const Numbers& n) {
        if (!running || (anyNumbers && last.SameAs(n))) return;
        last = n;
        anyNumbers = true;
        Room(NumbersSize);
        now->numbers.push_back(n);
    }
    void Recorder::Add(const Wall& w) { if (running) { Room(WallSize); now->walls.push_back(w); } }
    void Recorder::Add(const Height& h) {
        if (!running || std::abs(h.height - lastHeight) < 0.001f) return;
        lastHeight = h.height;
        Room(HeightSize);
        now->heights.push_back(h);
    }
    void Recorder::Add(const Core::Pause& p) { if (running) { Room(PauseSize); now->pauses.push_back(p); } }

    void Recorder::Stop(Ending ending) {
        if (!running) return;
        running = false;
        Close(std::move(ending));
    }
    void Recorder::Drop() { running = false; }
}
