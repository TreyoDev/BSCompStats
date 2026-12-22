#pragma once
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>

#include "Net.hpp"
#include "Worker.hpp"

namespace OneFifteen::Core {
    /// Takes the files out of a zip, into a folder that is there. Only what lies flat in it: maps have no folders. Throws.
    void Unzip(const std::filesystem::path& zip, const std::filesystem::path& to);

    /// Maps and covers from the server. The answers come on another thread.
    class Files {
        std::string base;
        std::function<std::string()> key;
        std::filesystem::path temp;
        Net::Stop stop;
        std::mutex gate;
        std::shared_ptr<Net::Stop> map;
        // a cover must not hold up a map
        Worker maps, covers;

    public:
        /// `server` is the address of the WebSocket: the files are beside it.
        Files(const std::string& server, std::function<std::string()> key, std::filesystem::path temp);
        ~Files() { stop.Now(); StopMap(); }
        static std::string Beside(const std::string& server);
        /// The map unpacked in `folder`. `done` gets one plain sentence when it did not work, else nothing.
        void Map(const std::string& hash, const std::filesystem::path& folder, std::function<void(int)> percent, std::function<void(std::string)> done);
        /// Breaks off the map that is on its way: its `done` is still called.
        void StopMap();
        /// The picture as it came, or nothing.
        void Cover(const std::string& hash, std::function<void(std::string)> done);
    };
}
