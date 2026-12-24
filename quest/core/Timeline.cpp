#include "Timeline.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace OneFifteen::Core {
    namespace {
        constexpr size_t MostInBatch = 16384, HeadSize = 28;

        /// Copies numbers out. Whoever uses it has made sure that they are there.
        struct Bits {
            const uint8_t* at;
            template <class T> T Get(size_t o) const { T v; std::memcpy(&v, at + o, sizeof v); return v; }
            float Time(size_t o) const { return static_cast<float>(Get<int32_t>(o) / 10000.0); }
            Core::Place Place(size_t o) const {
                auto n = [&](int i) { return static_cast<float>(Get<int16_t>(o + i * 2)); };
                return {n(0) / 4000, n(1) / 4000, n(2) / 4000, n(3) / 32767, n(4) / 32767, n(5) / 32767, n(6) / 32767};
            }
        };

        bool IsId(std::span<const uint8_t> b) { return !b.empty() && b.size() <= 64 && std::all_of(b.begin(), b.end(), [](auto c) { return c > 32 && c < 127; }); }
        Text TextOf(std::span<const uint8_t> b) { return {reinterpret_cast<const char*>(b.data()), b.size()}; }
        bool IsHex(std::string_view s, size_t size) { return s.size() == size && s.find_first_not_of("0123456789abcdef") == std::string_view::npos; }
        bool IsColor(const Text& s) { return s.size() == 7 && s[0] == '#' && IsHex(std::string_view(s).substr(1), 6); }

        std::optional<Core::Begin> ReadBegin(std::span<const uint8_t> json) {
            rapidjson::Document d;
            if (!Parse(d, TextOf(json))) return {};
            Read r(&d);
            auto m = r["mod"];
            for (auto t : {m["version"], m["platform"], m["gameVersion"], r["hash"], r["difficulty"], r["mode"], r["environment"]}) if (!t.OptText()) return {};
            for (auto n : {r["startedAt"], r["height"], r["jumpDistance"]}) if (!n.OptNumber()) return {};
            if (!r["leftHanded"].OptYes() || !IsHex(r["hash"].Text(), 40)) return {};
            Core::Begin b;
            b.mod = {m["version"].Text(), m["platform"].Text(), m["gameVersion"].Text()};
            b.hash = r["hash"].Text();
            b.difficulty = r["difficulty"].Text();
            b.mode = r["mode"].Text();
            b.modifiers = r["modifiers"].Texts();
            b.startedAt = r["startedAt"].Whole();
            b.leftHanded = r["leftHanded"].Yes();
            b.height = static_cast<float>(r["height"].Number());
            b.jumpDistance = static_cast<float>(r["jumpDistance"].Number());
            b.environment = r["environment"].Text();
            if (auto c = r["colors"]) {
                b.colors = {c["left"].Text(), c["right"].Text()};
                if (!IsColor(b.colors->first) || !IsColor(b.colors->second)) return {};
            }
            return std::isfinite(b.height) && std::isfinite(b.jumpDistance) ? std::optional(b) : std::nullopt;
        }
    }

    // ------------------------------------------------------------ a batch

    std::unique_ptr<Piece> Piece::Head(std::span<const uint8_t> b) {
        if (b.size() < HeadSize || b.size() > MostInBatch || b[0] != 1 || b.size() < HeadSize + b[2]) return nullptr;
        auto id = b.subspan(HeadSize, b[2]);
        Bits v{b.data()};
        if (!IsId(id) || !std::isfinite(v.Get<double>(8)) || v.Get<int32_t>(20) < v.Get<int32_t>(16) || v.Get<int32_t>(4) < 0) return nullptr;
        auto p = std::make_unique<Piece>();
        p->runId = TextOf(id);
        p->seq = v.Get<uint32_t>(4);
        p->last = b[1] & 1;
        p->at = v.Get<double>(8);
        p->from = v.Get<int32_t>(16) / 10000.0;
        p->to = v.Get<int32_t>(20) / 10000.0;
        p->fps = v.Get<uint16_t>(24);
        return p;
    }

    std::unique_ptr<const Piece> Piece::Read(std::span<const uint8_t> bytes) {
        auto b = Head(bytes);
        if (!b) return nullptr;
        Bits h{bytes.data()};
        auto from = h.Get<int32_t>(16);

        auto whole = true;
        auto kinds = 0u;
        auto real = [&](const Bits& v, size_t o) {
            auto f = v.Get<float>(o);
            whole &= std::isfinite(f);
            return f;
        };
        for (size_t at = HeadSize + bytes[2]; at < bytes.size();) {
            if (at + 3 > bytes.size()) return nullptr;
            auto kind = bytes[at];
            size_t size = h.Get<uint16_t>(at + 1);
            at += 3;
            if (at + size > bytes.size()) return nullptr;
            auto section = bytes.subspan(at, size);
            at += size;
            if (kind < 1 || kind > 8) continue;
            if (kinds & 1u << kind) return nullptr;
            kinds |= 1u << kind;
            if (kind == 1) {
                if (!(b->begin = ReadBegin(section))) return nullptr;
                continue;
            }
            if (kind == 8) {
                rapidjson::Document d;
                if (!Parse(d, TextOf(section))) return nullptr;
                b->end = Core::Read(&d)["end"].OptText();
                auto known = false;
                for (auto e : {"clear", "fail", "quit", "stopped", "full"}) known |= b->end == e;
                if (!known) return nullptr;
                continue;
            }
            // the bytes of one record
            constexpr size_t Sizes[] = {0, 0, 44, 84, 24, 24, 8, 16};
            auto one = Sizes[kind];
            if (size % one) return nullptr;
            auto n = size / one;
            if (kind == 2) b->poses.reserve(n);
            if (kind == 3) b->notes.reserve(n);
            if (kind == 4) b->numbers.reserve(n);
            for (size_t i = 0; i < n; i++) {
                Bits v{section.data() + i * one};
                if (kind == 2) b->poses.push_back({static_cast<float>((static_cast<double>(from) + v.Get<uint16_t>(0)) / 10000), {v.Place(2), v.Place(16), v.Place(30)}});
                else if (kind == 3) {
                    Note o;
                    o.time = v.Time(0);
                    o.noteTime = real(v, 4);
                    if (v.at[8] > Note::Bomb) return nullptr;
                    o.end = static_cast<Note::End>(v.at[8]);
                    o.color = v.Get<int8_t>(9);
                    o.lane = v.Get<int16_t>(10);
                    o.layer = v.Get<int16_t>(12);
                    o.direction = v.Get<int16_t>(14);
                    o.scoring = v.Get<int8_t>(16);
                    o.gameplay = v.at[17];
                    if (o.end == Note::Good || o.end == Note::Bad) {
                        o.saber = v.at[18];
                        auto ok = v.at[19];
                        o.speedOk = ok & 1; o.directionOk = ok & 2; o.saberOk = ok & 4; o.tooSoon = ok & 8;
                        for (int k = 0; k < 16; k++) o.cut[k] = real(v, 20 + k * 4);
                    }
                    b->notes.push_back(o);
                } else if (kind == 4)
                    b->numbers.push_back({v.Time(0), v.Get<uint32_t>(4), v.Get<uint32_t>(8), v.Get<uint16_t>(12), v.Get<uint16_t>(14), v.Get<uint16_t>(16) / 65535.0f, v.at[19] / 255.0f, v.at[18], (v.at[20] & 1) == 1});
                else if (kind == 5) b->walls.push_back({v.Time(0), real(v, 4), real(v, 8), v.Get<int16_t>(12), v.Get<int16_t>(14), v.Get<int16_t>(16), v.Get<int16_t>(18), real(v, 20)});
                else if (kind == 6) b->heights.push_back({v.Time(0), real(v, 4)});
                else {
                    b->pauses.push_back({v.Get<double>(0), v.Time(8), v.at[12] == 1});
                    whole &= std::isfinite(b->pauses.back().at);
                }
            }
        }
        if (!whole || (b->seq == 0) != b->begin.has_value() || b->last != b->end.has_value()) return nullptr;
        return b;
    }

    std::vector<std::unique_ptr<const Piece>> Piece::All(std::span<const uint8_t> b) {
        std::vector<std::unique_ptr<const Piece>> all;
        for (size_t at = 0; at < b.size();) {
            if (b.size() - at < 4) return {};
            auto n = Bits{b.data() + at}.Get<int32_t>(0);
            at += 4;
            if (n <= 0 || static_cast<size_t>(n) > b.size() - at) return {};
            auto p = Read(b.subspan(at, static_cast<size_t>(n)));
            if (!p || p->seq != all.size()) return {};
            all.push_back(std::move(p));
            at += static_cast<size_t>(n);
        }
        return all;
    }

    size_t Piece::Size() const {
        return sizeof *this + poses.capacity() * sizeof(Pose) + notes.capacity() * sizeof(Note) + numbers.capacity() * sizeof(Core::Numbers) + walls.capacity() * sizeof(Wall)
            + heights.capacity() * sizeof(Height) + pauses.capacity() * sizeof(Pause) + 64;
    }

    std::optional<std::pair<Text, std::span<const uint8_t>>> Unwrap(std::span<const uint8_t> b) {
        if (b.size() < 2 || b[0] != 2 || b.size() < 2u + b[1] || !IsId(b.subspan(2, b[1]))) return {};
        return std::pair{TextOf(b.subspan(2, b[1])), b.subspan(2 + b[1])};
    }

    // ------------------------------------------------------------ one player

    void Timeline::Add(std::unique_ptr<const Piece> p, double now) {
        next = static_cast<int64_t>(p->seq) + 1;
        ended |= p->last;
        if (p->begin) start = p->begin;
        if (!any) from = p->from;
        to = pieces.empty() ? p->to : std::max(to, p->to);
        any = true;
        at = p->at;
        came = now;
        size += p->Size();
        pieces.push_back(std::move(p));
    }

    std::unique_ptr<const Piece> Timeline::Drop() {
        if (pieces.size() < 2) return nullptr;
        auto p = std::move(pieces.front());
        pieces.pop_front();
        size -= p->Size();
        if (!p->poses.empty()) posedBefore = p->poses.back();
        if (!p->numbers.empty()) before = p->numbers.back();
        return p;
    }

    /// The piece this moment is in: the last one that begins before it, or the first there is.
    size_t Timeline::Find(double t) const {
        auto i = std::upper_bound(pieces.begin(), pieces.end(), t, [](double x, auto& p) { return x < p->from; }) - pieces.begin();
        return i ? i - 1 : 0;
    }

    static Place Between(const Place& a, const Place& b, float t) {
        // the two are 1/60 s apart: straight between them is as good as round. The shorter way, as a turn has two names
        auto s = a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw < 0 ? -t : t;
        Place o{a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t,
                a.qx * (1 - t) + b.qx * s, a.qy * (1 - t) + b.qy * s, a.qz * (1 - t) + b.qz * s, a.qw * (1 - t) + b.qw * s};
        auto l = std::sqrt(o.qx * o.qx + o.qy * o.qy + o.qz * o.qz + o.qw * o.qw);
        if (l < 1e-4f) { o.qx = a.qx; o.qy = a.qy; o.qz = a.qz; o.qw = a.qw; }
        else { o.qx /= l; o.qy /= l; o.qz /= l; o.qw /= l; }
        return o;
    }

    bool Timeline::PoseAt(double t, Places& out) const {
        // longer than this between two poses and nothing is made up between them: the game stood still, or there is a hole
        constexpr double Gap = 0.25;
        if (pieces.empty()) return false;
        auto here = Find(t);
        const Pose *a = nullptr, *b = nullptr;
        // the last pose at or before t. (A long pause is a long way back, but then it is the same every frame and quick enough)
        for (auto i = here + 1; i-- > 0 && !a;) {
            auto& p = pieces[i]->poses;
            if (auto x = std::upper_bound(p.begin(), p.end(), t, [](double x, auto& p) { return x < p.time; }); x != p.begin()) a = &*(x - 1);
        }
        if (!a && posedBefore) a = &*posedBefore;
        // the one after it, a piece or two on if need be
        for (auto i = here; i < pieces.size() && i < here + 3 && !b; i++) {
            auto& p = pieces[i]->poses;
            if (auto x = std::upper_bound(p.begin(), p.end(), t, [](double x, auto& p) { return x < p.time; }); x != p.end()) b = &*x;
        }
        if (!a && !b) return false;
        if (!a) out = b->places;
        else if (!b || b->time - a->time > Gap || b->time <= a->time) out = a->places;
        else {
            auto part = std::clamp(static_cast<float>((t - a->time) / (b->time - a->time)), 0.0f, 1.0f);
            out = {Between(a->places.head, b->places.head, part), Between(a->places.left, b->places.left, part), Between(a->places.right, b->places.right, part)};
        }
        return true;
    }

    std::optional<Core::Numbers> Timeline::NumbersAt(double t) const {
        if (pieces.empty()) return {};
        for (auto i = Find(t) + 1; i-- > 0;)
            for (auto n = pieces[i]->numbers.rbegin(); n != pieces[i]->numbers.rend(); ++n) if (n->time <= t) return *n;
        return before;
    }

    // ------------------------------------------------------------ the clock

    void PictureClock::Frame(double now, double server, std::span<const Reach> players, double behind) {
        constexpr double Jump = 3, Most = 0.03;
        // off by more than the first: put right, until it is off by less than the second
        constexpr double Off = 0.15, Right = 0.02;

        auto step = was ? std::max(0.0, now - *was) / 1000 : 0;
        was = now;
        rate = 0;
        if (players.empty()) return;
        if (!waitedFrom) waitedFrom = now;
        if (!started && now - *waitedFrom > 20000) byArrival = true;
        std::optional<double> newest;
        auto end = players[0].to, first = players[0].from;
        auto fresh = false;
        for (auto& p : players) {
            end = std::max(end, p.to);
            first = std::min(first, p.from);
            if (!p.playing) continue;
            // The game wrote down when it closed the batch: from that the song's time now is known, however unevenly batches come and however
            // long the line was gone. Somebody's clock is wrong if that never gets near: then by when they came.
            auto age = std::max(0.0, byArrival ? now - p.came : server - p.at) / 1000;
            // near enough to now, or nothing more is coming
            if (age < 2 || now - p.came > 1500) fresh = true;
            newest = std::max(newest.value_or(p.to + age), p.to + age);
        }
        if (!started) {
            // the song so far is still coming in, all at once
            if (newest && !fresh) return;
            started = true;
            time = newest ? std::min(*newest - behind, end) : first;
            return;
        }

        if (newest) {
            auto off = *newest - behind - *time;
            // Stood at the end of what there was, and now it goes on: wait until there is as much again and nothing is shown twice.
            // Further back than that is somebody else's song, begun later.
            if (off < -behind - 1 || off > Jump) {
                time = std::min(*newest - behind, end);
                putting = holding = over = false;
                return;
            }
            if (off < -Jump) holding = true;
            if (off >= 0) holding = false;
            if (holding) return;
            putting = std::abs(off) > (putting ? Right : Off);
            rate = putting ? 1 + std::clamp(off / 10, -Most, Most) : 1;
        } else rate = 1;  // nobody plays any more: the rest is shown as it is
        *time += step * rate;
        over = !newest && *time >= end;
        if (*time >= end) { time = end; rate = 0; }
    }

    // ------------------------------------------------------------ the stage

    namespace Lane {
        // where a block is at its own time: in front of the player. The rows as it starts and at its highest
        static constexpr float Hit = 0.65f, Row[] = {0.25f, 0.85f, 1.45f}, Top[] = {0.85f, 1.4f, 1.9f};

        Seat At(int i, int count) {
            constexpr float Away = 2.85f, Apart = 0.66f;
            auto a = (static_cast<float>(i) - static_cast<float>(count - 1) / 2) * Apart / Away;
            return {std::sin(a) * Away, 1.42f, std::cos(a) * Away, a * 180 / static_cast<float>(M_PI), 8};
        }

        std::optional<float> Turn(int direction) {
            constexpr float Turns[] = {180, 0, -90, 90, -135, 135, -45, 45};
            return direction >= 0 && direction < 8 ? std::optional(Turns[direction]) : std::nullopt;
        }

        std::optional<Block> At(const Note& n, double t, float distance, float speed, float lift) {
            constexpr double Flash = 0.12, Fade = 0.3;
            Block b;
            auto bomb = n.color < 0 || n.end == Note::Bomb, missed = n.end == Note::Miss;
            auto gone = t - n.time;
            auto done = gone >= 0;
            if (done && gone >= (missed ? Fade : Flash)) return {};
            // cut: it stays where it was then, for as long as the flash
            auto ahead = n.noteTime - (done && !missed ? static_cast<double>(n.time) : t);
            auto half = distance / 2 / speed;
            if (ahead > half) return {};
            b.z = Hit + static_cast<float>(ahead * speed);
            // a missed one slows down: at its own speed it would be in the viewer's face
            if (done && missed) b.z = Hit + static_cast<float>((n.noteTime - static_cast<double>(n.time) - gone * 0.3) * speed);
            if (b.z > Far) return {};
            auto layer = std::clamp<int>(n.layer, 0, 2);
            // a curve through its highest point at its own time; from its own row, as which of two in one column starts lower is not told
            auto u = static_cast<float>(ahead / half);
            b.y = Top[layer] + lift - (Top[layer] + lift - Row[layer]) * u * u;
            b.x = (static_cast<float>(std::clamp<int>(n.lane, -4, 7)) - 1.5f) * Line;
            b.side = n.color == 1;
            b.faded = done && missed;
            auto turn = Turn(n.direction);
            b.what = bomb ? Block::Bomb : n.gameplay == 3 ? Block::Link : turn ? Block::Arrow : Block::Dot;
            auto early = std::min(1.0f, (1 - u) / 0.4f);
            b.turn = bomb ? 0 : turn.value_or(0) * early * (2 - early);
            // it grows out of nothing at the far end, where the lane is shorter than its way
            b.size = std::min(1.0f, (std::min(Far, Hit + distance / 2) - b.z) / 0.6f + 0.05f);
            if (b.faded) b.size = static_cast<float>(1 - gone / Fade);
            else if (done) {
                b.what = n.end == Note::Good ? Block::Flash : Block::BadFlash;
                b.size = 0.8f * static_cast<float>(1 - gone / Flash);
            }
            return b;
        }

        void All(const Timeline& line, double t, float distance, float speed, std::vector<Block>& out) {
            out.clear();
            if (!(distance >= 2 && distance <= 100)) distance = Distance;
            if (!(speed >= 2 && speed <= 60)) speed = Speed;
            auto& s = line.Start();
            auto lift = s ? Lift(*s) : 0;
            line.Notes(t - 1, t + std::min(distance / 2, Far) / speed, [&](const Note& n) { if (out.size() < MostBlocks) if (auto b = At(n, t, distance, speed, lift)) out.push_back(*b); });
        }

        float FullX(int i, int count) { return (static_cast<float>(i) - static_cast<float>(count - 1) / 2) * Apart; }
        float Lift(const Begin& b) { return b.height <= 0 ? 0 : std::clamp((b.height - 1.8f) / 2, -0.2f, 0.6f); }

        std::optional<Block> Full(const Note& n, double t, float distance, float speed, float lift) {
            auto bomb = n.color < 0 || n.end == Note::Bomb;
            if (t >= n.time && n.end != Note::Miss) return {};
            auto ahead = n.noteTime - t, half = distance / 2.0 / speed;
            if (ahead > half || ahead < -0.6) return {};
            Block b;
            auto layer = std::clamp<int>(n.layer, 0, 2);
            auto u = static_cast<float>(ahead / half);
            b.z = Hit + static_cast<float>(ahead * speed);
            b.y = Top[layer] + lift - (Top[layer] + lift - Row[layer]) * u * u;
            // never in the next lane, wherever a map has it
            b.x = (static_cast<float>(std::clamp<int>(n.lane, 0, 3)) - 1.5f) * Line;
            b.side = n.color == 1;
            auto turn = Turn(n.direction);
            b.what = bomb ? Block::Bomb : n.gameplay == 3 ? Block::Link : turn ? Block::Arrow : Block::Dot;
            auto early = std::min(1.0f, (1 - u) / 0.4f);
            b.turn = bomb ? 0 : turn.value_or(0) * early * (2 - early);
            b.size = std::min(1.0f, (1 - u) / 0.08f + 0.05f);
            return b;
        }
    }
}
