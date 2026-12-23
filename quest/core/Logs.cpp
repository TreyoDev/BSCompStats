#include "Logs.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <sstream>

#include "Clock.hpp"
#include "Files.hpp"
#include "Log.hpp"
#include "Store.hpp"

namespace OneFifteen::Core {
    namespace fs = std::filesystem;
    static constexpr auto Name = "send-logs.txt";
    static constexpr size_t MostSent = 2 << 20, MostStarts = 16;

    Logs::Kept Logs::Kept::From(const fs::path& file) {
        Kept k;
        std::ifstream f(file, std::ios::binary);
        std::string line;
        if (!std::getline(f, line)) return k;
        // anything else is no yes
        if (line == "off") k.answer = Answer::Off;
        if (line != "on") return k;
        k.answer = Answer::On;
        while (k.starts.size() < MostStarts && std::getline(f, line)) {
            std::istringstream s(line);
            std::string id;
            uint64_t bytes = 0;
            if (s >> id && LogFile::IsId(id) && s >> bytes) k.starts.push_back({id, bytes});
        }
        return k;
    }

    Text Logs::Kept::Lines() const {
        if (answer != Answer::On) return "off\n";
        Text t = "on\n";
        for (auto& [id, bytes] : starts) t += id + " " + std::to_string(bytes) + "\n";
        return t;
    }

    static void Put(const fs::path& file, const Text& s) { Replace(file, {reinterpret_cast<const uint8_t*>(s.data()), s.size()}); }
    template <class T> static auto Find(T& starts, const std::string& id) { return std::find_if(starts.begin(), starts.end(), [&](auto& s) { return s.first == id; }); }

    void Logs::Begins(const fs::path& dir, const std::string& id) {
        auto k = Kept::From(dir / Name);
        if (k.answer != Answer::On || Find(k.starts, id) != k.starts.end()) return;
        // (those before are dropped where their files are gone. Should that never happen, the oldest goes)
        if (k.starts.size() == MostStarts) k.starts.erase(k.starts.begin());
        k.starts.push_back({id, 0});
        Put(dir / Name, k.Lines());
    }

    Logs::Logs(const fs::path& dir, const std::string& server, std::function<Text()> key, const Mod& mod, const LogFile* log, std::string game, const Times& times)
        : file(dir / Name), base(Files::Beside(server)), game(std::move(game)), key(std::move(key)), mod(mod), log(log), times(times) {
        // gone to in the middle of a start: covered as well
        try { if (log) Begins(dir, log->Id()); }
        catch (const std::exception& e) { Log::Warn(Text("Whether logs are sent: ") + e.what()); }
        kept = Kept::From(file);
        thread = std::thread([this] { Loop(); });
    }

    Logs::~Logs() {
        {
            std::lock_guard lock(gate);
            over = true;
            if (going) going->Now();
        }
        news.notify_all();
        thread.join();
    }

    // ------------------------------------------------------------ from the game's thread: nothing is done here

    void Logs::Say(bool on) {
        {
            std::lock_guard lock(gate);
            if (on && kept.answer == Answer::On) return;
            kept = {on ? Answer::On : Answer::Off, {}};
            if (on && log) kept.starts.push_back({log->Id(), 0});
            dirty = true;
            looked = false;
            if (!on && going) going->Now();
        }
        Poke(true);
    }

    void Logs::Forget() {
        {
            std::lock_guard lock(gate);
            who.clear();
            if (kept.answer == Answer::None) return;
            kept = {};
            dirty = true;
            looked = false;
            if (going) going->Now();
        }
        news.notify_all();
    }

    void Logs::Who(const Text& id) {
        { std::lock_guard lock(gate); who = id; looked = false; }
        Poke(true);
    }

    void Logs::Takes(bool any) {
        { std::lock_guard lock(gate); takes = any; }
        Poke(true);
    }

    void Logs::Poke(bool fresh) {
        {
            std::lock_guard lock(gate);
            if (failures && !fresh) return;
            due = std::min(due, std::max(Clock::Local(), last + times.gap));
        }
        news.notify_all();
    }

    void Logs::Quiet(bool song) {
        // said with every frame: in a song that is all there is to it
        if (quiet == song) return;
        {
            std::lock_guard lock(gate);
            quiet = song;
            if (song && going) going->Now();
        }
        news.notify_all();
    }

    // ------------------------------------------------------------ on its own thread

    void Logs::Write(std::unique_lock<std::mutex>& lock) {
        dirty = false;
        auto now = kept;
        // the game's thread never waits for a disk
        lock.unlock();
        try {
            std::error_code e;
            if (now.answer == Answer::None) fs::remove(file, e);
            else Put(file, now.Lines());
        } catch (const std::exception& e) { Log::Warn(Text("Whether logs are sent: ") + e.what()); }
        lock.lock();
    }

