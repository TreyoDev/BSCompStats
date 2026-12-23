#pragma once
#include <atomic>
#include <condition_variable>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <thread>
#include <vector>

#include "LogFile.hpp"
#include "Messages.hpp"
#include "Net.hpp"

namespace OneFifteen::Core {
    /// Our log on its way to one site, by itself, once the player has said yes to that. The answer stands beside the key, in send-logs.txt:
    /// "on" or "off", and under "on" the starts of the game it covers, with how much of each the site has.
    class Logs {
    public:
        enum class Answer { None, Off, On };
        /// In milliseconds: between two looks, between two that are sent, and after what went wrong.
        struct Times { double every = 120000, gap = 10000; std::vector<int> waits = {15000, 60000, 300000}; };

        /// A start of the game begins: it is on the list of this site before anything can go wrong in it. Where the player has not said yes, nothing.
        static void Begins(const std::filesystem::path& dir, const std::string& id);

        /// `server` is the address of the WebSocket, `game` the name of the game's folder. Without a log there is nothing to send.
        Logs(const std::filesystem::path& dir, const std::string& server, std::function<Text()> key, const Mod& mod, const LogFile* log, std::string game, const Times& times);
        ~Logs();

        Answer Said() const { std::lock_guard lock(gate); return kept.answer; }
        /// Yes covers this start of the game, those that come, and the older ones that are this player's or nobody's. No is at once.
        void Say(bool on);
        /// The game is not linked any more: the next one to link may be somebody else.
        void Forget();
        /// The player this game is linked to. One of somebody else's logs is not sent: they may have said no.
        void Who(const Text& id);
        /// Whether the site takes any, as it says after connecting.
        void Takes(bool any);
        /// There may be something new to send. `fresh`: also when it went wrong just now.
        void Poke(bool fresh = false);
        /// Whether a song is loaded, held or playing: nothing is sent then, and what is on its way is broken off.
        void Quiet(bool song);

    private:
        struct Kept {
            Answer answer = Answer::None;
            std::vector<std::pair<std::string, uint64_t>> starts;
            static Kept From(const std::filesystem::path& file);
            Text Lines() const;
        };
        enum class Way { Fine, Wrong, TooLong, None, Off };

        void Loop();
        std::vector<LogFile::Start> ToSend();
        Way Send(const LogFile::Start& s, uint64_t& size, Text& why, Net::Stop& stop);
        void Write(std::unique_lock<std::mutex>& lock);

        std::filesystem::path file;
        std::string base, game;
        std::function<Text()> key;
        Mod mod;
        const LogFile* log;
        Times times;

        mutable std::mutex gate;
        std::condition_variable news;
        Kept kept;
        std::atomic<bool> quiet = true;
        bool dirty = false, takes = false, over = false, never = false;
        /// What there is to send is known, for this look.
        bool looked = false;
        /// When there is something to do next, and when the last one was sent.
        double due = INFINITY, last = -INFINITY;
        size_t failures = 0;
        std::set<std::string> tooLong;
        /// Empty: not known, or not linked.
        Text who;
        /// Whose the older ones are that are not on the list. They do not change any more: each is read once. For the sender's thread.
        std::map<std::string, std::string> whose;
        std::shared_ptr<Net::Stop> going;
        std::thread thread;
    };
}
