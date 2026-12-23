#include "Watch.hpp"

#include <sys/resource.h>

#include <algorithm>
#include <condition_variable>
#include <cstring>
#include <map>
#include <random>
#include <thread>

#include "Beside.hpp"
#include "Log.hpp"

namespace OneFifteen::Core {
    static constexpr int SilentMs = 10000, PingMs = 2000;
    /// Nobody's screen has room for more, and what another site's server says is not ours to trust.
    static constexpr size_t MostPlayers = 50;

    /// Belongs to the Watch and to its thread: whichever is last takes it away.
    struct Watch::Inner {
        const Text url, key, matchId;
        const std::vector<int> waits;
        const size_t room;
        const For what;
        const bool beside;
        Net::Stop stop;
        Clock clock;
        // its own thread's
        bool saidUnreadable = false;
        int many = 0;

        // ---- both threads, with `gate`
        struct Player {
            RunPlayer who;
            Timeline line;
            /// What their game says four times a second, 10 seconds ahead of the picture.
            std::optional<FeedNumbers> live;
            /// All of those so far, for scores only.
            Past told{0};
            bool Playing() const { return who.state == "playing" && !line.Ended(); }
        };
        std::mutex gate;
        std::condition_variable wake;
        std::optional<Run> run;
        std::vector<Player> players;
        size_t held = 0;
        bool open = false, wasOpen = false, refused = false;

        // ---- the game's thread
        PictureClock time;
        Text timeRun;
        std::vector<Reach> reach;
        WatchNow now;
        std::vector<Core::Shown> shown;

        Inner(Text u, Text k, Text m, std::vector<int> w, size_t r, For f) : url(std::move(u)), key(std::move(k)), matchId(std::move(m)), waits(std::move(w)), room(r), what(f), beside(f != For::Looking) { if (beside) reach.reserve(MostPlayers); }

        // ------------------------------------------------------------ its own thread

        void Loop() {
            std::minstd_rand random{std::random_device{}()};
            // the song's own work comes first. (Here that is this thread, not the game)
            if (what == For::Lanes) setpriority(PRIO_PROCESS, 0, 10);
            auto failures = 0;
            while (!stop.Is()) {
                auto began = Clock::Local();
                auto was = false;
                try { Talk(was); }
                catch (const Net::Closed& e) {
                    // trying again is no use
                    if (e.code == 4003) {
                        Log::Info("Watching ended: the site took back the key");
                        std::lock_guard lock(gate);
                        open = false;
                        refused = true;
                        return;
                    }
                } catch (const std::exception& e) { if (!stop.Is() && !failures) Log::Info("Watching: not connected: " + Text(e.what())); }
                std::unique_lock lock(gate);
                open = false;
                failures = was && Clock::Local() - began > 5000 ? 0 : failures + 1;
                auto wait = waits[std::clamp<size_t>(failures ? failures - 1 : 0, 0, waits.size() - 1)];
                wait = static_cast<int>(wait * (0.75 + (random() % 1000) / 2000.0));
                wake.wait_for(lock, std::chrono::milliseconds(wait), [this] { return stop.Is(); });
            }
        }

        void Talk(bool& was) {
            std::map<std::string, std::string> head{{"Authorization", "Bearer " + key}};
            if (beside) head["X-Beside"] = "1";
            Net::WebSocket socket(url, head, SilentMs, stop);
            // what is here already is not sent again
            std::vector<Have> have;
            {
                std::lock_guard lock(gate);
                for (auto& p : players) have.push_back({run->id, p.who.id, p.line.Next()});
            }
            socket.Text(WatchMatch(matchId, have, what != For::Scores), SilentMs, stop);
            was = true;
            { std::lock_guard lock(gate); open = wasOpen = true; }
            auto heardAt = Clock::Local(), nextPing = 0.0;
            auto pings = 0;
            while (!stop.Is()) {
                auto at = Clock::Local();
                if (at >= nextPing) {
                    socket.Text(Write("ping").Put("t", at).Done(), SilentMs, stop);
                    nextPing = at + (pings++ < 5 ? 200 : PingMs);
                }
                socket.Wait(static_cast<int>(std::clamp(std::ceil(nextPing - at), 0.0, 1000.0)), stop.signal);
                auto any = false;
                auto more = socket.Read([this](std::string_view t) { Hear(t); }, any, SilentMs, stop, [this](std::span<const uint8_t> b) { Take(b); });
                if (any) heardAt = Clock::Local();
                if (!more) return;
                if (Clock::Local() - heardAt > SilentMs) throw Net::Error("nothing heard for 10 seconds");
            }
        }

