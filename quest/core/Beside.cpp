#include "Beside.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>

#include "Log.hpp"

namespace OneFifteen::Core {
    // ------------------------------------------------------------ who is where

    Deciding::Deciding(const Match& match, const Text& mapId) {
        if (!match.scoring) return;
        auto& s = *match.scoring;
        doubleFails = s.doubleFails;
        if (s.mode != "MATCH_POINTS" || !(s.padding > 0) || !(s.slope >= 0) || !(s.perfectPoints > 0)) return;
        padding = s.padding;
        slope = s.slope;
        none = Curve(0);
        // without a perfect accuracy 100% is taken for it: who leads is the same
        auto perfect = 1.0;
        for (auto& m : match.maps) if (m.id == mapId && m.perfectAcc && *m.perfectAcc > 0 && *m.perfectAcc <= 1) perfect = *m.perfectAcc;
        scale = s.perfectPoints / (Curve(perfect) - none);
        points = true;
    }

    int Standing::Rank(std::span<const WatchPlayer> all, size_t i, const Deciding& by) {
        if (all[i].waiting) return 0;
        int rank = 1, others = 0, most = Score(all[i], by);
        for (size_t k = 0; k < all.size(); k++) {
            if (k == i || all[k].waiting) continue;
            others++;
            most = std::max(most, Score(all[k], by));
            if (Score(all[k], by) > Score(all[i], by)) rank++;
        }
        return others && most ? rank : 0;
    }

    Text Standing::Place(int rank) { return rank <= 0 ? "" : rank == 1 ? "1st" : rank == 2 ? "2nd" : rank == 3 ? "3rd" : std::to_string(rank) + "th"; }

    std::optional<int> Standing::Lead(std::span<const WatchPlayer> all, const Text& first, const Text& second, const Deciding& by) {
        double a = 0, b = 0;
        int ofA = 0, ofB = 0;
        for (auto& p : all) {
            if (p.teamId != first && p.teamId != second) continue;
            if (p.waiting) return {};
            auto worth = by.points ? by.Worth(p.failed && !by.doubleFails ? p.accuracy / 2 : p.accuracy) : Score(p, by);
            if (p.teamId == first) { a += worth; ofA++; }
            else { b += worth; ofB++; }
        }
        if (!ofA || !ofB) return {};
        if (!by.points) return static_cast<int>(a - b);
        auto ahead = (a / ofA - b / ofB) * 100;
        if (std::abs(ahead) < 1e-6) return 0;
        auto n = static_cast<int>(std::clamp(std::round(std::abs(ahead)), 1.0, 1e9));
        return ahead < 0 ? -n : n;
    }

    Text Standing::Points(int n) {
        char s[16], *at = s + sizeof s;
        auto rest = static_cast<unsigned>(std::max(0, n));
        for (int i = 0; !i || rest; i++, rest /= 10) {
            if (i && i % 3 == 0) *--at = ',';
            *--at = static_cast<char>('0' + rest % 10);
        }
        return {at, s + sizeof s};
    }

    Text Standing::Ahead(int lead, const Deciding& by) {
        auto n = std::abs(lead);
        if (!by.points) return Points(n);
        char end[] = {'.', static_cast<char>('0' + n / 10 % 10), static_cast<char>('0' + n % 10), ' ', 'p', 't', 's'};
        return Points(n / 100).append(end, sizeof end);
    }

    // ------------------------------------------------------------ the headset

    bool Guard::Slow(double ms) {
        all += ms;
        if (rate <= 0 || all < Begins) return false;
        now += ms;
        frames++;
        if (now < Window) return false;
        got = frames * 1000 / now;
        slow = got < rate * Least ? slow + 1 : 0;
        now = 0;
        frames = 0;
        return slow >= 2;
    }

    void Beside::Began(double hz) {
        begun = true;
        if (auto n = std::min(heldCount, held.size()); !(hz > 0) && n) {
            auto middle = held.begin() + static_cast<ptrdiff_t>(n / 2);
            std::nth_element(held.begin(), middle, held.begin() + static_cast<ptrdiff_t>(n));
            hz = 1000 / std::max(1.0, static_cast<double>(*middle));
        }
        guard = Guard(hz);
    }

    // ------------------------------------------------------------ everybody's scores of one moment

    bool Together::Step(double own, std::span<const double> others) {
        if (std::isnan(own)) return false;
        auto to = Slot(own);
        for (auto o : others) if (o >= own - Patience) to = std::min(to, Slot(o));
        if (to <= at) return false;
        at = to;
        return true;
    }

