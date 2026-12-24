#include "Around.hpp"

#include <algorithm>

#include "Log.hpp"

namespace OneFifteen::Core {
    Around::Around(Sites& s, std::function<void(const Text&, const MatchMap*)> w, std::function<void()> u) : sites(s), watch(std::move(w)), unwatch(std::move(u)) {
        Take();
        sites.Moved = [this] { Take(); Moved(); Changed(); };
        sites.Removed = [this](const MaybeText& why) { now.note = why; Changed(); };
    }

    void Around::Take() { sites.Session().Closing = [this] { Close(); }; }

    void Around::Close() {
        now = {};
        // a fault of the watcher's does not keep the page open
        try { unwatch(); } catch (const std::exception& e) { Log::Warn("The watching did not end well: " + Text(e.what())); }
        sites.Session().Look({});
        Changed();
    }

    // ------------------------------------------------------------ pages

    void Around::To(const At& at) {
        if (now.watching || !sites.Session().Look(at)) return;
        now.path.push_back({at});
        now.map.reset();
        now.sure.reset();
        Changed();
    }

    bool Around::Back() {
        if (now.trust) now.trust.reset();
        else if (now.typed) { now.typed.reset(); now.note.reset(); }
        else if (now.watching) { now.watching = false; unwatch(); }
        else if (!now.path.empty()) {
            auto n = now.path.size();
            // (not possible any more, so there is no page to go back to)
            if (!sites.Session().Look(n > 1 ? std::optional(now.path[n - 2].at) : std::nullopt)) { Close(); return true; }
            now.path.pop_back();
            now.map.reset();
            now.sure.reset();
        } else return false;
        Changed();
        return true;
    }

    void Around::Scroll(int first) {
        if (now.path.empty()) return;
        now.path.back().first = std::max(0, first);
        Changed();
    }

    bool Around::CanWatch() const {
        auto& s = sites.Session();
        auto& p = s.Page();
        return s.Can("watch") && !s.Busy() && now.Last() && now.Last()->at.page == "match" && p && p->match && p->run && p->run->phase == "playing";
    }
    static const MatchMap* Played(const Page* p, const Text& map) {
        if (p && p->match) for (auto& m : p->match->maps) if (m.id == map && !m.plays.empty() && m.matchMapId) return &m;
        return nullptr;
    }
    bool Around::CanPlay(const Text& map) const {
        auto& s = sites.Session();
        return !s.Busy() && now.Last() && now.Last()->at.page == "match" && Played(s.Page().get(), map);
    }
    void Around::Watch(const MaybeText& past) {
        if (now.watching || !(past ? CanPlay(*past) : CanWatch())) return;
        // (another page may come while it begins)
        auto page = sites.Session().Page();
        // first: it may be over again before it has begun
        now.watching = true;
        now.sure.reset();
        Changed();
        watch(page->match->id, past ? Played(page.get(), *past) : nullptr);
    }
    void Around::Watched() {
        if (!now.watching) return;
        now.watching = false;
        unwatch();
        Changed();
    }

    void Around::Tidy() {
        auto& p = sites.Session().Page();
        if (!now.watching || !p || p->match) return;
        now.watching = false;
        unwatch();
        Changed();
    }

    // ------------------------------------------------------------ organisers, and captains in their own match

    std::shared_ptr<const Manage> Around::Offered() const {
        auto& s = sites.Session();
        if (now.path.empty()) { auto& own = s.State(); return own && own->manage ? std::shared_ptr<const Manage>(own, &*own->manage) : nullptr; }
        auto& p = s.Page();
        return p && p->manage ? std::shared_ptr<const Manage>(p, &*p->manage) : nullptr;
    }

    void Around::Choose(const Text& map) {
        auto& s = sites.Session();
        if (now.path.empty()) {
            auto on = Offered();
            if (s.Acting() || !on) return;
            auto it = std::find_if(on->can.begin(), on->can.end(), [&](auto& c) { return c.mapId == map; });
            if (it == on->can.end()) return;
            now.map = map;
            now.mapFor = Open::For(s.State().get());
            now.sure = *it;
            now.after = on->after;
            return Changed();
        }
        auto on = Open::For(s.Page().get());
        now.map = now.map == map && now.mapFor == on ? MaybeText() : map;
        now.mapFor = on;
        now.sure.reset();
        Changed();
    }