        void Hear(std::string_view text) {
            auto m = FeedMessage::From(text);
            if (!m) return Log::Warn("Watching: a message could not be read");
            if (m->type == "pong") return clock.Pong(m->t, m->time);
            if (m->type == "error") return Log::Warn("Watching: " + m->message.value_or(""));
            // what is let go of is taken apart after the lock
            std::vector<Player> old;
            std::lock_guard lock(gate);
            if (stop.Is()) return;
            if (m->type == "watching" && m->matchId == matchId) {
                old.swap(players);
                auto same = m->run && run && run->id == m->run->id;
                run = std::move(m->run);
                held = 0;
                if (!run) return;
                if (run->players.size() > MostPlayers) run->players.resize(MostPlayers);
                for (auto& w : run->players) {
                    Player p{w, {}, {}, Past(what == For::Scores ? 1024 : 0)};
                    if (same) for (auto& o : old) if (o.who.id == w.id) { p.line = std::move(o.line); p.live = o.live; p.told = std::move(o.told); o.who.id.clear(); break; }
                    held += p.line.Size();
                    players.push_back(std::move(p));
                }
            } else if (m->type == "numbers" && run && m->runId == run->id)
                for (auto& n : m->players) for (auto& p : players) if (p.who.id == n.playerId) {
                    p.live = n;
                    if (what == For::Scores && !(n.songTime <= p.told.Newest())) p.told.Add(n.songTime, n.score, n.maxSoFar, n.misses, n.failed);
                }
        }

        /// A batch: read before the lock, so that the game never waits for that.
        void Take(std::span<const uint8_t> bytes) {
            // the song so far may come all at once: with a breath now and then the game has its processor
            if (++many % 64 == 0) std::this_thread::sleep_for(std::chrono::milliseconds(2));
            auto wrapped = Unwrap(bytes);
            auto head = wrapped ? Piece::Head(wrapped->second) : nullptr;
            if (!head) return Unreadable("a batch without a header");
            auto piece = Piece::Read(wrapped->second);
            std::vector<std::unique_ptr<const Piece>> old;
            std::lock_guard lock(gate);
            if (stop.Is() || !run || run->id != head->runId) return;
            auto p = std::find_if(players.begin(), players.end(), [&](auto& x) { return x.who.id == wrapped->first; });
            // (a lower number than the next one is a repeat)
            if (p == players.end() || head->seq < p->line.Next()) return;
            if (!piece) {
                p->line.Skip(head->seq, head->last);
                return Unreadable("batch " + std::to_string(head->seq) + " of " + p->who.name);
            }
            held += piece->Size();
            p->line.Add(std::move(piece), Clock::Local());
            // the oldest goes first: 40 MB are hours, so it was shown long ago
            while (held > room) {
                Player* oldest = nullptr;
                for (auto& x : players) if (x.line.Oldest() && (!oldest || *x.line.Oldest() < *oldest->line.Oldest())) oldest = &x;
                if (!oldest) return;
                old.push_back(oldest->line.Drop());
                held -= old.back()->Size();
            }
        }

        void Unreadable(const Text& what) {
            if (saidUnreadable) return;
            saidUnreadable = true;
            Log::Warn("Watching: " + what + " could not be read; more of these will not be told");
        }

        // ------------------------------------------------------------ the game's thread

        /// The picture's clock. With `gate`.
        void Step(double local) {
            static const Text none;
            if (auto& id = run ? run->id : none; timeRun != id) {
                timeRun = id;
                time = {};
            }
            reach.clear();
            for (auto& p : players) if (p.line.Any()) reach.push_back({p.line.From(), p.line.To(), p.line.At(), p.line.Came(), p.Playing()});
            time.Frame(local, local + clock.Ahead(), reach, beside ? Beside::Behind : PictureClock::Behind);
        }

        void Frame(double local, float speed, bool lanes) {
            std::lock_guard lock(gate);
            Step(local);

            now.runId = timeRun;
            if (!run) now.map.reset();
            else {
                if (!now.map) now.map.emplace();
                now.map->id = run->mapId;
                now.map->hash = run->hash;
                now.map->difficulty = run->difficulty;
                now.map->mode = run->mode;
            }
            now.players.resize(players.size());
            shown.resize(players.size());
            auto going = false;
            for (size_t i = 0; i < players.size(); i++) {
                Show(players[i], now.players[i], shown[i], speed, lanes && i < Lane::Most);
                going |= now.players[i].playing && !now.players[i].waiting;
            }
            auto over = refused || time.Over() || (run && reach.empty() && run->phase == "done");
            // it stands, or the song has not begun
            auto stands = time.Time() && !reach.empty() && (time.Rate() == 0 || *time.Time() < 0);
            now.status = over ? "Over" : !open && wasOpen ? "Reconnecting" : going && !stands ? "" : "Waiting";
        }

