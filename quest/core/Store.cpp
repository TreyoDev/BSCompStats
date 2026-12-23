#include "Store.hpp"

#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstring>
#include <fstream>
#include <iterator>

#include "Log.hpp"

namespace OneFifteen::Core {
    namespace fs = std::filesystem;

    void Replace(const fs::path& path, std::span<const uint8_t> bytes) {
        auto part = path;
        part += ".new";
        auto fail = [&](int file) {
            auto why = std::string(std::strerror(errno));
            if (file >= 0) close(file);
            unlink(part.c_str());
            throw std::runtime_error("could not write " + path.filename().string() + ": " + why);
        };
        auto f = open(part.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
        if (f < 0) fail(f);
        while (!bytes.empty()) {
            auto n = write(f, bytes.data(), bytes.size());
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) fail(f);
            bytes = bytes.subspan(n);
        }
        if (fsync(f)) fail(f);
        close(f);
        if (rename(part.c_str(), path.c_str())) fail(-1);
    }
    static std::span<const uint8_t> Span(const Text& s) { return {reinterpret_cast<const uint8_t*>(s.data()), s.size()}; }
    static Text ReadAll(const fs::path& p) {
        std::ifstream f(p, std::ios::binary);
        return {std::istreambuf_iterator<char>(f), {}};
    }

    Choice::Choice(fs::path f) : file(std::move(f)), word(ReadAll(file)) { word.resize(std::min(word.size(), word.find_first_not_of("abcdefghijklmnopqrstuvwxyz"))); }
    void Choice::Set(const Text& to) {
        word = to;
        worker.Do([file = file, to] { Replace(file, Span(to + "\n")); });
    }

    Store::Store(const fs::path& dir, Worker& worker) : keyFile(dir / "device.key"), results(dir / "results"), worker(worker) {
        std::error_code e;
        fs::create_directories(results, e);
        if (e) Log::Warn("Could not make " + results.string() + ": " + e.message());
        key = ReadAll(keyFile);
        std::erase_if(key, [](unsigned char c) { return c <= ' '; });
        for (auto& f : fs::directory_iterator(results, e)) {
            if (f.path().extension() != ".json") continue;
            if (auto r = Result::From(ReadAll(f.path()))) unsent[r->id] = *r;
            else Log::Warn("A saved result could not be read: " + f.path().filename().string());
        }
    }

    Text Store::Key() const { std::lock_guard lock(gate); return key; }

    void Store::SaveKey(const Text& value) {
        { std::lock_guard lock(gate); key = value; }
        worker.Do([this, value] { Replace(keyFile, Span(value)); });
    }

    std::vector<Result> Store::Unsent() const {
        std::vector<Result> all;
        { std::lock_guard lock(gate); for (auto& [_, r] : unsent) all.push_back(r); }
        std::sort(all.begin(), all.end(), [](auto& a, auto& b) { return a.endedAt < b.endedAt; });
        return all;
    }
    bool Store::Waiting(const Text& runId) const {
        std::lock_guard lock(gate);
        return std::any_of(unsent.begin(), unsent.end(), [&](auto& u) { return u.second.runId == runId; });
    }

    void Store::Add(const Result& r, std::function<void()> then) {
        { std::lock_guard lock(gate); unsent[r.id] = r; }
        worker.Do([this, r, then = std::move(then)] {
            try { Replace(FileOf(r.id), Span(r.Json())); }
            catch (...) { then(); throw; }
            then();
        });
    }

    void Store::Confirmed(const Text& id) {
        { std::lock_guard lock(gate); if (!unsent.erase(id)) return; }
        worker.Do([this, id] { std::error_code e; fs::remove(FileOf(id), e); });
    }
}
