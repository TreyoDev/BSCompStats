#include "Updates.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <iterator>

#include "Clock.hpp"
#include "Log.hpp"
#include "Store.hpp"
#include "mbedtls/base64.h"
#include "mbedtls/rsa.h"
#include "mbedtls/sha256.h"

namespace OneFifteen::Core {
    namespace fs = std::filesystem;
    // the answer; the version that has still to show that it works, and how often it was started; the one that did not; the file of the one before
    static constexpr auto Answer = "updates.txt", Trial = "update-trial.txt", Refused = "update-refused.txt", Before = "update-before.bin", Part = "update.part";
    static constexpr int64_t Most = 32 << 20;
    static constexpr int Starts = 2, Redirects = 5;

    static std::span<const uint8_t> Span(std::string_view s) { return {reinterpret_cast<const uint8_t*>(s.data()), s.size()}; }
    static std::string ReadAll(const fs::path& p) {
        std::ifstream f(p, std::ios::binary);
        return {std::istreambuf_iterator<char>(f), {}};
    }
    static Text Line(const fs::path& p) {
        auto s = ReadAll(p);
        return s.substr(0, s.find('\n'));
    }
    static void Remove(const fs::path& p) { std::error_code e; fs::remove(p, e); }

    // ------------------------------------------------------------ what a release says

    static std::optional<std::array<int, 3>> Numbers(const Text& v) {
        std::array<int, 3> n{};
        size_t part = 0, digits = 0;
        for (auto c : v) {
            if (c == '.' && digits && part < 2) { part++; digits = 0; }
            else if (c >= '0' && c <= '9' && ++digits <= 6) n[part] = n[part] * 10 + (c - '0');
            else return {};
        }
        return part == 2 && digits ? std::optional(n) : std::nullopt;
    }
    bool Updates::Newer(const Text& a, const Text& than) {
        auto x = Numbers(a), y = Numbers(than);
        return x && y && *x > *y;
    }

    static void Check(std::string_view said, std::string_view signature, const std::string& key) {
        struct Rsa {
            mbedtls_rsa_context c;
            Rsa() { mbedtls_rsa_init(&c); }
            ~Rsa() { mbedtls_rsa_free(&c); }
        } rsa;
        uint8_t n[1024], sum[32];
        const uint8_t e[] = {1, 0, 1};
        size_t size = 0;
        if (mbedtls_base64_decode(n, sizeof n, &size, reinterpret_cast<const uint8_t*>(key.data()), key.size()) || mbedtls_rsa_import_raw(&rsa.c, n, size, nullptr, 0, nullptr, 0, nullptr, 0, e, sizeof e) ||
            mbedtls_rsa_complete(&rsa.c) || mbedtls_rsa_check_pubkey(&rsa.c)) throw std::runtime_error("the key makes no sense");
        // (the whole block that has to come out is made and compared: nothing of what comes out is read)
        if (signature.size() != size || mbedtls_sha256(Span(said).data(), said.size(), sum, 0) ||
            mbedtls_rsa_rsassa_pkcs1_v15_verify(&rsa.c, MBEDTLS_MD_SHA256, sizeof sum, sum, Span(signature).data())) throw std::runtime_error("it is not signed by us");
    }

    Updates::Release Updates::Release::From(std::string_view said, std::string_view signature, const std::string& key) {
        Check(said, signature, key);
        rapidjson::Document d;
        if (!Parse(d, said)) throw std::runtime_error("it says nothing");
        Release r{Read(&d)["version"].Text(), {}};
        Read(&d)["files"].EachField([&](const std::string& of, Read p) { r.files[of] = {p["name"].Text(), p["sha256"].Text(), p["size"].Whole()}; });
        return r;
    }

    // ------------------------------------------------------------ a new version's first starts

    Updates::Start Updates::Begins(const fs::path& dir, const fs::path& installed, const Text& version) {
        auto trial = Line(dir / Trial);
        if (trial.empty()) return {};
        auto space = trial.find(' ');
        // it was put there by hand since, or never came
        if (trial.substr(0, space) != version) { Remove(dir / Trial); return {}; }
        auto starts = space == Text::npos ? 0 : std::atoi(trial.c_str() + space);
        if (starts < Starts) {
            Replace(dir / Trial, Span(version + " " + std::to_string(starts + 1) + "\n"));
            return {false, "The first start of " + version + (starts ? ", once more: the last one did not get to the menu" : "")};
        }
        if (installed.empty() || !fs::exists(dir / Before)) { Remove(dir / Trial); return {false, "There is no version to go back to"}; }
        // said first: else it would be fetched again
        Replace(dir / Refused, Span(version + "\n"));
        fs::rename(dir / Before, installed);
        Remove(dir / Trial);
        return {true, version + " did not get to the menu twice. The version before is back from the next start on, and this one stays off"};
    }