        void Show(const Player& p, WatchPlayer& w, Core::Shown& s, float speed, bool lane) {
            w.id = p.who.id;
            w.name = p.who.name;
            w.teamId = p.who.teamId;
            auto& line = p.line;
            auto& at = time.Time();
            s.any = s.still = false;
            s.blocks.clear();
            if (!at || !line.Any()) {
                // before the picture is there, and for those who have none: the numbers beside it
                w.playing = p.who.state == "playing";
                w.waiting = line.Any() || !p.live;
                return p.live ? Say(w, p.live->score, p.live->maxSoFar, p.live->combo, p.live->misses, p.live->failed) : Say(w, 0, 0, 0, 0, false);
            }
            // one who is behind the others stands still
            auto t = std::min(*at, line.To());
            auto shownAll = *at >= line.To();
            w.playing = !shownAll || p.Playing();
            w.waiting = shownAll && p.Playing();
            Watch::Say(w, line, t);
            s.any = line.PoseAt(t, s.places);
            s.still = t < *at - 0.05;
            if (auto& b = line.Start(); b && lane) {
                s.colors = b->colors;
                Lane::All(line, t, b->jumpDistance, speed, s.blocks);
            }
            if (lane && s.any) for (size_t k = 0; k < s.trail.size(); k++) line.PoseAt(t - static_cast<double>(k) * Lane::TrailStep, s.trail[k]);
        }
        static void Say(WatchPlayer& w, int64_t score, int64_t most, int combo, int misses, bool failed) {
            w.score = static_cast<int>(std::min<int64_t>(score, INT32_MAX));
            w.accuracy = most > 0 ? std::clamp(static_cast<double>(score) / static_cast<double>(most), 0.0, 1.0) : 0;
            w.combo = combo;
            w.misses = misses;
            w.failed = failed;
        }
    };

    Watch::Watch(const Text& server, const Text& key, const Text& matchId, std::vector<int> waits, size_t room, For what)
        // ".../mod/ws" is where games talk, ".../mod/watch" beside it is for watching
        : inner(std::make_shared<Inner>(server.substr(0, server.rfind('/') + 1) + "watch", key, matchId, std::move(waits), room, what)) {
        // looking an address up cannot be broken off, and nobody is to wait for that: the thread is on its own
        std::thread([i = inner] { i->Loop(); }).detach();
    }

    Watch::~Watch() {
        inner->stop.Now();
        // in a song nothing is waited for, not even the lock, and there may be megabytes to let go of: the last to have it is its thread
        if (inner->beside) {
            inner->wake.notify_all();
            return;
        }
        std::vector<Inner::Player> old;
        {
            std::lock_guard lock(inner->gate);
            old.swap(inner->players);
            inner->run.reset();
            inner->held = 0;
        }
        inner->wake.notify_all();
    }

    Watch::Look Watch::Try(double now) {
        Look l;
        l.lock = std::unique_lock(inner->gate, std::try_to_lock);
        if (!l.lock) return l;
        inner->Step(now);
        l.in = inner.get();
        return l;
    }
    const std::optional<double>& Watch::Look::Time() const { return in->time.Time(); }
    const Text& Watch::Look::Run() const { return in->timeRun; }
    const Timeline* Watch::Look::Of(const Text& player) const {
        for (auto& p : in->players) if (p.who.id == player) return &p.line;
        return nullptr;
    }

    std::optional<std::pair<const Past*, bool>> Watch::Look::Told(const Text& player) const {
        for (auto& p : in->players) if (p.who.id == player) return std::pair(&p.told, p.who.state == "playing");
        return {};
    }

    bool Past::At(double time, WatchPlayer& to) const {
        for (auto i = n; i-- > 0 && i + all.size() >= n;) {
            auto& o = all[i % all.size()];
            if (o.time > time) continue;
            to.score = o.score;
            to.misses = o.misses;
            to.failed = o.failed;
            to.accuracy = o.most > 0 ? static_cast<double>(o.score) / o.most : 0;
            return true;
        }
        return false;
    }

    void Watch::Frame(double now, float speed, bool lanes) { inner->Frame(now, speed, lanes); }
    const std::optional<double>& Watch::Time() const { return inner->time.Time(); }
    double Watch::Rate() const { return inner->time.Rate(); }
    const WatchNow& Watch::Now() const { return inner->now; }
    const std::vector<Shown>& Watch::Shown() const { return inner->shown; }
    std::optional<Run> Watch::Which() const { std::lock_guard lock(inner->gate); return inner->run; }
    void Watch::Line(const Text& player, const std::function<void(const Timeline&)>& f) const {
        std::lock_guard lock(inner->gate);
        for (auto& p : inner->players) if (p.who.id == player) return f(p.line);
    }
    void Watch::Say(WatchPlayer& w, const Timeline& line, double t) {
        auto n = line.NumbersAt(t).value_or(Core::Numbers{});
        Inner::Say(w, n.score, n.maxSoFar, n.combo, n.misses, n.failed);
    }
    size_t Watch::Held() const { std::lock_guard lock(inner->gate); return inner->held; }

    Text Watch::SoundFile(std::string_view info) {
        rapidjson::Document d;
        if (!Parse(d, info)) return "";
        Read r(&d);
        auto name = r["_songFilename"].Text();
        if (name.empty()) name = r["audio"]["songFilename"].Text();
        return name == "." || name == ".." || name.find_first_of(std::string_view("/\\\0", 3)) != Text::npos ? "" : name;
    }
}
