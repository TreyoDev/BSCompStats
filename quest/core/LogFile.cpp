#include "LogFile.hpp"

#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <sstream>
#include <utility>

#include "Session.hpp"

namespace OneFifteen::Core {
    namespace fs = std::filesystem;
    static constexpr size_t MostLine = 4000, MostWaiting = 5000;

    static int64_t Now() { return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count(); }

    // ------------------------------------------------------------ text

    /// How many bytes the letter here takes. 0: it is none.
    static size_t LetterAt(std::string_view s, size_t i) {
        auto c = static_cast<unsigned char>(s[i]);
        size_t n = c < 0x80 ? 1 : c >= 0xc2 && c < 0xe0 ? 2 : c >= 0xe0 && c < 0xf0 ? 3 : c >= 0xf0 && c < 0xf5 ? 4 : 0;
        if (!n || i + n > s.size()) return 0;
        for (size_t k = 1; k < n; k++) if ((s[i + k] & 0xc0) != 0x80) return 0;
        auto second = n > 1 ? static_cast<unsigned char>(s[i + 1]) : 0;
        // written longer than needed, half of a pair, beyond the last one
        if ((c == 0xe0 && second < 0xa0) || (c == 0xed && second >= 0xa0) || (c == 0xf0 && second < 0x90) || (c == 0xf4 && second >= 0x90)) return 0;
        return n;
    }

    /// Only whole letters, and nothing that would move about in a terminal.
    static std::string Plain(std::string_view s) {
        std::string t;
        t.reserve(s.size());
        for (size_t i = 0; i < s.size();) {
            auto n = LetterAt(s, i);
            auto c = static_cast<unsigned char>(s[i]);
            if (!n) { t += '?'; i++; continue; }
            if (c == '\n') t += '\n';
            else if (c == '\r') {}
            else if (c < 0x20 || c == 0x7f) t += ' ';
            else t.append(s, i, n);
            i += n;
        }
        return t;
    }

    std::string LogFile::Line(Level level, int64_t time, std::string_view text) {
        if (text.size() > MostLine) {
            // not through the middle of a letter
            auto to = MostLine;
            while (to && (text[to] & 0xc0) == 0x80) to--;
            text = text.substr(0, to);
        }
        while (!text.empty() && (text.back() == '\n' || text.back() == '\r')) text.remove_suffix(1);
        auto seconds = static_cast<time_t>(time / 1000);
        tm t{};
        gmtime_r(&seconds, &t);
        char head[96];
        std::snprintf(head, sizeof head, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ %s ", t.tm_year + 1900, t.tm_mon + 1, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec, static_cast<int>(time % 1000),
            level == Info ? "INFO " : level == Warn ? "WARN " : "ERROR");
        std::string line = head;
        for (auto c : Plain(text)) {
            line += c;
            if (c == '\n') line += "    ";
        }
        return line + "\n";
    }

    static bool SameLetter(char a, char b) { return (a >= 'A' && a <= 'Z' ? a + 32 : a) == b; }

    std::string LogFile::Clean(std::string s, const std::string& key, std::string_view game) {
        constexpr auto npos = std::string::npos;
        if (!key.empty()) for (size_t i = 0; (i = s.find(key, i)) != npos; i += 3) s.replace(i, key.size(), "...");

        // any key of ours, also one that is not in use any more
        for (size_t i = 0; (i = s.find("of15_", i)) != npos; i += 3) {
            auto to = i + 5;
            while (to < s.size() && (std::isalnum(static_cast<unsigned char>(s[to])) || s[to] == '_' || s[to] == '-')) to++;
            if (to - i >= 13) s.replace(i, to - i, "...");
        }

        constexpr std::string_view bearer = "bearer ";
        for (size_t i = 0; true;) {
            auto at = std::search(s.begin() + static_cast<std::ptrdiff_t>(i), s.end(), bearer.begin(), bearer.end(), SameLetter);
            if (at == s.end()) break;
            i = static_cast<size_t>(at - s.begin()) + bearer.size();
            auto to = i;
            while (to < s.size() && static_cast<unsigned char>(s[to]) > ' ') to++;
            s.replace(i, to - i, "...");
        }

        // back to where a path begins: to what cannot be in one
        auto start = [&](size_t i) {
            while (i && std::string_view(" \t\n\"'()[]<>=,;|").find(s[i - 1]) == npos) i--;
            return i;
        };
        if (!game.empty()) for (size_t i = 0; (i = s.find(game, i)) != npos;) {
            auto from = start(i);
            // an address on the web is no path of ours
            if (i == from || (s[i - 1] != '/' && s[i - 1] != '\\') || s.substr(from, i - from).find("://") != npos) { i += game.size(); continue; }
            s.replace(from, i - 1 - from, "...");
            i = from + 4 + game.size();
        }
        // whoever built another mod is in its errors
        for (std::string_view home : {"/home/", "/Users/", "\\Users\\"}) for (size_t i = 0; (i = s.find(home, i)) != npos;) {
            i += home.size();
            auto to = s.find_first_of("/\\ \t\n\"'():", i);
            s.replace(i, (to == npos ? s.size() : to) - i, "...");
        }
        return s;
    }

