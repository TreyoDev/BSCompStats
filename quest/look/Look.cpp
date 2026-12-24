#include "Look.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <ctime>

namespace OneFifteen {
    using namespace Core;

    Color Color::Hex(const Text& s) {
        if (s.size() == 7 && s[0] == '#' && s.find_first_not_of("0123456789abcdefABCDEF", 1) == Text::npos) {
            auto n = std::stoul(s.substr(1), nullptr, 16);
            return {(n >> 16) / 255.f, (n >> 8 & 255) / 255.f, (n & 255) / 255.f};
        }
        return {0.53f, 0.53f, 0.53f};
    }
    Text Color::Hex() const {
        auto part = [](float v) { return static_cast<int>(v * 255 + 0.5f) & 255; };
        char s[8];
        std::snprintf(s, sizeof s, "#%02x%02x%02x", part(r), part(g), part(b));
        return s;
    }

    bool Look::Alike(Color a, Color b) {
        struct Lab { double l, a, b; };
        auto lab = [](Color c) -> Lab {
            auto L = [](float v) { return v <= 0.04045f ? v / 12.92 : std::pow((v + 0.055) / 1.055, 2.4); };
            auto F = [](double t) { return t > 0.008856 ? std::pow(t, 1 / 3.0) : 7.787 * t + 16 / 116.0; };
            double r = L(c.r), g = L(c.g), b = L(c.b);
            double x = F((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = F(0.2126 * r + 0.7152 * g + 0.0722 * b), z = F((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
            return {116 * y - 16, 500 * (x - y), 200 * (y - z)};
        };
        auto p = lab(a), q = lab(b);
        return std::sqrt((p.l - q.l) * (p.l - q.l) + (p.a - q.a) * (p.a - q.a) + (p.b - q.b) * (p.b - q.b)) < 40;
    }

    /// The same hue, no more colourful than `most` and no darker than `least`: a name that can be read on black.
    static Color Readable(Color c, float most, float least) {
        auto top = std::max({c.r, c.g, c.b}), low = std::min({c.r, c.g, c.b});
        auto v = std::max(top, least), s = top > 0 ? std::min((top - low) / top, most) : 0;
        auto part = [&](float x) { return top > low ? v * (1 - s * (top - x) / (top - low)) : v; };
        return {part(c.r), part(c.g), part(c.b)};
    }

    Side::Side(Team t, Color c, bool first) : team(std::move(t)), first(first), fill(c), edge(c.To(Look::White, 0.3f)), foot(c.To(Look::Black, 0.45f)), on(c.Light() > 0.55f ? Look::Dark : Look::White),
        name(Readable(c, 0.65f, 0.9f)), line(c.Light() < 0.3f ? c.To(Look::White, 0.12f) : c) {}

    Side Side::Alone(const You& y) {
        Team t;
        t.name = y.teamName.value_or("");
        return {std::move(t), Color::Hex(y.teamColor.value_or("")), true};
    }

    Sides SidesOf(const std::vector<Team>& two) {
        auto a = Color::Hex(two[0].color), b = Color::Hex(two[1].color);
        if (Look::Alike(a, b)) b = Color::Hex(two[1].color2);
        if (Look::Alike(a, b)) b = Color::Hex(a.Light() > 0.6f ? "#4db8ff" : "#f5f5f5");
        return {Side(two[0], a, true), Side(two[1], b, false)};
    }
    const Side* Of(const Sides& sides, const MaybeText& team) {
        for (auto& s : sides) if (team && s.team.id == *team) return &s;
        return nullptr;
    }

    // ------------------------------------------------------------ which screen

    const Match* View::Match() const {
        if (Away()) return page && page->match ? &*page->match : nullptr;
        return state && state->match ? &*state->match : nullptr;
    }
    const Run* View::Run() const {
        if (!Away()) return state && state->run ? &*state->run : nullptr;
        return page && page->match && page->run && page->run->phase != "done" && page->run->phase != "stopped" ? &*page->run : nullptr;
    }
    Text View::Event() const {
        if (Away()) return page && page->tournament ? page->tournament->name : Text();
        return state && state->event ? state->event->name : Text();
    }
    const Core::Manage* View::Manage() const {
        if (!Has("manage")) return nullptr;
        if (Away()) return page && page->match && page->manage ? &*page->manage : nullptr;
        return !busy && state && state->active && state->manage ? &*state->manage : nullptr;
    }
    bool View::Offers(const Text& map) const {
        auto m = Manage();
        return m && std::any_of(m->can.begin(), m->can.end(), [&](auto& c) { return c.mapId == map; });
    }

    Text View::ChosenFor() const { return Away() ? Open::For(page.get()) : Open::For(state.get()); }
    const MatchMap* View::Chosen() const {
        if (!Manage()) return nullptr;
        if (auto own = Map(open.map); own && open.mapFor == ChosenFor() && Offers(own->id) && (!Now() || Now() == own)) return own;
        if (Now()) return nullptr;
        for (auto m : {Match()->turn ? Map(Match()->turn->waitingForMapId) : nullptr, Next()}) if (m && Offers(m->id)) return m;
        return nullptr;
    }
    const MatchMap* View::Play() const {
        if (!Away() || !Match() || busy || Now()) return nullptr;
        auto has = [](const MatchMap* m) { return m && !m->plays.empty() && m->matchMapId; };
        if (auto own = Map(open.map); has(own) && open.mapFor == ChosenFor()) return own;
        auto last = Manage() ? nullptr : Last();
        return has(last) ? last : nullptr;
    }
    const Can* View::Asked() const {
        auto m = Manage();
        if (!open.sure || !m || m->after != open.after) return nullptr;
        for (auto& c : m->can) if (c.action == open.sure->action && c.mapId == open.sure->mapId && c.runId == open.sure->runId) return &c;
        return nullptr;
    }

    Scene View::Scene() const {
        if (open.trust) return Scene::Trust;
        if (open.typed) return Scene::Typing;
        auto s = Story();
        // an organiser needs the maps to press
        return s == Scene::Between && Manage() ? Scene::Pool : s;
    }

    Scene View::Story() const {
        using enum OneFifteen::Scene;
        if (tooOld) return TooOld;
        if (!linked) return askedBy ? Asked : code ? Code : Connecting;
        if (Away()) {
            if (!page) return Opening;
            if (page->page == "home") return Home;
            if (page->page == "tournament" && page->tournament) return Tournament;
            if (!page->match || page->match->teams.size() < 2) return Gone;
            if (open.watching) return Watching;
        } else {
            if (!state) return Connecting;
            if (!state->active) return Other;
        }
        auto m = Match();
        if (!m || m->teams.size() < 2) return NoMatch;
        if (Now()) return steppedOut && !Away() ? Out : Run;
        if (m->state == "COMPLETE") return Over;
        if (New()) return Between;
        if (m->state == "SETUP" || (m->turn && !Map(m->turn->waitingForMapId))) return Pool;
        return Last() || Next() ? Between : Pool;
    }

    bool View::CanSetup() const {
        auto s = Scene();
        return !Away() && !open.sites && (s == Scene::NoMatch || s >= Scene::Out);
    }
    const RunPlayer* View::Readying() const {
        if (Away() || !Has("ready") || Scene() != Scene::Run || !Run()->mine || Run()->phase != "loading") return nullptr;
        for (auto& p : Run()->players) if (p.id == You() && p.state == "loaded" && p.readied) return &p;
        return nullptr;
    }

    bool View::Same(const View& v) const {
        auto site_ = site.has_value() == v.site.has_value() && (!site || (site->name == v.site->name && site->can == v.site->can));
        return !watch && !v.watch && site_ && linked == v.linked && connected == v.connected && steppedOut == v.steppedOut && tooOld == v.tooOld && code == v.code && askedBy == v.askedBy && news == v.news && state == v.state &&
            host == v.host && sites == v.sites && removing == v.removing && busy == v.busy && open == v.open && page == v.page && sound == v.sound && acting == v.acting && actError == v.actError && logs == v.logs && beside == v.beside &&
            updates == v.updates && version == v.version && newest == v.newest && ready == v.ready && updating == v.updating && setup == v.setup;
    }

    const MatchMap* View::Last() const {
        if (auto m = New()) return m;
        const MatchMap* last = nullptr;
        for (auto& m : Match()->maps) if (Done(m) && m.order && (!last || *m.order > *last->order)) last = &m;
        return last;
    }
    const MatchMap* View::Next() const {
        if (auto& t = Match()->turn) if (auto m = Map(t->waitingForMapId); m && !Done(*m)) return m;
        const MatchMap* next = nullptr;
        for (auto& m : Match()->maps) if (!Done(m) && m.order && (!next || *m.order < *next->order)) next = &m;
        return next;
    }

    MaybeText News::Hear(const std::shared_ptr<const State>& s) {
        if (s == seen || !s || !s->match) return {};
        seen = s;
        std::map<Text, MaybeText> now;
        for (auto& m : s->match->maps) now[m.id] = Done(m) ? MaybeText(m.winnerId.value_or("")) : MaybeText();
        auto first = match != s->match->id;
        std::swap(known, now);
        match = s->match->id;
        if (first) return {};
        const MatchMap* news = nullptr;
        for (auto& m : s->match->maps) {
            auto before = now.find(m.id);
            if (known[m.id] && (before == now.end() || before->second != known[m.id]) && (!news || m.order.value_or(0) > news->order.value_or(0))) news = &m;
        }
        return news ? MaybeText(news->id) : MaybeText();
    }

    // ------------------------------------------------------------ words

    Text Words::Difficulty(const MatchMap& m) { return m.difficulty == "ExpertPlus" ? "Expert+" : m.difficulty; }
    Text Words::Length(double seconds) {
        char s[24];
        std::snprintf(s, sizeof s, "%d:%02d", static_cast<int>(seconds) / 60, static_cast<int>(seconds) % 60);
        return s;
    }
    Text Words::Facts(const MatchMap& m) {
        Text all;
        for (auto& s : {Difficulty(m), m.category.value_or(""), Length(m.duration)})
            if (s.find_first_not_of(' ') != Text::npos) all += (all.empty() ? "" : "   ") + s;
        return all;
    }
    Text Words::Percent(double accuracy, const char* sign) {
        char s[24];
        std::snprintf(s, sizeof s, "%.2f", accuracy * 100 + 1e-9);
        return s + Text(sign);
    }

    static Text Time(int64_t at, int64_t now) {
        time_t a = at / 1000, n = now / 1000;
        tm t{}, today{};
        localtime_r(&a, &t);
        localtime_r(&n, &today);
        char s[32];
        std::snprintf(s, sizeof s, "%d:%02d %s", (t.tm_hour + 11) % 12 + 1, t.tm_min, t.tm_hour < 12 ? "AM" : "PM");
        if (t.tm_yday == today.tm_yday && t.tm_year == today.tm_year) return s;
        return Text("JanFebMarAprMayJunJulAugSepOctNovDec").substr(t.tm_mon * 3, 3) + " " + std::to_string(t.tm_mday) + ", " + s;
    }

    Line Words::Status(const View& v, const Sides& sides, int64_t now) {
        auto& m = *v.Match();
        switch (v.Story()) {
            case Scene::Out: return {nullptr, "Waiting for you"};
            case Scene::Run: return {nullptr, Waiting(*v.Run(), v.You())};
            case Scene::Over:
                if (auto w = Of(sides, m.winnerId)) return {w, "won the match"};
                return {nullptr, "Match over"};
            case Scene::Between: {
                auto last = v.Last();
                // where only the pool is on screen, the map has to be named
                if (!last) return {nullptr, v.Scene() == Scene::Pool && v.Next() ? "Next: " + v.Next()->name : "Next"};
                auto which = "map " + (last->order ? std::to_string(*last->order) : "");
                if (auto won = Of(sides, last->winnerId)) return {won, "won " + which};
                return {nullptr, "M" + which.substr(1) + " drawn"};
            }
            default:
                if (m.state == "SETUP") return {nullptr, m.scheduledAt ? "Starts " + Time(*m.scheduledAt, now) : "Not started"};
                if (auto t = m.turn ? Of(sides, m.turn->teamId) : nullptr) return {t, Step(*m.turn)};
                return {};
        }
    }

    Text Words::When(const Card& c, int64_t now, Color& tint) {
        tint = c.live ? Look::Good : c.state == "COMPLETE" ? Look::Muted : Look::Ink;
        if (c.live) return "Live";
        if (c.state == "COMPLETE") return "Over";
        if (c.state != "SETUP") return "Now";
        return c.scheduledAt ? Time(*c.scheduledAt, now) : "Not started";
    }
    Text Words::Matches(const Tournament& t, Color& tint) {
        tint = t.live > 0 ? Look::Good : Look::Muted;
        if (t.live > 0) return std::to_string(t.live) + " live";
        return t.matches == 0 ? "No matches" : t.matches == 1 ? "1 match" : std::to_string(t.matches) + " matches";
    }
    Text Words::Ready(const Run& run) {
        auto all = 0, ready = 0;
        Color c;
        for (auto& p : run.players) if (!p.waived.value_or(false)) { all++; ready += Player(p, c) == "Ready"; }
        return std::to_string(ready) + " of " + std::to_string(all) + " ready";
    }

    Text Words::Waiting(const Run& run, const Text& you) {
        if (run.phase == "playing") return "Playing now";
        // an older server does not say who is no longer waited for, only that nobody is
        if (!run.waitingFor && std::none_of(run.players.begin(), run.players.end(), [](auto& p) { return p.waived.has_value(); })) return "Starting";
        std::vector<const RunPlayer*> late;
        for (auto& p : run.players)
            if (!p.waived.value_or(false) && (!p.online || !(p.state == "ready" || (run.phase == "loading" && p.state == "loaded" && p.readied.value_or(true))))) late.push_back(&p);
        if (late.empty()) return run.phase == "loading" ? "Everyone ready" : "Starting";
        // their own game is still settling: nothing they could do about it
        if (run.phase == "entering" && late.size() == 1 && late[0]->id == you && late[0]->online) return "Getting ready";
        if (late.size() > 2) return "Waiting for " + std::to_string(late.size()) + " players";
        std::stable_partition(late.begin(), late.end(), [&](auto p) { return p->id == you; });
        auto name = [&](auto p) { return p->id == you ? "you" : p->name; };
        return "Waiting for " + name(late[0]) + (late.size() > 1 ? " and " + name(late[1]) : "");
    }

    Text Words::Player(const RunPlayer& p, Color& c) {
        c = Look::Ink;
        if (p.state == "failed") { c = Look::Bad; return "No map"; }
        // done is done, whether the game is still there or not
        if (p.state == "finished") return "Done";
        if (!p.online || p.state == "lost") { c = Look::Warn; return "Offline"; }
        if (p.state == "downloading" && p.percent) return std::to_string(*p.percent) + "%";
        if (p.state == "loaded" && !p.readied.value_or(true)) return "Loaded";
        if (p.state == "loaded" || p.state == "ready") { c = Look::Good; return "Ready"; }
        return p.state == "playing" ? "Playing" : p.state == "left" ? "Left" : "Loading";
    }

    Line Words::Map(const MatchMap& m, const Sides& sides, MaybeText& alone) {
        alone.reset();
        if (auto won = Of(sides, m.winnerId)) { alone = "Won"; return {won, "won"}; }
        if (m.played) return {nullptr, "Drawn"};
        if (m.status == "tiebreaker") return {nullptr, "Tiebreaker"};
        auto by = Of(sides, m.teamId);
        if (by && m.status == "picked") { alone = "Pick"; return {by, "pick"}; }
        if (by && m.status == "banned") { alone = "Ban"; return {by, "ban"}; }
        return {nullptr, m.status == "picked" ? "Pick" : m.status == "banned" ? "Ban" : "Open"};
    }

    std::u32string Words::Letters(std::string_view s) {
        std::u32string all;
        for (size_t i = 0; i < s.size();) {
            auto c = static_cast<uint8_t>(s[i++]);
            auto more = c < 0x80 ? 0 : c >= 0xF0 && c < 0xF5 ? 3 : c >= 0xE0 && c < 0xF0 ? 2 : c >= 0xC2 && c < 0xE0 ? 1 : -1;
            char32_t n = more <= 0 ? c : c & (0x3F >> more);
            for (auto k = 0; k < more; k++) {
                if (i >= s.size() || (static_cast<uint8_t>(s[i]) & 0xC0) != 0x80) { more = -1; break; }
                n = n << 6 | (static_cast<uint8_t>(s[i++]) & 0x3F);
            }
            all += more < 0 || n > 0x10FFFF || (n >= 0xD800 && n < 0xE000) ? U'\uFFFD' : n;
        }
        return all;
    }

    static bool Space(char32_t c) { return (c >= 9 && c <= 13) || c == ' ' || c == 0x85 || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000; }
    /// Signs that are never seen themselves.
    static bool Unseen(char32_t c) {
        return c < 0x20 || (c >= 0x7F && c < 0xA0) || c == 0xAD || (c >= 0x600 && c <= 0x605) || c == 0x61C || c == 0x6DD || c == 0x70F || c == 0x8E2 || c == 0x180E || (c >= 0x200B && c <= 0x200F) ||
            (c >= 0x202A && c <= 0x202E) || (c >= 0x2060 && c <= 0x206F) || c == 0xFEFF || (c >= 0xFFF9 && c <= 0xFFFB);
    }
    static void Put(Text& to, char32_t c) {
        if (c < 0x80) to += static_cast<char>(c);
        else if (c < 0x800) { to += static_cast<char>(0xC0 | c >> 6); to += static_cast<char>(0x80 | (c & 0x3F)); }
        else if (c >= 0x10000) { to += static_cast<char>(0xF0 | c >> 18); to += static_cast<char>(0x80 | (c >> 12 & 0x3F)); to += static_cast<char>(0x80 | (c >> 6 & 0x3F)); to += static_cast<char>(0x80 | (c & 0x3F)); }
        else { to += static_cast<char>(0xE0 | c >> 12); to += static_cast<char>(0x80 | (c >> 6 & 0x3F)); to += static_cast<char>(0x80 | (c & 0x3F)); }
    }

    Text Words::Clean(const Text& s, const std::function<bool(char16_t)>& has) {
        Text t;
        // two spaces with nothing left between them become one
        auto gap = false, any = false;
        for (auto c : Letters(s)) {
            if (Space(c)) {
                if (!(gap && !t.empty() && t.back() == ' ')) t += ' ';
                gap = false;
                continue;
            }
            any = true;
            if (c >= 0x1D400 && c < 0x1D6A4) t += "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[(c - 0x1D400) % 52];
            else if (c >= 0x1D7CE && c < 0x1D800) t += static_cast<char>('0' + (c - 0x1D7CE) % 10);
            else if (c < 0x10000 && !Unseen(c) && has(static_cast<char16_t>(c))) { Put(t, c); gap = false; }
            else gap = true;
        }
        auto from = t.find_first_not_of(' ');
        if (from == Text::npos) return any ? "?" : "";
        return t.substr(from, t.find_last_not_of(' ') - from + 1);
    }
    Text Words::Initial(const Text& name, const std::function<bool(char16_t)>& has) {
        Text one;
        for (auto c : Letters(Clean(name, has))) {
            if (c >= 'a' && c <= 'z') c -= 32;
            if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 0xC0 && !(c >= 0x2000 && c < 0x3040))) { Put(one, c); break; }
        }
        return one;
    }
    Text Words::Upper(const Text& s) {
        Text t;
        for (auto c : Letters(s)) {
            auto odd = (c >= 0x100 && c <= 0x137 && c != 0x131) || (c >= 0x14A && c <= 0x177), even = (c >= 0x139 && c <= 0x148) || (c >= 0x179 && c <= 0x17E);
            if ((c >= 'a' && c <= 'z') || (c >= 0xE0 && c <= 0xFE && c != 0xF7) || (c >= 0x3B1 && c <= 0x3C9 && c != 0x3C2) || (c >= 0x430 && c <= 0x44F)) c -= 32;
            else if (c >= 0x450 && c <= 0x45F) c -= 80;
            else if ((odd && c % 2 == 1) || (even && c % 2 == 0)) c--;
            Put(t, c);
        }
        return t;
    }
}
