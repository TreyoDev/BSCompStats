#pragma once
#include <filesystem>
#include <functional>
#include <future>

#include "Session.hpp"

namespace OneFifteen::Core {
    /// The sites this game can play on, and the session with the one in use. Each has a folder of its own for its key and its results, so
    /// none ever gets another's. Ours keeps its files where they always were. For the game's thread.
    class Sites {
    public:
        static constexpr auto Ours = "bs.treyo.dev";
        static constexpr auto NotSent = "Results are not sent yet.";
        /// A session with this folder and address. Called on another thread when it is for another site than at first.
        using Make = std::function<std::unique_ptr<Core::Session>(const std::filesystem::path& dir, const Text& server)>;

        /// `instead`: for testing, where to go for our own site. Players have no such thing.
        Sites(std::filesystem::path dir, Make make, Text instead = "");
        ~Sites();

        /// "host" or "host:port" from what somebody typed or wrote in the file, in small letters. None when it is anything but the name of a host.
        static std::optional<Text> Clean(std::string_view typed);
        /// The address of the WebSocket. Encrypted, but for this device itself.
        static Text AddressOf(const Text& host);
        std::filesystem::path Folder(const Text& host) const { return Folder(dir, host); }
        static std::filesystem::path Folder(const std::filesystem::path& dir, const Text& host);
        /// The folder of the site that will be in use, before there is anything else of ours.
        static std::filesystem::path FolderAtStart(const std::filesystem::path& dir);

        /// The host in use.
        const Text& Host() const { return host; }
        /// Another one after Moved: nobody may keep it.
        Core::Session& Session() const { return *session; }
        /// Ours first, then as they were added.
        const std::vector<Text>& All() const { return all; }
        /// Another site can be gone to: nothing of ours is loaded, held or playing.
        bool CanMove() const { return !coming.valid() && !session->Busy(); }
        /// The site that is being forgotten. Empty: none.
        const Text& Removing() const { return removing; }

        /// False when it is no host. One that is there already is fine.
        bool Add(std::string_view typed);
        /// From now on this one. The old session is stopped first, and the new one is there with Moved. False when that is not possible now.
        bool Use(const Text& host);
        /// Takes a site's key back and forgets the site. Not ours, and not the one in use. One that cannot be reached is forgotten all the same.
        bool Remove(const Text& host);

        /// There is another session now. The old one is stopped, and still there until this returns.
        std::function<void()> Moved = [] {};
        /// A site has been forgotten, or why it was not.
        std::function<void(const MaybeText& why)> Removed = [](auto&) {};

        /// Every frame. The session's own is in it.
        void Tick();

    private:
        Text Address(const Text& host) const { return host == Ours && !instead.empty() ? instead : AddressOf(host); }
        bool Has(const Text& host) const;
        void Write();
        static std::vector<Text> ReadAdded(const std::filesystem::path& dir, Text& host);

        std::filesystem::path dir;
        Make make;
        Text instead, host = Ours, removing;
        std::vector<Text> all{Ours};
        std::unique_ptr<Core::Session> session;
        std::future<std::unique_ptr<Core::Session>> coming;
        std::future<MaybeText> gone;
        Net::Stop stop;
        // last here, so its work is done before what it uses goes
        Worker worker;
    };
}