    void Late::Known(int slot, double ms) {
        if (slot < 0 || of[slot % of.size()] == slot) return;
        of[slot % of.size()] = slot;
        known[slot % known.size()] = ms;
    }
    void Late::Showed(int slot, double ms) {
        if (slot < 0 || of[slot % of.size()] != slot) return;
        tens[static_cast<size_t>(std::clamp((ms - known[slot % known.size()]) / 10, 0.0, static_cast<double>(tens.size() - 1)))]++;
        n++;
    }
    Text Late::Tell() const {
        if (!n) return "never shown";
        auto under = [&](double part) {
            auto sum = 0;
            size_t i = 0;
            while (i < tens.size() - 1 && (sum += tens[i]) < n * part) i++;
            return std::to_string((i + 1) * 10) + " ms";
        };
        return "shown " + std::to_string(n) + " times, half within " + under(0.5) + ", 95 of 100 within " + under(0.95);
    }

    // ------------------------------------------------------------ the others

    Beside::Shown Beside::Next(Shown s) { return s == Shown::Off ? Shown::Scores : s == Shown::Scores ? Shown::Lanes : Shown::Off; }
    Text Beside::Word(Shown s) { return s == Shown::Lanes ? "lanes" : s == Shown::Scores ? "scores" : "off"; }
    Beside::Shown Beside::Of(const Text& word) { return word == "off" ? Shown::Off : word == "lanes" ? Shown::Lanes : Shown::Scores; }

    Timeline Beside::Rehearsal() {
        auto p = std::make_unique<Piece>();
        p->runId = "rehearsal";
        p->to = 2;
        p->begin = Begin{.height = 1.8f, .jumpDistance = 18};
        for (int i = 0; i < 118; i++) {
            Place hand{0.3f, 1 + static_cast<float>(i % 20) * 0.02f, 0.3f};
            p->poses.push_back({static_cast<float>(i) / 60, {{0, 1.7f, 0}, hand, hand}});
        }
        for (int i = 0; i < 24; i++) {
            Note n;
            n.time = n.noteTime = 0.5f + static_cast<float>(i) * 0.05f;
            n.end = i % 8 == 5 ? Note::Miss : i % 8 == 6 ? Note::Bomb : i % 8 == 7 ? Note::Bad : Note::Good;
            n.color = static_cast<int8_t>(i % 8 == 6 ? -1 : i % 2);
            n.gameplay = i % 8 == 4 ? 3 : 0;
            n.lane = static_cast<int16_t>(i % 4);
            n.layer = static_cast<int16_t>(i % 3);
            n.direction = static_cast<int16_t>(i % 9);
            p->notes.push_back(n);
        }
        for (uint32_t i = 0; i < 16; i++)
            p->numbers.push_back({.time = static_cast<float>(i) / 8, .score = 1234567 * i, .maxSoFar = 1534567 * i + 1, .combo = static_cast<uint16_t>(i), .misses = static_cast<uint16_t>(i / 4), .energy = 1, .multiplier = 8});
        Timeline t;
        t.Add(std::move(p), 0);
        return t;
    }

    std::vector<Beside::Spot> Beside::Spots(const std::vector<RunPlayer>& run, const Text& you) {
        auto me = std::find_if(run.begin(), run.end(), [&](auto& p) { return p.id == you; });
        if (me == run.end()) return {};
        std::vector<Spot> spots{{*me, 0}};
        int left = 0, right = 0;
        for (auto& p : run) if (p.id != you && p.teamId == me->teamId && left > -(Lane::Most / 2 - 1)) spots.insert(spots.begin(), {p, --left});
        for (auto& p : run) if (p.teamId != me->teamId && right < Lane::Most / 2) spots.push_back({p, ++right});
        return spots;
    }

    /// Minutes of three players. What was shown is not looked at again.
    static constexpr size_t Room = 4 << 20;

    Beside::Beside(Shown what, std::vector<Spot> s, Text run, std::pair<Text, Text> teams, const Deciding& by, const Text& server, const Text& key, const Text& matchId, std::vector<int> waits)
        : scores(what == Shown::Scores), spots(std::move(s)), run(std::move(run)), teams(std::move(teams)), by(by), rehearsal(Rehearsal()), newest(spots.size(), NAN), playing(spots.size()) {
        for (size_t i = 0; i < spots.size(); i++) {
            auto& w = then.emplace_back();
            w.id = spots[i].who.id;
            w.name = spots[i].who.name;
            w.teamId = spots[i].who.teamId;
            w.waiting = true;
            if (!spots[i].at) me = i;
        }
        watch = std::make_unique<Watch>(server, key, matchId, std::move(waits), Room, scores ? Watch::For::Scores : Watch::For::Lanes);
    }
    Beside::~Beside() { if (scores && begun) Log::Info("Everybody's scores: " + late.Tell()); }

