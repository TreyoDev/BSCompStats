#pragma once
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string_view>

#include "Net.hpp"
#include "Timeline.hpp"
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
        std::shared_ptr<Net::Stop> map, picture = std::make_shared<Net::Stop>(), play = std::make_shared<Net::Stop>();
        // a picture must not hold up a map. As many plays at once as there are players in a map
        Worker maps, pictures, plays[Lane::Most];
        size_t nextPlay = 0;

    public:
        /// `server` is the address of the WebSocket: the files are beside it.
        Files(const std::string& server, std::function<std::string()> key, std::filesystem::path temp);
        ~Files() { StopPictures(); StopPlays(); StopMap(); }
        static std::string Beside(const std::string& server);
        /// The map unpacked in `folder`. `done` gets one plain sentence when it did not work, else nothing.
        void Map(const std::string& hash, const std::filesystem::path& folder, std::function<void(int)> percent, std::function<void(std::string)> done);
        /// Breaks off the map that is on its way: its `done` is still called.
        void StopMap();
        /// The picture as it came, or nothing. `path`: "covers/<hash>", or "pictures/<id>" for a logo or a player's.
        void Picture(const std::string& path, std::function<void(std::string)> done);
        /// Breaks off all pictures asked for so far: their `done` gets nothing.
        void StopPictures();
        /// No more than this of one play: 4 KB for each second of a song.
        static constexpr size_t MostPlay = 16 << 20;
        /// Somebody's whole play of a map that is over, read. Nothing when there is none to be had.
        void Play(const std::string& matchMap, const std::string& player, std::function<void(std::vector<std::unique_ptr<const Piece>>)> done);
        /// Breaks off all plays asked for so far: their `done` gets nothing.
        void StopPlays();
    };
}