    void Around::Press(const Can& what) {
        auto& s = sites.Session();
        auto on = Offered();
        if (s.Acting() || !on) return;
        // (one that was asked about before another pick or ban is not on screen any more)
        if (what.sure && (now.sure != what || now.after != on->after)) {
            now.sure = what;
            now.after = on->after;
            Changed();
        } else if (what.sure) Yes();
        else {
            auto press = what;
            if (now.sure) { now.sure.reset(); Changed(); }
            s.Act(*on, press);
        }
    }

    void Around::Yes() {
        if (!now.sure) return;
        auto what = *now.sure;
        now.sure.reset();
        Changed();
        // the page may be a newer one than the question. "Take back the last ban?" was about the last one then
        auto on = Offered();
        if (!on || on->after != now.after) return;
        for (auto& c : on->can) if (c.action == what.action && c.mapId == what.mapId && c.runId == what.runId) { sites.Session().Act(*on, c); return; }
    }

    void Around::No() {
        now.sure.reset();
        if (now.path.empty()) now.map.reset();
        now.remove.reset();
        now.trust.reset();
        Changed();
    }

    // ------------------------------------------------------------ sites

    void Around::ShowSites(bool on) {
        if (on && sites.Session().Busy()) return;
        if (on && Updates) Updates->Peek();
        now.sites = on;
        now.firstSite = 0;
        now.remove.reset();
        now.trust.reset();
        now.typed.reset();
        now.note.reset();
        now.log = now.update = false;
        Changed();
    }
    void Around::ScrollSites(int first) { now.firstSite = std::max(0, first); Changed(); }
    void Around::Use(const Text& host) {
        if (!sites.Use(host)) return;
        Close();
        now.sites = true;
        Changed();
    }
    void Around::AskRemove(const Text& host) { now.remove = host; now.note.reset(); now.log = now.update = false; Changed(); }
    void Around::Remove() {
        auto host = std::move(now.remove);
        now.remove.reset();
        if (host && !sites.Remove(*host)) now.note = "Not possible now";
        Changed();
    }

    void Around::StartTyping() {
        if (sites.Session().Busy()) return;
        now.typed = "";
        now.note.reset();
        now.log = now.update = false;
        now.remove.reset();
        Changed();
    }
    void Around::Type(std::string_view what) {
        if (now.typed && now.typed->size() + what.size() <= 80) *now.typed += what;
        now.note.reset();
        Changed();
    }
    void Around::Erase() {
        if (now.typed && !now.typed->empty()) now.typed->pop_back();
        now.note.reset();
        Changed();
    }
    void Around::Typed() {
        auto host = Sites::Clean(now.typed.value_or(""));
        now.note.reset();
        if (!host) now.note = "Not a site's name";
        else if (std::find(sites.All().begin(), sites.All().end(), *host) != sites.All().end()) now.note = "Already there";
        else now.trust = host;
        Changed();
    }
    void Around::Trust() {
        if (!now.trust) return;
        auto host = *now.trust;
        sites.Add(host);
        now.trust.reset();
        now.typed.reset();
        now.sites = true;
        Changed();
        // whoever adds one wants to go there. Its list stays open, with the way back in it
        Use(host);
    }

    // ------------------------------------------------------------ the log

    void Around::AskLogs() {
        auto& s = sites.Session();
        if (!s.MayLog()) return;
        if (s.Logs() == "on") return Logs(false);
        if (s.Busy()) return;
        now.log = true;
        now.remove.reset();
        now.note.reset();
        Changed();
    }

    void Around::Logs(bool on) {
        now.log = false;
        sites.Session().SendLogs(on);
        Changed();
    }

    void Around::AskUpdates() {
        if (!Updates || !Updates->Can()) return;
        if (Updates->Choice() == "on") return Update(false);
        if (sites.Session().Busy()) return;
        now.update = true;
        now.remove.reset();
        now.note.reset();
        Changed();
    }

    void Around::UpdateNow() { if (Updates && !sites.Session().Busy()) Updates->Now(); }

    void Around::Update(bool on) {
        now.update = false;
        if (Updates) Updates->Set(on);
        Changed();
    }
}
