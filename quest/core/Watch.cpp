#include "Watch.hpp"

#include <algorithm>
#include <condition_variable>
#include <cstring>
#include <map>
#include <random>
#include <thread>

#include "Log.hpp"

namespace OneFifteen::Core {
    static constexpr int SilentMs = 10000, PingMs = 2000;
    /// Nobody's screen has room for more, and what another site's server says is not ours to trust.
    static constexpr size_t MostPlayers = 50;

    /// Belongs to the Watch and to its thread: whichever is last takes it away.
    struct Watch::Inner {
        const Text url, key, matchId;
        const std::vector<int> waits;
        const size_t most;
        Net::Stop stop;

        // ---- both threads, with `gate`
        struct Player {
            RunPlayer who;
            Timeline line;
            std::optional<FeedNumbers> numbers;
            /// When the last batch came.
            double came = 0;
        };
        std::mutex gate;
        std::condition_variable wake;
        std::optional<Run> run;
        std::vector<Player> players;
        size_t bytes = 0;
        bool open = false, told = false;
        MaybeText error;

        // ---- the game's thread
        Playhead head;
        Text headRun;
        std::optional<double> time;
        // when the news began to come at the pace of a song, not all at once
        double steadyAt = 0, steadyFrom = 0;
        bool steady = false;
        WatchNow now;
        std::vector<Lane> lanes;

        Inner(Text u, Text k, Text m, std::vector<int> w, size_t b) : url(std::move(u)), key(std::move(k)), matchId(std::move(m)), waits(std::move(w)), most(b) {}

        // ------------------------------------------------------------ its own thread

        void Loop() {
            std::minstd_rand random{std::random_device{}()};
            auto failures = 0;
            while (!stop.Is()) {
                auto began = Clock::Local();
                auto was = false;
                try { Talk(was); }
                catch (const Net::Closed& e) {
                    // the key may not see that any more: trying again is no use
                    if (e.code == 4003) {
                        std::lock_guard lock(gate);
                        error = "This match cannot be watched";
                        open = false;
                        return;
                    }
                } catch (const std::exception& e) { if (!stop.Is() && !failures) Log::Info("Watching: " + Text(e.what())); }
                std::unique_lock lock(gate);
                open = false;
                failures = was && Clock::Local() - began > 5000 ? 0 : failures + 1;
                auto wait = waits[std::clamp<size_t>(failures ? failures - 1 : 0, 0, waits.size() - 1)];
                wait = static_cast<int>(wait * (0.75 + (random() % 1000) / 2000.0));
                wake.wait_for(lock, std::chrono::milliseconds(wait), [this] { return stop.Is(); });
            }
        }

        void Talk(bool& was) {
            Net::WebSocket socket(url, {{"Authorization", "Bearer " + key}}, SilentMs, stop);
            std::vector<Have> have;
            {
                std::lock_guard lock(gate);
                if (run) for (auto& p : players) if (p.line.Next()) have.push_back({run->id, p.who.id, p.line.Next()});
            }
            socket.Text(WatchMatch(matchId, have), SilentMs, stop);
            was = true;
            { std::lock_guard lock(gate); open = true; }
            auto heardAt = Clock::Local(), nextPing = 0.0;
            while (!stop.Is()) {
                auto now = Clock::Local();
                if (now >= nextPing) {
                    socket.Text(Write("ping").Put("t", now).Done(), SilentMs, stop);
                    nextPing = now + PingMs;
                }
                socket.Wait(static_cast<int>(std::clamp(std::ceil(nextPing - now), 0.0, 1000.0)), stop.signal);
                auto any = false;
                auto more = socket.Read([this](std::string_view t) { Hear(t); }, any, SilentMs, stop, [this](std::span<const uint8_t> b) { Take(b); });
                if (any) heardAt = Clock::Local();
                if (!more) return;
                if (Clock::Local() - heardAt > SilentMs) throw Net::Error("nothing heard for 10 seconds");
            }
        }