    // ------------------------------------------------------------ said

    void LogFile::Add(Level level, std::string_view text) {
        // a disk that hangs is no reason to fill the memory
        if (added.load(std::memory_order_relaxed) - written.load(std::memory_order_relaxed) > MostWaiting) return;
        auto s = new Said{nullptr, Now(), level, std::string(text.substr(0, MostLine + 4))};
        added++;
        s->next = said.load(std::memory_order_relaxed);
        while (!said.compare_exchange_weak(s->next, s, std::memory_order_release, std::memory_order_relaxed)) {}
        sem_post(&news);
    }

    void LogFile::Flush(int ms) {
        auto want = added.load();
        auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
        while (thread.joinable() && written < want && std::chrono::steady_clock::now() < until) usleep(200);
    }

    void LogFile::Close() {
        Add(Info, Closed);
        Flush(1000);
    }

    LogFile::LogFile(size_t most, size_t end) : most(most), end(end), id(NewId()) { sem_init(&news, 0, 0); }

    LogFile::~LogFile() {
        over = true;
        sem_post(&news);
        if (thread.joinable()) thread.join();
        for (auto s = said.load(); s;) delete std::exchange(s, s->next);
        if (file >= 0) close(file);
        sem_destroy(&news);
    }

    // ------------------------------------------------------------ written, on the thread

    static std::string ReadEnd(const fs::path& p, size_t bytes) {
        std::error_code e;
        if (!fs::is_regular_file(p, e)) return {};
        std::ifstream f(p, std::ios::binary | std::ios::ate);
        if (!f) return {};
        auto size = static_cast<size_t>(std::max<std::streamoff>(0, f.tellg())), take = std::min(size, bytes);
        std::string s(take, 0);
        f.seekg(static_cast<std::streamoff>(size - take));
        f.read(s.data(), static_cast<std::streamsize>(take));
        s.resize(static_cast<size_t>(std::max<std::streamsize>(0, f.gcount())));
        return s;
    }

    void LogFile::Open(const fs::path& where) {
        if (thread.joinable()) return;
        folder = where;
        thread = std::thread([this] {
            Turn();
            while (true) {
                while (sem_wait(&news) && errno == EINTR) {}
                while (!sem_trywait(&news)) {}
                Write();
                if (over && !said.load()) return;
            }
        });
    }

