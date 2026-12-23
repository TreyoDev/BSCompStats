#include "LogPost.hpp"

#include <algorithm>
#include <mutex>
#include <thread>

#include "Clock.hpp"
#include "Files.hpp"
#include "Log.hpp"

namespace OneFifteen::Core {
    static constexpr double Ms = 20000;
    static constexpr size_t Most = 512 * 1024;

    struct LogPost::Going {
        Net::Stop stop;
        std::mutex gate;
        std::optional<Answer> answer;
    };

    static bool IsCode(const Text& s) {
        return !s.empty() && s.size() <= 12 && std::all_of(s.begin(), s.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '-'; });
    }

    static LogPost::Answer Ask(const Text& server, const Text& key, const Mod& mod, const Text& body, Net::Stop& stop) {
        if (body.empty()) return {false, "There is no log"};
        Net::Request r;
        r.method = "POST";
        r.url = Files::Beside(server) + "/logs";
        if (!key.empty()) r.headers["Authorization"] = "Bearer " + key;
        r.headers["Content-Type"] = "text/plain; charset=utf-8";
        auto game = mod.platform + " " + mod.version + " " + mod.gameVersion;
        for (auto& c : game) if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || Text("_. -").find(c) != Text::npos)) c = '_';
        r.headers["X-Game"] = game.substr(0, 60);
        r.body = {reinterpret_cast<const uint8_t*>(body.data()), body.size()};
        r.idleMs = static_cast<int>(Ms);
        auto a = Net::Fetch(r, stop);
        rapidjson::Document d;
        auto read = Parse(d, a.body);
        if (a.status == 200) {
            auto code = read ? Read(&d)["code"].Text() : Text();
            return IsCode(code) ? LogPost::Answer{true, code} : LogPost::Answer{false, "The site did not take it"};
        }
        auto why = read ? Read(&d)["error"].Text() : Text();
        // (a sentence. Not every site is ours)
        if (why.size() > 200) why.clear();
        if (why.empty()) why = "The site did not take it";
        if (a.status == 404) why = "This site takes no logs";
        return {false, why};
    }

    void LogPost::Start(const Text& server, const Text& key, const Mod& mod, Body body) {
        Stop();
        going = std::make_shared<Going>();
        until = Clock::Local() + Ms;
        // on its own, as looking an address up cannot be broken off
        std::thread([=, mine = going] {
            Answer a;
            try {
                auto text = body(key);
                if (mine->stop.Is()) return;
                if (text.size() > Most) text.resize(Most);
                a = Ask(server, key, mod, text, mine->stop);
            } catch (const std::exception& e) {
                if (mine->stop.Is()) return;
                Log::Warn("The log was not sent: " + Text(e.what()));
                a = {false, "No connection"};
            }
            std::lock_guard lock(mine->gate);
            mine->answer = std::move(a);
        }).detach();
    }

    void LogPost::Stop() {
        if (going) going->stop.Now();
        going = nullptr;
    }

    std::optional<LogPost::Answer> LogPost::Tick() {
        if (!going) return {};
        std::optional<Answer> a;
        { std::lock_guard lock(going->gate); a = std::move(going->answer); }
        if (!a && Clock::Local() > until) a = Answer{false, "No answer"};
        if (a) Stop();
        return a;
    }
}