    // ------------------------------------------------------------ from the game's thread

    Updates::Updates(Setup setup) : it(std::move(setup)) {
        std::error_code e;
        if (fs::exists(it.dir / Answer, e)) choice = Line(it.dir / Answer) == "on" ? "on" : "off";
        refused = Line(it.dir / Refused);
    }
    void Updates::Go() { if (!thread.joinable()) thread = std::thread([this] { Loop(); }); }
    Updates::~Updates() {
        {
            std::lock_guard lock(gate);
            over = true;
            if (going) going->Now();
        }
        news.notify_all();
        if (thread.joinable()) thread.join();
    }

    void Updates::Set(bool on) {
        {
            std::lock_guard lock(gate);
            auto now = on ? "on" : "off";
            if (choice == now) return;
            choice = now;
            dirty = true;
            if (on) { again = true; refused.clear(); }
            else {
                once = fetching = false;
                if (going) going->Now();
            }
        }
        news.notify_all();
        Log::Info(Text("Updates by itself: ") + (on ? "on" : "off"));
    }

    MaybeText Updates::Doing() const {
        std::lock_guard lock(gate);
        if (ready && ready == newest) return {};
        return fetching ? MaybeText("now") : once && failed ? MaybeText("failed") : MaybeText();
    }

    void Updates::Now() {
        {
            std::lock_guard lock(gate);
            if (!Can() || fetching || (ready && ready == newest)) return;
            once = fetching = again = true;
            failed = false;
            refused.clear();
        }
        news.notify_all();
        Log::Info("Pressed: update now");
        Changed();
    }

    void Updates::Peek() {
        {
            std::lock_guard lock(gate);
            if (Clock::Local() - looked < it.fresh) return;
            again = true;
        }
        news.notify_all();
    }

    void Updates::Fetching(bool on) {
        {
            std::lock_guard lock(gate);
            if (fetching == on) return;
            fetching = on;
        }
        Changed();
    }

    void Updates::Allow(bool now) {
        // in a song that is all there is to it
        if (allowed == now) return;
        {
            std::lock_guard lock(gate);
            allowed = now;
            if (!now && going) going->Now();
        }
        news.notify_all();
    }

    // ------------------------------------------------------------ on its own thread

    void Updates::Loop() {
        auto next = Clock::Local() + it.settle;
        auto settled = false;
        size_t failures = 0;
        std::unique_lock lock(gate);
        while (true) {
            if (dirty) {
                dirty = false;
                lock.unlock();
                Write();
                lock.lock();
                continue;
            }
            if (over) return;
            if (std::exchange(again, false) && settled) { next = 0; failures = 0; }
            auto now = Clock::Local();
            if (!allowed || now < next) {
                if (!allowed) news.wait(lock);
                else news.wait_for(lock, std::chrono::milliseconds(static_cast<int64_t>(std::min(next - now, 1e6)) + 1));
                continue;
            }
            if (!settled) {
                // the menu is there and stays: this version works, and the one before is not needed any more
                settled = true;
                lock.unlock();
                for (auto f : {Trial, Before, Part}) Remove(it.dir / f);
                lock.lock();
                continue;
            }
            auto stop = going = std::make_shared<Net::Stop>();
            lock.unlock();
            Text why;
            try { Look(*stop); }
            catch (const std::exception& e) { why = e.what(); if (why.empty()) why = "something unknown"; }
            lock.lock();
            going = nullptr;
            // it was told to stop, and goes on when it may
            if (!why.empty() && stop->Is()) continue;
            if (why.empty()) failures = 0;
            else if (!failures++) Log::Info("No update: " + why);
            next = Clock::Local() + (failures ? it.waits[std::min(failures, it.waits.size()) - 1] : it.every);
            if (why.empty()) looked = Clock::Local();
            // (unless it was asked for in the meantime)
            if (again) continue;
            failed = !why.empty() || (newest && refused == *newest);
            lock.unlock();
            Fetching(false);
            lock.lock();
        }
    }

