#pragma once
#include <semaphore.h>

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace OneFifteen::Core {
    /// Our own log: log.txt in its folder, and the ten before it. Adding a line takes no lock and touches no disk: a thread of its own
    /// writes, at once, so that what was said before a crash is there after it.
    class LogFile {
    public:
        enum Level { Info, Warn, Error };
        /// From `most` on only warnings and errors, from `end` on nothing.
        explicit LogFile(size_t most = 1 << 20, size_t end = 3 << 19) ;
        ~LogFile();
        LogFile(const LogFile&) = delete;

        /// Any thread, also before Open: it is kept until then.
        void Add(Level level, std::string_view text);
        /// Makes room for a new one, and begins to write. Once.
        void Open(const std::filesystem::path& folder);
        /// Waits until what has been said is in the file, but no longer than this. Not for the game's thread, but while the game itself still loads.
        void Flush(int ms);
        /// The game closes, as it should.
        void Close();
        /// The headset puts the game to sleep, or wakes it. A game that is closed on a Quest often gets no more than that.
        void Sleeps(bool asleep) { Add(Info, asleep ? Asleep : Awake); }

        /// What this start of the game is called: the first line of the file, and the name the log has on a site.
        const std::string& Id() const { return id; }
        static bool IsId(std::string_view s);
        /// The files are in their places. Before that they are being moved.
        bool Turned() const { return turned; }
        struct Start { std::string id; std::filesystem::path file; uint64_t size; };
        /// The starts of the game there is still a file of, oldest first. Slow, like the next. Not for the game's thread.
        std::vector<Start> Starts() const;
        /// The player whose a start was: the last one it names. Empty when it was never linked. Slow too.
        static std::string Whose(const std::filesystem::path& file);
        /// All of a file, without what is nobody's business. `game`: the name of the folder that is the game's; what is above it is left out.
        /// `size`: how much of the file that was. Empty when it cannot be read.
        static std::string Whole(const std::filesystem::path& file, const std::string& key, std::string_view game, uint64_t& size);

        /// A line as it stands in the file.
        static std::string Line(Level level, int64_t time, std::string_view text);
        /// Without the key, whatever follows "Bearer ", and the folders above the game's own and those named after a person.
        static std::string Clean(std::string text, const std::string& key, std::string_view game);

    private:
        static constexpr std::string_view Closed = "closed", Asleep = "The headset put the game to sleep", Awake = "The headset woke the game";
        struct Said { Said* next; int64_t time; Level level; std::string text; };
        void Turn();
        void Write();
        void Put(const Said& s);
        void Out(std::string_view bytes);

        static constexpr int Old = 10;
        const size_t most, end;
        std::filesystem::path folder;
        std::filesystem::path Of(int n) const { return folder / ("log" + (n ? "." + std::to_string(n) : std::string()) + ".txt"); }
        std::atomic<Said*> said = nullptr;
        std::atomic<uint64_t> added = 0, written = 0;
        std::atomic<bool> over = false, turned = false;
        const std::string id;
        sem_t news;
        int file = -1;
        size_t size = 0;
        bool full = false;
        // the same thing over and over is counted, not written
        std::string last;
        uint64_t again = 0;
        std::thread thread;
    };
}
