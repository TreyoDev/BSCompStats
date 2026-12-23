#include "Connection.hpp"

#include <utility>
#include <algorithm>

#include "Log.hpp"

namespace OneFifteen::Core {
    Connection::Connection(std::string url, std::function<Text()> key, std::function<Text()> hello, Clock& clock, Picture& picture, std::vector<int> waits)
        : url(std::move(url)), key(std::move(key)), hello(std::move(hello)), clock(clock), picture(picture), waits(std::move(waits)), thread([this] { Run(); }) {}

    Connection::~Connection() {
        { std::lock_guard lock(gate); over = true; on = false; }
        Break();
        wanted.notify_all();
        thread.join();
    }

    void Connection::Start() {
        { std::lock_guard lock(gate); on = true; }
        wanted.notify_all();
    }
    void Connection::Stop() {
        { std::lock_guard lock(gate); on = false; }
        Break();
        wanted.notify_all();
    }
    void Connection::Again() { Break(); }

    void Connection::Break() {
        std::lock_guard lock(gate);
        ready = false;
        if (line) line->Now();
        news.Set();
    }

    bool Connection::TryHear(Heard& h) {
        std::lock_guard lock(gate);
        if (heard.empty()) return false;
        h = std::move(heard.front());
        heard.pop_front();
        return true;
    }

    bool Connection::Say(Text message) {
        {
            std::lock_guard lock(gate);
            if (!ready) return false;
            say.push_back(std::move(message));
        }
        news.Set();
        return true;
    }

    void Connection::Say(const Text& runId, const Live& l) {
        {
            std::lock_guard lock(gate);
            if (!ready) return;
            live = l;
            if (liveRun != runId) liveRun = runId;
        }
        news.Set();
    }

    void Connection::Run() {
        auto failures = 0, tries = 0;
        std::unique_lock lock(gate);
        while (!over) {
            wanted.wait(lock, [this] { return on || over; });
            if (over) return;
            auto mine = line = std::make_shared<Net::Stop>();
            say.clear();
            live.reset();
            lock.unlock();
            auto began = Clock::Local();
            Text why = "closed by the server";
            try { Talk(*mine); }
            catch (const std::exception& e) { why = e.what(); }
            lock.lock();
            auto was = opened;
            if (was) {
                tries = 0;
                Log::Info("Connection lost after " + std::to_string(static_cast<int64_t>((Clock::Local() - openedAt) / 1000)) + " s: " + (mine->Is() ? "let go of here" : why));
            } else if (!mine->Is() && tries++ % 10 == 0) Log::Info("Not connected to " + Net::Url::From(url).host + (tries > 1 ? " (try " + std::to_string(tries) + ")" : "") + ": " + why);
            opened = ready = false;
            line = nullptr;
            if (was) heard.push_back({.closed = true});
            // a connection that held for a while starts the waiting over
            failures = was && Clock::Local() - began > 5000 ? 0 : failures + 1;
            auto wait = waits[std::clamp<size_t>(failures ? failures - 1 : 0, 0, waits.size() - 1)];
            wait = static_cast<int>(wait * (0.75 + (random() % 1000) / 2000.0));
            wanted.wait_for(lock, std::chrono::milliseconds(wait), [this] { return over; });
        }
    }

    void Connection::Talk(Net::Stop& stop) {
        std::map<std::string, std::string> headers;
        if (auto k = key(); !k.empty()) headers["Authorization"] = "Bearer " + k;
        auto from = Clock::Local();
        Net::WebSocket socket(url, headers, SilentMs, stop);
        auto heardAt = Clock::Local(), nextPing = 0.0;
        auto pings = 0;
        sendRun.clear();
        socket.Text(hello(), SilentMs, stop);
        {
            std::lock_guard lock(gate);
            if (stop.Is()) return;
            opened = ready = true;
            openedAt = Clock::Local();
            heard.push_back({.opened = true});
        }
        pongs = 0;
        Log::Info("Connected to " + Net::Url::From(url).host + (headers.empty() ? " without a key" : " with a key") + ", in " + Log::Ms(openedAt - from));

        while (!stop.Is()) {
            // everything that was said; pings are timed as they leave
            news.Clear();
            std::deque<Text> texts;
            std::optional<Live> now;
            Text nowRun;
            {
                std::lock_guard lock(gate);
                texts.swap(say);
                now = std::exchange(live, {});
                if (now) nowRun = liveRun;
            }
            // (after the lock: the song asks for it ten times a second)
            if (now) texts.push_back(now->Json(nowRun));
            for (auto& t : texts) socket.Text(t, SilentMs, stop);
            auto at = Clock::Local();
            if (at >= nextPing) {
                socket.Text(Write("ping").Put("t", at).Done(), SilentMs, stop);
                // a few quick ones first, for a good idea of the server's clock
                nextPing = at + (pings++ < 5 ? 200 : PingMs);
            }

            // one piece of the picture, then whatever else there is to say again
            picture.Tidy();
            std::shared_ptr<const Net::Bytes> batch;
            if (!sendRun.empty() && next < have + Window) batch = picture.At(sendRun, next);
            if (batch) {
                socket.Binary(*batch, SilentMs, stop);
                next++;
            }

            auto until = std::min(nextPing, heardAt + SilentMs) - Clock::Local();
            if (!batch) socket.Wait(static_cast<int>(std::clamp(std::ceil(until), 0.0, 1000.0)), news);
            auto any = false;
            auto more = socket.Read([this](std::string_view t) { Hear(t); }, any, SilentMs, stop);
            if (any) heardAt = Clock::Local();
            if (!more) return;
            if (Clock::Local() - heardAt > SilentMs) throw Net::Error("nothing heard for 10 seconds");
        }
    }

    void Connection::Hear(std::string_view text) {
        if (!Looking && text.starts_with(R"({"type":"page")")) return;
        auto m = ServerMessage::From(text);
        if (!m) return Log::Warn("A message from the server could not be read.");
        if (m->type == "pong") {
            clock.Pong(m->t, m->time);
            // after the few quick ones
            if (++pongs == 5) Log::Info("The clock: " + clock.Tell());
            return;
        }
        if (m->type == "welcome") clock.Welcome(m->time);
        if (m->type == "live.send") {
            // from there on, whatever went before; or, without a number, not at all
            sendRun = m->next && m->runId ? *m->runId : "";
            next = have = std::max<int64_t>(0, m->next.value_or(0));
        } else if (m->type == "live.have" && m->runId && m->next) {
            picture.Have(*m->runId, *m->next);
            // only confirms: never a reason to go back
            if (*m->runId == sendRun) { have = std::max(have, *m->next); next = std::max(next, have); }
        }
        if (m->type == "page" && !Looking) return;
        std::lock_guard lock(gate);
        heard.push_back({.message = std::move(*m)});
    }
}