    /// Oldest first. Those whose file is gone are forgotten, and older ones that may be sent come on the list.
    std::vector<LogFile::Start> Logs::ToSend() {
        std::vector<LogFile::Start> all;
        if (!log || !log->Turned()) return all;
        auto there = log->Starts();
        std::set<std::string> known;
        { std::lock_guard lock(gate); for (auto& s : kept.starts) known.insert(s.first); }
        for (auto& t : there) {
            if (t.id == log->Id() || known.contains(t.id) || whose.contains(t.id)) continue;
            // (a song: looked at again after it)
            if (quiet) return all;
            whose[t.id] = LogFile::Whose(t.file);
        }
        std::lock_guard lock(gate);
        // (no longer, perhaps)
        if (kept.answer != Answer::On) return all;
        for (auto& t : there) {
            if (Find(kept.starts, t.id) != kept.starts.end()) continue;
            auto of = whose.find(t.id);
            if (t.id != log->Id() && (of == whose.end() || (!of->second.empty() && of->second != who))) continue;
            kept.starts.push_back({t.id, 0});
            dirty = true;
        }
        // (this start stays in any case: a disk that is full now may not be for ever)
        if (std::erase_if(kept.starts, [&](auto& s) { return s.first != log->Id() && std::none_of(there.begin(), there.end(), [&](auto& t) { return t.id == s.first; }); })) dirty = true;
        for (auto& t : there) if (auto s = Find(kept.starts, t.id); s != kept.starts.end() && s->second != t.size && !tooLong.contains(t.id)) all.push_back(t);
        return all;
    }

    Logs::Way Logs::Send(const LogFile::Start& s, uint64_t& size, Text& why, Net::Stop& stop) {
        auto with = key();
        auto body = LogFile::Whole(s.file, with, game, size);
        if (body.empty()) { why = "it cannot be read"; return Way::Wrong; }
        if (body.size() > MostSent) return Way::TooLong;
        Net::Request r;
        r.method = "PUT";
        r.url = base + "/logs/" + s.id;
        if (!with.empty()) r.headers["Authorization"] = "Bearer " + with;
        r.headers["Content-Type"] = "text/plain; charset=utf-8";
        auto about = mod.platform + " " + mod.version + " " + mod.gameVersion;
        for (auto& c : about) if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || Text("_. -").find(c) != Text::npos)) c = '_';
        r.headers["X-Game"] = about.substr(0, 60);
        r.body = {reinterpret_cast<const uint8_t*>(body.data()), body.size()};
        r.idleMs = 20000;
        auto a = Net::Fetch(r, stop);
        if (a.status == 404) return Way::None;
        if (a.status == 413) return Way::TooLong;
        rapidjson::Document d;
        auto read = Parse(d, a.body);
        if (a.status == 200 && read && Read(&d)["kept"].Yes()) return Way::Fine;
        why = read ? Read(&d)["error"].Text() : Text();
        // (a sentence. Not every site is ours)
        if (why.empty() || why.size() > 200) why = "the site said " + std::to_string(a.status);
        return Way::Wrong;
    }

    void Logs::Loop() {
        std::vector<LogFile::Start> todo;
        std::unique_lock lock(gate);
        while (true) {
            if (dirty) { Write(lock); continue; }
            if (over) return;
            auto may = !quiet && takes && !never && kept.answer == Answer::On;
            auto now = Clock::Local();
            if (!may || now < due) {
                if (!may || std::isinf(due)) news.wait(lock);
                else news.wait_for(lock, std::chrono::milliseconds(static_cast<int64_t>(std::min(due - now, 1e6)) + 1));
                continue;
            }
            if (!looked) {
                looked = true;
                lock.unlock();
                try { todo = ToSend(); } catch (const std::exception&) { todo.clear(); }
                lock.lock();
                if (quiet) looked = false;
                continue;
            }
            if (todo.empty()) {
                looked = false;
                due = now + times.every;
                continue;
            }
            auto one = todo.front();
            if (Find(kept.starts, one.id) == kept.starts.end()) { todo.erase(todo.begin()); continue; }
            auto stop = going = std::make_shared<Net::Stop>();
            last = now;
            // a poke that comes meanwhile is for after this
            due = INFINITY;
            lock.unlock();
            auto way = Way::Wrong;
            uint64_t size = 0;
            Text why;
            try { way = Send(one, size, why, *stop); }
            catch (const std::exception& e) { why = e.what(); }
            if (stop->Is() && way != Way::Fine) way = Way::Off;
            lock.lock();
            going = nullptr;
            last = Clock::Local();
            if (way == Way::Off) {
                // looked at anew when it may go on: there is more to send by then
                looked = false;
                due = last + times.gap;
                continue;
            }
            if (way == Way::Wrong) {
                looked = false;
                due = last + times.waits[std::min(failures, times.waits.size() - 1)];
                // the first only: each line is something new to send
                if (!failures++) Log::Info("The log could not be sent: " + why);
                continue;
            }
            if (std::exchange(failures, 0)) Log::Info("Logs can be sent again");
            todo.erase(todo.begin());
            if (way == Way::None) never = true;
            else if (way == Way::TooLong) tooLong.insert(one.id);
            else if (auto s = Find(kept.starts, one.id); s != kept.starts.end()) { s->second = size; dirty = true; }
            // this look goes on with the next one. With none left it is over, and something may have come meanwhile
            if (todo.empty()) looked = false;
            due = todo.empty() && std::isinf(due) ? last + times.every : last + times.gap;
        }
    }
}