    void Beside::Mine(double time, int score, int most, int misses, bool failed) {
        past.Add(time, score, most, misses, failed);
        if (scores && !Rehearsing()) late.Known(Together::Slot(time), Clock::Local());
    }

    void Beside::Take(const std::optional<double>& t, const std::function<const Timeline*(size_t)>& line) {
        for (size_t i = 0; i < then.size(); i++) {
            auto& o = then[i];
            // the player's own too as they were then, or the places would look wrong: what they have now the game itself says
            if (i == me) {
                o.waiting = !t;
                if (t && !past.At(*t, o)) { o.score = o.misses = 0; o.failed = false; o.accuracy = 0; }
                continue;
            }
            auto l = t ? line(i) : nullptr;
            o.waiting = !l || !l->Any();
            if (!o.waiting) Watch::Say(o, *l, std::min(*t, l->To()));
        }
    }

    void Beside::Say(size_t i, IBeside& to) {
        if (i < then.size()) to.Say(i, Standing::Rank(then, i, by), then[i]);
        else to.Lead(Standing::Lead(then, teams.first, teams.second, by));
    }

    void Beside::Rehearse(IBeside& to) {
        if (!drawn) to.Small(true);
        auto t = static_cast<double>(drawn) / Rehearsed * 1.9;
        Mine(t, drawn * 98765, drawn * 123456, drawn / 9, false);
        Take(t, [this](size_t) { return &rehearsal; });
        Say(static_cast<size_t>(drawn) % (then.size() + 1), to);
        if (!scores) {
            to.Fresh();
            for (size_t i = 0; i < spots.size(); i++) if (i != me) to.Lane(i, &rehearsal, t);
            to.Drawn();
        }
        if (++drawn < Rehearsed) return;
        // and now for real
        past.Clear();
        rehearsal = {};
        Take({}, {});
        for (size_t i = 0; i <= then.size(); i++) Say(i, to);
        to.Small(false);
    }

    /// Everybody's as soon as they are here, and all of the same moment.
    void Beside::Scores(double now, IBeside& to) {
        // (while something is told to it: in the next frame)
        auto look = watch->Try(now);
        if (!look) return;
        auto ours = look.Run() == run;
        std::array<const Past*, Lane::Most> told{};
        for (size_t i = 0; i < spots.size(); i++) {
            auto p = i == me || !ours ? std::nullopt : look.Told(spots[i].who.id);
            told[i] = p ? p->first : nullptr;
            playing[i] = p && p->second;
            newest[i] = playing[i] ? told[i]->Newest() : NAN;
        }
        if (!together.Step(past.Newest(), newest)) return;
        auto end = Together::End(together.At());
        for (size_t i = 0; i < then.size(); i++) {
            if (i == me) then[i].waiting = !past.At(end, then[i]);
            // (one who is not in the run any more stands as they were)
            else if (told[i]) then[i].waiting = !together.Has(told[i]->Newest(), playing[i]) || !told[i]->At(end, then[i]);
        }
        look = {};
        // all of them now: they are of one moment, and there is nothing else to draw
        for (size_t i = 0; i <= then.size(); i++) Say(i, to);
        late.Showed(together.At(), Clock::Local());
    }

    void Beside::Frame(double now, double ms, IBeside& to) {
        if (!watch) return;
        if (!begun) held[heldCount++ % held.size()] = static_cast<float>(ms);
        if (Rehearsing()) return Rehearse(to);
        if (begun && guard.Slow(ms)) {
            char s[160];
            std::snprintf(s, sizeof s, "The headset did not keep up, with %.0f frames a second of %.0f: the others are not shown any more in this song", guard.Got(), guard.Rate());
            Log::Warn(s);
            // its memory goes on its own thread
            watch.reset();
            return to.Hide();
        }
        if (scores) return Scores(now, to);
        // (while something is added to it the last picture is good for another frame)
        if (auto look = watch->Try(now)) {
            auto& t = look.Time();
            auto ours = look.Run() == run;
            auto line = [&](size_t i) { return ours ? look.Of(spots[i].who.id) : nullptr; };
            if (!turn && now >= sayAt) Take(t, std::ref(line));
            to.Fresh();
            for (size_t i = 0; i < spots.size(); i++) {
                if (i == me) continue;
                auto l = t ? line(i) : nullptr;
                if (l && !l->Any()) l = nullptr;
                to.Lane(i, l, l ? std::min(*t, l->To()) : 0);
            }
        } else if (!turn) sayAt = std::max(sayAt, now + 1);
        to.Drawn();
        if (now < sayAt) return;
        // each twice a second
        sayAt = now + 500.0 / static_cast<double>(then.size() + 1);
        Say(turn, to);
        turn = (turn + 1) % (then.size() + 1);
    }
}
