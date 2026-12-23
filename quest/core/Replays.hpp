#pragma once
#include <atomic>
#include <condition_variable>
#include <filesystem>
#include <functional>
#include <thread>

#include "Store.hpp"

namespace OneFifteen::Core {
    /// Replays on this device, and their way to the server. A file "<run>.send" beside "<run>.bsor" says the server has yet to answer for it.
    class Replays {
        std::filesystem::path dir;
        std::string base;
        const Store& store;
        std::vector<int> waits;
        std::mutex gate;
        /// The two files of a replay are written, or looked at, together: a mark whose file is not there yet would be taken for a lost one.
        std::mutex pair;
        std::condition_variable news;
        std::shared_ptr<Net::Stop> going;
        bool quiet = true, poked = true, over = false;
        std::thread thread;

        void Loop();
        bool Round();
        bool Send(const Text& runId);
        void Tidy();

    public:
        /// Waits between tries, in milliseconds.
        Replays(const std::filesystem::path& dir, const std::string& server, const Store& store, std::vector<int> waits = {5000, 15000, 60000, 300000});
        ~Replays();
        /// Keeps one. Slow: not for the game's thread.
        void Save(const Text& runId, std::span<const uint8_t> file);
        /// Whether a song is loaded, held or playing: nothing is sent then, and what is on its way is broken off.
        void Quiet(bool song);
        /// Something changed that may make it work now.
        void Poke();
        std::vector<Text> ToSend() const;
    };
}
