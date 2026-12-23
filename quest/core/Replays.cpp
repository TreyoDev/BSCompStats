#include "Replays.hpp"

#include <algorithm>
#include <fstream>
#include <random>

#include "Files.hpp"
#include "Log.hpp"

namespace OneFifteen::Core {
    namespace fs = std::filesystem;
    static constexpr uint64_t MostFile = 32 << 20, MostKept = 500 << 20;

    Replays::Replays(const fs::path& root, const std::string& server, const Store& store, std::vector<int> waits)
        : dir(root / "replays"), base(Files::Beside(server)), store(store), waits(std::move(waits)) {
        std::error_code e;
        fs::create_directories(dir, e);
        thread = std::thread([this] { Loop(); });
    }

    Replays::~Replays() {
        {
            std::lock_guard lock(gate);
            over = true;
            if (going) going->Now();
        }
        news.notify_all();
        thread.join();
    }

    void Replays::Save(const Text& runId, std::span<const uint8_t> file) {
        if (runId.empty() || runId.find('/') != Text::npos || runId[0] == '.') return;
        {
            std::lock_guard lock(pair);
            Replace(dir / (runId + ".send"), {});
            Replace(dir / (runId + ".bsor"), file);
        }
        Log::Info("The replay of " + runId + " is on this device: " + std::to_string(file.size()) + " bytes");
        Tidy();
        Poke();
    }

    void Replays::Quiet(bool song) {
        {
            std::lock_guard lock(gate);
            if (quiet == song) return;
            quiet = song;
            if (song && going) going->Now();
        }
        news.notify_all();
    }

    void Replays::Poke() {
        { std::lock_guard lock(gate); poked = true; }
        news.notify_all();
    }

    std::vector<Text> Replays::ToSend() const {
        std::vector<Text> all;
        std::error_code e;
        for (auto& f : fs::directory_iterator(dir, e)) if (f.path().extension() == ".send") all.push_back(f.path().stem().string());
        return all;
    }

    /// Those still to be sent stay for 30 days, of the others the newest 500 MB.
    void Replays::Tidy() {
        std::error_code e;
        std::vector<std::pair<fs::file_time_type, fs::path>> sent;
        for (auto& f : fs::directory_iterator(dir, e)) {
            auto p = f.path();
            auto when = fs::last_write_time(p, e);
            if (e) continue;
            auto mark = p, file = p;
            mark.replace_extension(".send");
            file.replace_extension(".bsor");
            if (p.extension() == ".send") {
                if (fs::file_time_type::clock::now() - when > std::chrono::hours(24 * 30)) fs::remove(p, e);
            } else if (p.extension() == ".bsor" && !fs::exists(mark, e)) sent.push_back({when, p});
        }
        std::sort(sent.rbegin(), sent.rend());
        uint64_t all = 0;
        for (auto& [_, p] : sent) {
            all += fs::file_size(p, e);
            if (all > MostKept) fs::remove(p, e);
        }
    }

    void Replays::Loop() {
        try { Tidy(); } catch (const std::exception&) {}
        std::minstd_rand random{std::random_device{}()};
        size_t tries = 0;
        std::unique_lock lock(gate);
        while (!over) {
            news.wait(lock, [this] { return over || (!quiet && poked); });
            if (over) return;
            poked = false;
            tries = 0;
            // until all is sent, a song comes, or something new
            while (!over && !quiet) {
                going = std::make_shared<Net::Stop>();
                lock.unlock();
                auto done = false;
                try { done = Round(); }
                catch (const std::exception& e) { if (!tries) Log::Info(std::string("A replay is not sent yet: ") + e.what()); }
                lock.lock();
                going = nullptr;
                if (poked) { poked = false; tries = 0; continue; }
                if (done) break;
                if (quiet) { poked = true; break; }
                auto ms = waits[std::min(tries++, waits.size() - 1)];
                ms = static_cast<int>(ms * (0.75 + (random() % 1000) / 2000.0));
                news.wait_for(lock, std::chrono::milliseconds(ms), [this] { return over || quiet || poked; });
                if (poked) { poked = false; tries = 0; }
                if (quiet) { poked = true; break; }
            }
        }
    }

    /// True when nothing is left that could be sent now.
    bool Replays::Round() {
        if (store.Key().empty()) return true;
        auto done = true;
        for (auto& run : ToSend()) {
            // its result goes first; when that is confirmed we are poked
            if (store.Waiting(run)) continue;
            auto mark = dir / (run + ".send");
            std::error_code e;
            {
                std::lock_guard lock(pair);
                if (!fs::exists(dir / (run + ".bsor"), e)) { fs::remove(mark, e); continue; }
            }
            if (Send(run)) fs::remove(mark, e);
            else done = false;
        }
        return done;
    }

    /// True when the server has given its last word on it.
    bool Replays::Send(const Text& run) {
        std::shared_ptr<Net::Stop> stop;
        { std::lock_guard lock(gate); stop = going; }
        auto ask = [&](Net::Request& r) -> Text {
            r.url = base + "/replays/" + run;
            r.headers["Authorization"] = "Bearer " + store.Key();
            auto a = Net::Fetch(r, *stop);
            rapidjson::Document d;
            if (!Parse(d, a.body)) return "";
            auto status = Read(&d)["status"].Text();
            if (status == "not-kept") Log::Info("The server does not keep the replay of " + run + ": " + Read(&d)["reason"].Text());
            return status;
        };
        auto last = [](const Text& s) { return s == "kept" || s == "not-kept"; };
        Net::Request get;
        auto said = ask(get);
        if (said != "wanted") return last(said);

        std::ifstream f(dir / (run + ".bsor"), std::ios::binary);
        Net::Bytes file(std::istreambuf_iterator<char>(f), {});
        if (file.empty() || file.size() > MostFile) {
            Log::Warn("The replay of " + run + " cannot be sent: " + std::to_string(file.size()) + " bytes");
            return true;
        }
        Log::Info("Sending the replay of " + run);
        Net::Request put;
        put.method = "PUT";
        put.headers["Content-Type"] = "application/octet-stream";
        put.headers["X-Sha256"] = Net::Sha256(file);
        put.body = file;
        said = ask(put);
        if (said == "kept") Log::Info("The replay of " + run + " is on the server");
        return last(said);
    }
}
