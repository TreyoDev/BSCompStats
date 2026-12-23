#include "Files.hpp"

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#include <zlib.h>

#include <algorithm>
#include <cstring>
#include <fstream>

#include "Clock.hpp"
#include "Log.hpp"

namespace OneFifteen::Core {
    namespace fs = std::filesystem;
    static constexpr uint64_t MostFile = 200 << 20, MostAll = 500 << 20;

    // ------------------------------------------------------------ zip

    namespace {
        struct Mapped {
            const uint8_t* at = nullptr;
            size_t size = 0;
            explicit Mapped(const fs::path& p) {
                auto f = open(p.c_str(), O_RDONLY | O_CLOEXEC);
                struct stat s{};
                if (f >= 0 && !fstat(f, &s) && s.st_size > 0) {
                    auto m = mmap(nullptr, s.st_size, PROT_READ, MAP_PRIVATE, f, 0);
                    if (m != MAP_FAILED) { at = static_cast<const uint8_t*>(m); size = s.st_size; }
                }
                if (f >= 0) close(f);
            }
            ~Mapped() { if (at) munmap(const_cast<uint8_t*>(at), size); }
            uint32_t Number(uint64_t o, int bytes) const {
                if (o + bytes > size) throw std::runtime_error("the zip is damaged");
                uint32_t n = 0;
                for (int i = bytes; i--;) n = n << 8 | at[o + i];
                return n;
            }
        };
    }

    static void Extract(const uint8_t* from, uint32_t packed, uint32_t whole, int method, uint32_t sum, const fs::path& to) {
        std::ofstream f(to, std::ios::binary);
        uint32_t crc = 0;
        uint64_t got = 0;
        auto put = [&](const uint8_t* b, size_t n) {
            got += n;
            if (got > whole) throw std::runtime_error("the zip is damaged");
            crc = static_cast<uint32_t>(crc32(crc, b, static_cast<uInt>(n)));
            f.write(reinterpret_cast<const char*>(b), static_cast<std::streamsize>(n));
        };
        if (method == 0) put(from, packed);
        else if (method == 8) {
            z_stream z{};
            if (inflateInit2(&z, -MAX_WBITS) != Z_OK) throw std::runtime_error("no memory to unpack");
            std::unique_ptr<z_stream, int (*)(z_stream*)> end(&z, inflateEnd);
            z.next_in = const_cast<uint8_t*>(from);
            z.avail_in = packed;
            std::vector<uint8_t> out(1 << 16);
            int r;
            do {
                z.next_out = out.data();
                z.avail_out = static_cast<uInt>(out.size());
                r = inflate(&z, Z_NO_FLUSH);
                if (r != Z_OK && r != Z_STREAM_END) throw std::runtime_error("the zip is damaged");
                put(out.data(), out.size() - z.avail_out);
            } while (r != Z_STREAM_END);
        } else throw std::runtime_error("the zip is packed in a way we do not know");
        f.flush();
        if (!f) throw std::runtime_error("could not write " + to.filename().string());
        if (got != whole || crc != sum) throw std::runtime_error("the zip is damaged");
    }

    void Unzip(const fs::path& zip, const fs::path& to) {
        Mapped z(zip);
        // its directory is at the end, behind a comment of 65535 bytes at most
        auto end = static_cast<int64_t>(z.size) - 22;
        auto stop = std::max<int64_t>(0, end - 65535);
        while (end >= stop && z.Number(end, 4) != 0x06054b50) end--;
        if (end < stop) throw std::runtime_error("that is not a zip");
        auto count = z.Number(end + 10, 2);
        uint64_t at = z.Number(end + 16, 4), all = 0;
        auto files = 0;
        for (uint32_t i = 0; i < count; i++) {
            if (z.Number(at, 4) != 0x02014b50) throw std::runtime_error("the zip is damaged");
            auto flags = z.Number(at + 8, 2);
            auto method = static_cast<int>(z.Number(at + 10, 2));
            auto sum = z.Number(at + 16, 4), packed = z.Number(at + 20, 4), whole = z.Number(at + 24, 4);
            auto nameSize = z.Number(at + 28, 2);
            uint64_t here = z.Number(at + 42, 4);
            if (at + 46 + nameSize > z.size) throw std::runtime_error("the zip is damaged");
            std::string name(reinterpret_cast<const char*>(z.at + at + 46), nameSize);
            at += 46 + nameSize + z.Number(at + 30, 2) + z.Number(at + 32, 2);
            // a name with a path in it has no business here
            if (name.empty() || name == "." || name == ".." || name.find_first_of(std::string_view("/\\:\0", 4)) != std::string::npos) continue;
            all += whole;
            if (whole > MostFile || all > MostAll) throw std::runtime_error("the map is too large");
            if (flags & 1) throw std::runtime_error("the zip has a password");
            if (z.Number(here, 4) != 0x04034b50) throw std::runtime_error("the zip is damaged");
            here += 30 + z.Number(here + 26, 2) + z.Number(here + 28, 2);
            if (here + packed > z.size) throw std::runtime_error("the zip is damaged");
            Extract(z.at + here, packed, whole, method, sum, to / name);
            files++;
        }
        if (!files) throw std::runtime_error("there is nothing in the zip");
    }