        void Hear(std::string_view text) {
            auto m = FeedMessage::From(text);
            if (!m) return;
            // what is let go of is taken apart after the lock
            std::vector<Player> old;
            std::lock_guard lock(gate);
            if (stop.Is()) return;
            if (m->type == "watching" && m->matchId == matchId) {
                told = true;
                error.reset();
                if (!m->run || !run || run->id != m->run->id) {
                    old.swap(players);
                    bytes = 0;
                }
                run = std::move(m->run);
                if (!run) return;
                if (run->players.size() > MostPlayers) run->players.resize(MostPlayers);
                std::vector<Player> all;
                for (auto& w : run->players) {
                    auto i = std::find_if(players.begin(), players.end(), [&](auto& p) { return p.who.id == w.id; });
                    if (i == players.end()) all.push_back({w});
                    else {
                        i->who = w;
                        all.push_back(std::move(*i));
                        players.erase(i);
                    }
                }
                for (auto& p : players) bytes -= p.line.Size();
                players.swap(all);
                if (old.empty()) old.swap(all);
            } else if (m->type == "numbers") {
                if (!run || m->runId != run->id) return;
                for (auto& n : m->players) for (auto& p : players) if (p.who.id == n.playerId) p.numbers = n;
            } else if (m->type == "error") {
                error = m->message.value_or("");
                Log::Warn("Watching: the server said: " + *error);
            }
        }

        /// A batch: read before the lock, so that the game never waits for that.
        void Take(std::span<const uint8_t> bytesOf) {
            auto wrapped = Unwrap(bytesOf);
            auto head = wrapped ? Batch::Head(wrapped->second) : std::nullopt;
            if (!head) return Log::Warn("Watching: something that is no batch");
            auto batch = Batch::Read(wrapped->second);
            std::vector<std::unique_ptr<const Batch>> old;
            std::lock_guard lock(gate);
            if (stop.Is() || !run || run->id != head->first) return;
            auto p = std::find_if(players.begin(), players.end(), [&](auto& x) { return x.who.id == wrapped->first; });
            if (p == players.end() || head->second < p->line.Next()) return;
            // the server sends without holes: whatever this is, asking again is the way out
            if (head->second > p->line.Next()) throw Net::Error("a piece of the picture is missing");
            if (!batch) {
                Log::Warn("Watching: a batch of " + p->who.name + " cannot be read: " + std::to_string(head->second));
                return p->line.Skip();
            }
            p->came = Clock::Local();
            bytes += batch->Size();
            p->line.Add(std::move(batch));
            // too much: what was shown longest ago goes first
            while (bytes > most) {
                Player* oldest = nullptr;
                for (auto& x : players) if (x.line.Any() && (!oldest || x.line.Oldest() < oldest->line.Oldest())) oldest = &x;
                if (!oldest) break;
                old.push_back(oldest->line.Drop());
                bytes -= old.back()->Size();
            }
        }

        // ------------------------------------------------------------ the game's thread

        void Move(double local, float speed) {
            std::lock_guard lock(gate);
            auto id = run ? run->id : Text();
            if (headRun != id) {
                headRun = id;
                head = {};
                steady = false;
                steadyAt = 0;
                time.reset();
            }

            // how far the song is. While nothing comes from someone it is taken to go on, for as long as the ten seconds last: so a line that is
            // gone for a moment is not seen. Someone who stands still says so, and those who are done count only when all are
            auto newest = -1e9, end = -1e9;
            auto allDone = true, any = false;
            for (auto& p : players) allDone &= !p.line.Any() || Done(p, local);
            for (auto& p : players) {
                if (!p.line.Any()) continue;
                any = true;
                end = std::max(end, p.line.To());
                auto silent = (local - p.came) / 1000;
                if (!Done(p, local) || allDone) newest = std::max(newest, p.line.To() + (allDone ? silent : std::min(silent, Playhead::Behind)));
            }
            if (any && !steady) {
                // someone who comes late gets the whole song so far at once: that is not to be seen racing by
                if (!steadyAt || newest - steadyFrom > 2) { steadyAt = local; steadyFrom = newest; }
                steady = local - steadyAt > 500;
            }
            if (any && steady) time = head.Move(newest, end, local);

            now.runId = id;
            if (!run) now.map.reset();
            else {
                if (!now.map) now.map.emplace();
                now.map->id = run->mapId;
                now.map->hash = run->hash;
                now.map->difficulty = run->difficulty;
                now.map->mode = run->mode;
            }
            now.players.resize(players.size());
            lanes.resize(players.size());
            auto over = run && (any ? allDone : run->phase == "done"), waiting = any;
            for (size_t i = 0; i < players.size(); i++) Show(players[i], now.players[i], lanes[i], speed, local, over, waiting);
            if (!run) over = false;
            now.status = error ? "Over" : !open && told ? "Reconnecting" : over ? "Over" : !any && run && run->phase == "playing" && Heard() ? "" : !time || waiting ? "Waiting" : "";
        }

