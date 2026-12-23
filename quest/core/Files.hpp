#pragma once
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string_view>

#include "Net.hpp"
#include "Worker.hpp"

namespace OneFifteen::Core {
    /// Takes the files out of a zip, into a folder that is there. Only what lies flat in it: maps have no folders. Throws.
    void Unzip(const std::filesystem::path& zip, const std::filesystem::path& to);

    /// Whether a picture may be opened: a PNG or a JPEG, by what it is, and not so large that it would take all memory. A small file can say it
    /// is a hundred thousand points wide.
    bool Fits(std::string_view picture);

    /// Maps and pictures from the server. The answers come on another thread.
    class Files {
        std::string base;
        std::function<std::string()> key;
        std::filesystem::path temp;
        std::mutex gate;
        std::shared_ptr<Net::Stop> map, picture = std::make_shared<Net::Stop>();
        // a picture must not hold up a map
        Worker maps, pictures;

    public:
        /// `server` is the address of the WebSocket: the files are beside it.
        Files(const std::string& server, std::function<std::string()> key, std::filesystem::path temp);
        ~Files() { StopPictures(); StopMap(); }
        static std::string Beside(const std::string& server);
        /// The map unpacked in `folder`. `done` gets one plain sentence when it did not work, else nothing.
        void Map(const std::string& hash, const std::filesystem::path& folder, std::function<void(int)> percent, std::function<void(std::string)> done);
        /// Breaks off the map that is on its way: its `done` is still called.
        void StopMap();
        /// The picture as it came, or nothing. `path`: "covers/<hash>", or "pictures/<id>" for a logo or a player's.
        void Picture(const std::string& path, std::function<void(std::string)> done);
        /// Breaks off all pictures asked for so far: their `done` gets nothing.
        void StopPictures();
    };
}