    std::string Updates::Get(const Text& path, size_t most, Net::Stop& stop) const {
        auto url = it.home + path;
        for (auto i = 0; i <= Redirects; i++) {
            std::string all;
            Net::Request r;
            r.url = url;
            r.sink = [&](std::span<const uint8_t> b) {
                if (all.size() + b.size() > most) throw std::runtime_error("more than there should be");
                all.append(reinterpret_cast<const char*>(b.data()), b.size());
            };
            auto a = Net::Fetch(r, stop);
            if (stop.Is()) throw std::runtime_error("stopped");
            if (a.status == 200) return all;
            auto to = a.headers["location"];
            if (a.status < 301 || a.status > 308 || a.status == 304 || to.empty()) throw std::runtime_error("the answer was " + std::to_string(a.status));
            if (to[0] == '/' && !to.starts_with("//")) to = url.substr(0, url.find('/', url.find("://") + 3)) + to;
            // encrypted once, encrypted to the end
            if (!to.starts_with(it.home.starts_with("https://") ? "https://" : "http")) throw std::runtime_error("it leads to no place we go to");
            url = to.substr(0, to.find('#'));
        }
        throw std::runtime_error("it leads around in circles");
    }

    void Updates::Look(Net::Stop& stop) {
        auto said = Get("latest/download/update.json", 64 << 10, stop);
        auto r = Release::From(said, Get("latest/download/update.sig", 4096, stop), it.key);
        if (!Newer(r.version, it.version)) return;
        auto piece = r.files.find(it.platform);
        if (piece == r.files.end()) return Log::Info("Version " + r.version + " is not for this game");
        auto& p = piece->second;
        auto fresh = false, wanted = false;
        {
            std::lock_guard lock(gate);
            fresh = newest != r.version;
            newest = r.version;
            wanted = Can() && Wanted() && ready != r.version && refused != r.version;
        }
        if (fresh) { Log::Info("There is a newer version: " + r.version); Changed(); }
        if (!wanted) return;
        Fetching(true);
        if (p.size <= 0 || p.size > Most || p.name.empty() || p.name.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-") != Text::npos) throw std::runtime_error("a file that cannot be right");
        auto data = Get("download/v" + r.version + "/" + p.name, static_cast<size_t>(p.size), stop);
        if (static_cast<int64_t>(data.size()) != p.size || Net::Sha256(Span(data)) != p.sha256) throw std::runtime_error("the file is not the one that was signed");
        {
            std::lock_guard lock(gate);
            if (!Wanted() || stop.Is()) throw std::runtime_error("stopped");
        }
        try { Install(r.version, data); }
        catch (const std::exception& e) {
            Log::Warn("Version " + r.version + " could not be put in its place: " + e.what());
            std::lock_guard lock(gate);
            refused = r.version;
            return;
        }
        { std::lock_guard lock(gate); ready = r.version; }
        Log::Info("Version " + r.version + " is used from the next start on");
        Changed();
    }

    /// Whole on the disk and read again first, and then in one step: the loader finds the old one or the new one.
    void Updates::Install(const Text& version, std::string_view data) {
        auto part = it.dir / Part;
        try {
            if (!Ready()) {
                // what runs now, for the way back
                auto old = ReadAll(it.installed);
                if (old.empty()) throw std::runtime_error("the one in use cannot be read");
                Replace(it.dir / Before, Span(old));
                if (ReadAll(it.dir / Before) != old) throw std::runtime_error("the one in use could not be kept");
            }
            Replace(part, Span(data));
            if (ReadAll(part) != data) throw std::runtime_error("it is not whole on the disk");
            Replace(it.dir / Trial, Span(version + " 0\n"));
            fs::rename(part, it.installed);
        } catch (...) {
            Remove(part);
            // (one that waits already goes on waiting, with the way back)
            if (auto waits = Ready()) { try { Replace(it.dir / Trial, Span(*waits + " 0\n")); } catch (const std::exception&) {} }
            else { Remove(it.dir / Trial); Remove(it.dir / Before); }
            throw;
        }
    }

    void Updates::Write() {
        auto now = Choice().value_or("off");
        try { Replace(it.dir / Answer, Span(now + "\n")); }
        catch (const std::exception& e) { Log::Warn(Text("Whether to update could not be written: ") + e.what()); }
        if (now == "on") return Remove(it.dir / Refused);
        if (Ready()) TakeBack();
    }

    /// What waits for the next start is not wanted any more.
    void Updates::TakeBack() {
        try { fs::rename(it.dir / Before, it.installed); }
        catch (const std::exception& e) { return Log::Warn(Text("The version before could not be put back: ") + e.what()); }
        Remove(it.dir / Trial);
        { std::lock_guard lock(gate); ready.reset(); }
        Log::Info("The new version is not used after all");
        Changed();
    }
}