        /// Nothing more comes of theirs: they said so, or the server did and it is quiet.
        bool Done(const Player& p, double local) const {
            auto& s = p.who.state;
            return p.line.End() || (local - p.came > Playhead::Behind * 1000 && (run->phase == "done" || s == "lost" || s == "left" || s == "finished"));
        }
        bool Heard() const { return std::any_of(players.begin(), players.end(), [](auto& p) { return p.numbers.has_value(); }); }

        /// `over` stays when nothing more is to be seen of this player, `waiting` when nothing goes on with them.
        void Show(const Player& p, WatchPlayer& w, Lane& lane, float speed, double local, bool& over, bool& waiting) {
            w.id = p.who.id;
            w.name = p.who.name;
            w.teamId = p.who.teamId;
            lane.any = false;
            if (time && p.line.Any()) {
                auto& line = p.line;
                auto t = std::min(*time, line.To());
                auto done = Done(p, local) && *time >= line.To();
                w.playing = !done;
                w.waiting = !done && *time >= line.To();
                over &= done;
                waiting &= w.waiting || done;
                auto n = line.NumbersAt(t);
                Say(w, n.score, n.maxSoFar, n.combo, n.misses, n.failed);
                lane.any = line.PlacesAt(t, lane.places);
                line.BlocksAt(t, speed, lane.blocks);
                if (auto& b = line.Begin()) { lane.colors = b->colors; lane.leftHanded = b->leftHanded; }
                return;
            }
            lane.blocks.clear();
            // no picture (yet): the numbers that come beside it
            w.playing = p.who.state == "playing";
            w.waiting = p.line.Any() || !p.numbers;
            if (p.line.Any()) over = false;
            if (auto& n = p.numbers) Say(w, n->score, n->maxSoFar, n->combo, n->misses, n->failed);
            else Say(w, 0, 0, 0, 0, false);
        }
        static void Say(WatchPlayer& w, int64_t score, int64_t most, int combo, int misses, bool failed) {
            w.score = static_cast<int>(std::min<int64_t>(score, INT32_MAX));
            w.accuracy = most > 0 ? std::clamp(static_cast<double>(score) / static_cast<double>(most), 0.0, 1.0) : 1;
            w.combo = combo;
            w.misses = misses;
            w.failed = failed;
        }
    };

    static Text Beside(const Text& server) { return server.substr(0, server.rfind('/') + 1) + "watch"; }

    Watch::Watch(const Text& server, const Text& key, const Text& matchId, std::vector<int> waits, size_t most)
        : inner(std::make_shared<Inner>(Beside(server), key, matchId, std::move(waits), most)) {
        // looking an address up cannot be broken off, and nobody is to wait for that: the thread is on its own
        std::thread([i = inner] { i->Loop(); }).detach();
    }

    Watch::~Watch() {
        inner->stop.Now();
        std::vector<Inner::Player> old;
        {
            std::lock_guard lock(inner->gate);
            old.swap(inner->players);
            inner->run.reset();
            inner->bytes = 0;
        }
        inner->wake.notify_all();
    }

    void Watch::Move(double now, float speed) { inner->Move(now, speed); }
    const std::optional<double>& Watch::Time() const { return inner->time; }
    const WatchNow& Watch::Now() const { return inner->now; }
    const std::vector<Lane>& Watch::Lanes() const { return inner->lanes; }
    MaybeText Watch::Error() const { std::lock_guard lock(inner->gate); return inner->error; }
    size_t Watch::Bytes() const { std::lock_guard lock(inner->gate); return inner->bytes; }
}
