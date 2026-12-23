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

    std::optional<std::pair<Text, uint32_t>> Batch::Head(std::span<const uint8_t> b) {
        if (b.size() < HeadSize || b.size() > MostInBatch || b[0] != 1 || b.size() < HeadSize + b[2]) return {};
        auto id = b.subspan(HeadSize, b[2]);
        Bits v{b.data()};
        if (!IsId(id) || !std::isfinite(v.Get<double>(8)) || v.Get<int32_t>(20) < v.Get<int32_t>(16)) return {};
        return std::pair{TextOf(id), v.Get<uint32_t>(4)};
    }

    std::unique_ptr<const Batch> Batch::Read(std::span<const uint8_t> bytes) {
        auto head = Head(bytes);
        if (!head) return nullptr;
        Bits h{bytes.data()};
        auto b = std::make_unique<Batch>();
        b->runId = std::move(head->first);
        b->seq = head->second;
        b->last = bytes[1] & 1;
        b->at = h.Get<double>(8);
        auto from = h.Get<int32_t>(16);
        b->from = from / 10000.0;
        b->to = h.Get<int32_t>(20) / 10000.0;
        b->fps = h.Get<uint16_t>(24);

        auto whole = true;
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
            // the bytes of one record; a kind we do not know is skipped
            constexpr size_t Sizes[] = {0, 0, 44, 84, 24, 24, 8, 16};
            auto one = kind < std::size(Sizes) ? Sizes[kind] : 0;
            if (!one) continue;
            if (size % one) return nullptr;
            auto n = size / one;
            if (kind == 2) b->poses.reserve(b->poses.size() + n);
            if (kind == 3) b->notes.reserve(b->notes.size() + n);
            if (kind == 4) b->numbers.reserve(b->numbers.size() + n);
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

    size_t Batch::Size() const {
        return sizeof *this + poses.capacity() * sizeof(Pose) + notes.capacity() * sizeof(Note) + numbers.capacity() * sizeof(Core::Numbers) + walls.capacity() * sizeof(Wall)
            + heights.capacity() * sizeof(Height) + pauses.capacity() * sizeof(Pause) + 64;
    }

    std::optional<std::pair<Text, std::span<const uint8_t>>> Unwrap(std::span<const uint8_t> b) {
        if (b.size() < 2 || b[0] != 2 || b.size() < 2u + b[1] || !IsId(b.subspan(2, b[1]))) return {};
        return std::pair{TextOf(b.subspan(2, b[1])), b.subspan(2 + b[1])};
    }

    // ------------------------------------------------------------ how blocks fly

    float RaisedBy(float playerHeight) { return std::clamp((playerHeight - 1.8f) * 0.5f, -0.2f, 0.6f); }

    /// Lanes and layers of maps that place blocks finer than the grid: 1000 is 0, 1500 half a step on.
    static float Step(int n) { return n >= 1000 ? n / 1000.0f - 1 : n <= -1000 ? n / 1000.0f + 1 : static_cast<float>(n); }
    /// Between the three heights of the grid, and on beyond them.
    static float Between(const float (&at)[3], float layer) {
        auto i = layer < 1 ? 0 : 1;
        return at[i] + (at[i + 1] - at[i]) * (layer - static_cast<float>(i));
    }

    Block Fly(const Note& n, const Motion& m, double t, float raised) {
        Block b{.note = n};
        auto done = t >= n.time;
        b.state = !done ? Block::Coming : n.end == Note::Miss ? Block::Missed : Block::Cut;
        b.since = done ? static_cast<float>(t - n.time) : 0;
        // what was cut stays where that was
        auto left = static_cast<float>(n.noteTime - (b.state == Block::Cut ? static_cast<double>(n.time) : t));

        // as in the game: from the height of the floor's rows up to the height they are cut at, which they reach where the player stands
        constexpr float Floor[] = {0.25f, 0.85f, 1.45f}, Top[] = {0.85f, 1.4f, 1.9f};
        auto layer = std::clamp(Step(n.layer), -3.0f, 6.0f);
        auto low = Between(Floor, layer), high = Between(Top, layer) + raised;
        auto half = std::max(m.jumpDistance / 2 / m.speed, 0.05f), part = left / half;
        b.x = (std::clamp(Step(n.lane), -10.0f, 13.0f) - 1.5f) * 0.6f;
        b.y = high - (high - low) * std::min(part * part, 1.0f);
        b.z = left * m.speed;

        constexpr float Ways[] = {180, 0, -90, 90, -135, 135, -45, 45};
        if (n.direction >= 0 && n.direction < 8) b.angle = Ways[n.direction];
        else if (n.direction >= 1000 && n.direction <= 1360) b.angle = static_cast<float>(n.direction - 1000);
        else {
            b.dot = true;
            if (n.direction >= 2000 && n.direction <= 2360) b.angle = static_cast<float>(n.direction - 2000);
        }
        return b;
    }

    // ------------------------------------------------------------ one player

    void Timeline::Add(std::unique_ptr<const Batch> b) {
        next = static_cast<int64_t>(b->seq) + 1;
        if (b->begin) { begin = b->begin; heightBefore = begin->height; }
        if (b->end) end = b->end;
        to = batches.empty() ? b->to : std::max(to, b->to);
        size += b->Size();
        batches.push_back(std::move(b));
    }

    std::unique_ptr<const Batch> Timeline::Drop() {
        if (batches.empty()) return nullptr;
        auto b = std::move(batches.front());
        batches.pop_front();
        size -= b->Size();
        if (!b->numbers.empty()) before = b->numbers.back();
        if (!b->heights.empty()) heightBefore = b->heights.back().height;
        return b;
    }

    /// The first batch that ends after `t`.
    size_t Timeline::Find(double t) const { return std::upper_bound(batches.begin(), batches.end(), t, [](double x, auto& b) { return x < b->to; }) - batches.begin(); }

    static Place Mix(const Place& a, const Place& b, float k) {
        // the short way round
        auto s = a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw < 0 ? -k : k;
        Place p{a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k,
                a.qx * (1 - k) + b.qx * s, a.qy * (1 - k) + b.qy * s, a.qz * (1 - k) + b.qz * s, a.qw * (1 - k) + b.qw * s};
        auto n = std::sqrt(p.qx * p.qx + p.qy * p.qy + p.qz * p.qz + p.qw * p.qw);
        if (n < 1e-4f) { p.qx = p.qy = p.qz = 0; p.qw = 1; }
        else { p.qx /= n; p.qy /= n; p.qz /= n; p.qw /= n; }
        return p;
    }

    bool Timeline::PlacesAt(double t, Places& out) const {
        const Pose *a = nullptr, *b = nullptr;
        auto here = Find(t);
        // the one before and the one after: in this batch or the nearest that has any
        for (auto i = std::min(here + 1, batches.size()); i-- > 0 && !a;)
            for (auto p = batches[i]->poses.rbegin(); p != batches[i]->poses.rend(); ++p) if (p->time <= t) { a = &*p; break; }
        for (auto i = here ? here - 1 : 0; i < batches.size() && !b; i++)
            for (auto& p : batches[i]->poses) if (p.time > t) { b = &p; break; }
        if (!a) a = b;
        if (!b) b = a;
        if (!a) return false;
        auto k = a == b ? 0 : std::clamp(static_cast<float>((t - a->time) / (b->time - a->time)), 0.0f, 1.0f);
        out = {Mix(a->places.head, b->places.head, k), Mix(a->places.left, b->places.left, k), Mix(a->places.right, b->places.right, k)};
        return true;
    }

    Core::Numbers Timeline::NumbersAt(double t) const {
        for (auto i = std::min(Find(t) + 1, batches.size()); i-- > 0;)
            for (auto n = batches[i]->numbers.rbegin(); n != batches[i]->numbers.rend(); ++n) if (n->time <= t) return *n;
        return before;
    }
    float Timeline::HeightAt(double t) const {
        for (auto i = std::min(Find(t) + 1, batches.size()); i-- > 0;)
            for (auto h = batches[i]->heights.rbegin(); h != batches[i]->heights.rend(); ++h) if (h->time <= t) return h->height;
        return heightBefore;
    }

    void Timeline::BlocksAt(double t, float speed, std::vector<Block>& out) const {
        out.clear();
        Motion m;
        if (begin && begin->jumpDistance > 1 && begin->jumpDistance < 200) m.jumpDistance = begin->jumpDistance;
        if (speed > 0) m.speed = speed;
        auto ahead = m.jumpDistance / 2 / m.speed;
        auto raised = RaisedBy(HeightAt(t));
        // what is cut is told when its swing is over, a second later at most; and it may be cut or missed a little off its time
        for (auto i = Find(t - Lasts - 0.5); i < batches.size() && batches[i]->from <= t + ahead + 2; i++)
            for (auto& n : batches[i]->notes) if (n.noteTime - t <= ahead && n.time > t - Lasts) out.push_back(Fly(n, m, t, raised));
    }

    // ------------------------------------------------------------ the clock

    double Playhead::Move(double newest, double end, double now) {
        auto target = newest - Behind;
        if (!at) {
            last = now;
            return *(at = std::min(target, end));
        }
        auto passed = std::max(0.0, now - last) / 1000;
        last = now;
        auto e = target - *at;
        if (e > Jump) {
            at = target;
            off = 0;
        } else if (e < -Jump) {
            // the one ahead stands still, or is gone: what was seen is not shown again
            off = 0;
        } else {
            // the news come in steps of a quarter of a second: only what stays off counts
            off += (e - off) * std::min(1.0, passed / 2);
            at = *at + passed * (1 + std::clamp(off / 10, -Most, Most));
        }
        at = std::min(*at, end);
        return *at;
    }
}