    void LogFile::Turn() {
        std::error_code e;
        fs::create_directories(folder, e);
        auto before = ReadEnd(Of(0), 1 << 16);
        if (fs::exists(Of(0), e)) for (auto n = Old; n > 0; n--) if (fs::exists(Of(n - 1), e)) fs::rename(Of(n - 1), Of(n), e);
        // (still there: it could not be moved, and is gone on in, though not for ever)
        auto left = fs::exists(Of(0), e) ? fs::file_size(Of(0), e) : 0;
        size = e || left == static_cast<uintmax_t>(-1) ? 0 : static_cast<size_t>(left);
        file = open(Of(0).c_str(), O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
        Out(Line(Info, Now(), "Start " + id));
        turned = true;
        if (before.empty()) return;
        // which of the three was last says how it ended
        auto at = [&](std::string_view what) {
            auto i = before.rfind(" INFO  " + std::string(what) + "\n");
            return i == std::string::npos ? -1 : static_cast<int64_t>(i);
        };
        auto closed = at(Closed), asleep = at(Asleep), awake = at(Awake);
        if (closed > asleep && closed > awake) return;
        if (asleep > awake) Out(Line(Info, Now(), "Last time the game was ended while it slept"));
        else Out(Line(Warn, Now(), "Last time the game ended without closing"));
    }

    void LogFile::Write() {
        // the newest comes first
        Said* all = nullptr;
        uint64_t n = 0;
        for (auto s = said.exchange(nullptr, std::memory_order_acquire); s; n++) {
            auto next = s->next;
            s->next = all;
            all = s;
            s = next;
        }
        while (all) {
            auto s = std::exchange(all, all->next);
            Put(*s);
            delete s;
        }
        written += n;
    }

    void LogFile::Put(const Said& s) {
        if (s.text == last) { again++; return; }
        if (again) {
            auto n = std::exchange(again, 0);
            Put({nullptr, s.time, Info, "(the same " + std::to_string(n) + (n == 1 ? " more time)" : " more times)")});
        }
        last = s.text;
        auto ending = s.text == Closed || s.text == Asleep || s.text == Awake;
        // how it ended is always worth its few bytes, though not without an end
        if (size >= end + (ending ? 1 << 16 : 0)) return;
        if (size >= most && !full) {
            full = true;
            Out(Line(Info, s.time, "This log is long: only warnings and errors from here on"));
        }
        if (full && s.level == Info && !ending) return;
        Out(Line(s.level, s.time, s.text));
    }

    void LogFile::Out(std::string_view bytes) {
        size += bytes.size();
        while (file >= 0 && !bytes.empty()) {
            auto n = write(file, bytes.data(), bytes.size());
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) return;
            bytes.remove_prefix(static_cast<size_t>(n));
        }
    }

    // ------------------------------------------------------------ to be sent

    bool LogFile::IsId(std::string_view s) {
        if (s.size() != 36) return false;
        for (size_t i = 0; i < 36; i++) {
            auto dash = i == 8 || i == 13 || i == 18 || i == 23;
            if (dash ? s[i] != '-' : !((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return false;
        }
        return true;
    }

    std::vector<LogFile::Start> LogFile::Starts() const {
        constexpr std::string_view word = " INFO  Start ";
        constexpr size_t time = 24;
        std::vector<Start> all;
        for (auto n = Old; n >= 0; n--) {
            std::error_code e;
            if (!fs::is_regular_file(Of(n), e)) continue;
            std::ifstream f(Of(n), std::ios::binary);
            std::string head(time + word.size() + 37, 0);
            if (!f.read(head.data(), static_cast<std::streamsize>(head.size())) || head.back() != '\n' || head.compare(time, word.size(), word)) continue;
            auto name = head.substr(time + word.size(), 36);
            auto bytes = fs::file_size(Of(n), e);
            if (!e && IsId(name)) all.push_back({name, Of(n), bytes});
        }
        return all;
    }

    std::string LogFile::Whose(const fs::path& file) {
        constexpr std::string_view word = " INFO  This is ";
        std::string who;
        std::istringstream lines(ReadEnd(file, 4 << 20));
        for (std::string line; std::getline(lines, line);) {
            if (line.compare(std::min<size_t>(24, line.size()), word.size(), word)) continue;
            // as Session::Note writes it: "This is <name> (<id>), match". A name may have anything in it, so the last of these
            auto end = line.rfind("), match");
            auto begin = end == std::string::npos ? end : line.rfind('(', end);
            if (begin == std::string::npos || begin + 1 == end) continue;
            auto id = line.substr(begin + 1, end - begin - 1);
            if (id.find_first_of(" \t)") == std::string::npos) who = id;
        }
        return who;
    }

    std::string LogFile::Whole(const fs::path& file, const std::string& key, std::string_view game, uint64_t& size) {
        // (more than it ever gets: then it is not one of ours any more)
        auto text = ReadEnd(file, 4 << 20);
        size = text.size();
        return Clean(Plain(text), key, game);
    }
}