    bool Fits(std::string_view p) {
        auto At = [&](size_t o) -> uint64_t { return static_cast<uint8_t>(p[o]) << 8 | static_cast<uint8_t>(p[o + 1]); };
        auto Good = [](uint64_t w, uint64_t h) { return w && h && w < 1 << 20 && h < 1 << 20 && w * h <= 4096 * 4096; };
        if (p.size() < 24) return false;
        if (At(0) == 0x8950 && At(2) == 0x4e47) return Good(At(16) << 16 | At(18), At(20) << 16 | At(22));
        if (At(0) != 0xffd8) return false;
        // one part after the other, until the one that says how large it is
        for (size_t o = 2; o + 9 <= p.size() && At(o) >> 8 == 0xff;) {
            auto kind = At(o) & 255;
            if (kind == 0xff) { o++; continue; }
            if (kind >= 0xc0 && kind <= 0xcf && kind != 0xc4 && kind != 0xc8 && kind != 0xcc) return Good(At(o + 7), At(o + 5));
            o += 2 + At(o + 2);
        }
        return false;
    }

    // ------------------------------------------------------------ from the server

    std::string Files::Beside(const std::string& server) {
        // ws://host/mod/ws and wss://host/mod/ws: the same place over http and https
        if (server.compare(0, 2, "ws")) throw Net::Error("not an address");
        return "http" + server.substr(2, server.rfind('/') - 2);
    }

    Files::Files(const std::string& server, std::function<std::string()> key, fs::path temp) : base(Beside(server)), key(std::move(key)), temp(std::move(temp)) {
        // what an earlier game that was closed in the middle left
        std::error_code e;
        fs::remove_all(this->temp, e);
        fs::create_directories(this->temp, e);
    }

    void Files::Map(const std::string& hash, const fs::path& folder, std::function<void(int)> percent, std::function<void(std::string)> done) {
        auto mine = std::make_shared<Net::Stop>();
        {
            std::lock_guard lock(gate);
            if (map) map->Now();
            map = mine;
        }
        maps.Do([=, this] {
            auto zip = temp / (hash + ".zip"), part = temp / hash;
            std::error_code e;
            auto tidy = [&] { fs::remove(zip, e); fs::remove_all(part, e); };
            tidy();
            std::string failed;
            auto began = Clock::Local();
            uint64_t bytes = 0;
            auto after = [&] { return " after " + std::to_string(bytes) + " bytes and " + Log::Ms(Clock::Local() - began); };
            Log::Info("Downloading map " + hash);
            try {
                failed = "The map could not be downloaded.";
                std::ofstream f(zip, std::ios::binary);
                Net::Request r;
                r.url = base + "/maps/" + hash + ".zip";
                r.headers["Authorization"] = "Bearer " + key();
                r.sink = [&](std::span<const uint8_t> b) {
                    if ((bytes += b.size()) > MostFile) throw Net::Error("the map is too large");
                    if (!f.write(reinterpret_cast<const char*>(b.data()), static_cast<std::streamsize>(b.size()))) { failed = "The map could not be saved."; throw Net::Error("the disk is full"); }
                };
                auto said = -1;
                percent(0);
                r.progress = [&](uint64_t got, uint64_t all) {
                    auto p = all ? static_cast<int>(got * 100 / all) / 5 * 5 : 0;
                    if (p != said) percent(said = p);
                };
                auto a = Net::Fetch(r, *mine);
                f.close();
                if (a.status != 200) throw Net::Error("the server said " + std::to_string(a.status));
                Log::Info("Map " + hash + " downloaded in " + Log::Ms(Clock::Local() - began) + ", " + std::to_string(bytes) + " bytes");

                failed = "The map could not be saved.";
                // beside its place first, so a crash never leaves half a map where the game looks
                fs::create_directories(part);
                Unzip(zip, part);
                if (!fs::exists(folder, e)) {
                    fs::create_directories(folder.parent_path());
                    fs::rename(part, folder);
                } else for (auto& x : fs::directory_iterator(part)) fs::rename(x.path(), folder / x.path().filename());
                failed.clear();
            } catch (const std::exception& x) { Log::Warn("Map " + hash + (mine->Is() ? " was broken off" : "") + after() + ": " + x.what()); }
            tidy();
            done(failed);
        });
    }

    void Files::StopMap() {
        std::lock_guard lock(gate);
        if (map) map->Now();
    }

    void Files::Picture(const std::string& path, std::function<void(std::string)> done) {
        std::shared_ptr<Net::Stop> mine;
        {
            std::lock_guard lock(gate);
            mine = this->picture;
        }
        pictures.Do([=, this] {
            std::string picture;
            if (!mine->Is()) try {
                Net::Request r;
                r.url = base + "/" + path;
                r.headers["Authorization"] = "Bearer " + key();
                r.sink = [&](std::span<const uint8_t> b) {
                    if (picture.size() + b.size() > 8 << 20) throw Net::Error("the picture is too large");
                    picture.append(reinterpret_cast<const char*>(b.data()), b.size());
                };
                auto a = Net::Fetch(r, *mine);
                if (a.status != 200) picture.clear();
                else if (!Fits(picture)) throw Net::Error("not a picture to open");
            } catch (const std::exception& x) { picture.clear(); Log::Info(path + ": " + x.what()); }
            done(std::move(picture));
        });
    }

    void Files::StopPictures() {
        std::lock_guard lock(gate);
        picture->Now();
        picture = std::make_shared<Net::Stop>();
    }

    // the server's word, and it becomes part of an address
    static std::string Escaped(const std::string& id) {
        if (id.empty() || id.size() > 64 || id.find_first_not_of('.') == std::string::npos) throw Net::Error("not an id");
        std::string all;
        for (auto c : id) {
            if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || std::string_view("-_.~").find(c) != std::string_view::npos) { all += c; continue; }
            char hex[4];
            std::snprintf(hex, sizeof hex, "%%%02X", static_cast<unsigned char>(c));
            all += hex;
        }
        return all;
    }

    void Files::Play(const std::string& matchMap, const std::string& player, std::function<void(std::vector<std::unique_ptr<const Piece>>)> done) {
        std::shared_ptr<Net::Stop> mine;
        size_t which;
        {
            std::lock_guard lock(gate);
            mine = play;
            which = nextPlay++ % std::size(plays);
        }
        plays[which].Do([=, this] {
            std::vector<std::unique_ptr<const Piece>> read;
            if (!mine->Is()) try {
                Net::Request r;
                r.url = base + "/plays/" + Escaped(matchMap) + "/" + Escaped(player);
                r.headers["Authorization"] = "Bearer " + key();
                std::vector<uint8_t> all;
                r.sink = [&](std::span<const uint8_t> b) {
                    if (all.size() + b.size() > MostPlay) throw Net::Error("the play is too large");
                    all.insert(all.end(), b.begin(), b.end());
                };
                auto a = Net::Fetch(r, *mine);
                if (a.status != 200) throw Net::Error("the server said " + std::to_string(a.status));
                read = Piece::All(all);
                if (read.empty()) throw Net::Error("it cannot be read");
            } catch (const std::exception& x) { if (!mine->Is()) Log::Warn(std::string("A play is not to be had: ") + x.what()); }
            if (mine->Is()) read.clear();
            done(std::move(read));
        });
    }

    void Files::StopPlays() {
        std::lock_guard lock(gate);
        play->Now();
        play = std::make_shared<Net::Stop>();
    }
}
