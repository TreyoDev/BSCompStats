#pragma once
#include <atomic>
#include <condition_variable>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

#include "Net.hpp"
#include "Messages.hpp"

namespace OneFifteen::Core {
    /// Newer versions of this mod. It looks whether there is one; only when the player wants that, always or this once, is it fetched, and used from the next start of the game on. All of
    /// it on a thread of its own and only while the game is in its menu with no run on: anything else stops it at once. What is not signed by us is never written
    /// anywhere.
    ///
    /// The mod loader copies all mods into the game's own folder at each start and loads the copies. So the file it copies can be changed while the mod runs.
    /// The version before stays beside it until the new one has reached the menu. One that twice does not get there is taken back.
    class Updates {
    public:
        /// The key it has to be signed with (RSA 3072, SHA-256, PKCS #1). Its other half is in no repo and on no site.
        static constexpr auto Ours = "wAK564t1iQqnY+I6Tw+jjB6ffxqbVOREQrslN2EC2W8d1rvS3Cz2s1+Qa1F51tdo0qgOyAU9ohas5TA4Ov6yXpqxtAabB+DdBj+H4h1OriL/n6emLxD/uM5OpjBBvYzgeM0ro8VGA728TPEXeZ4KAa/svV1Iy1WRUviX7/9XA1QZJCvX3M7GJYs4U3bW8MBaZrPC/9b7U+yl7kaM0wiRAUaFos5mAOQ8LvjyYVCFKaswwQ1IE24RawTeW9HMyRc7AXhJDFHOK2f1zTsCS+vRHuA4Jz2kJHafpi0/9KecQwr7x8mK/dxpJPRKAoDiSsR1fWBMfHBcxImZ3JMXxjEIyIy4KzHZ7SO6ShrsNEmNmrvoct+9qqtluAckQ14tS18MNjPHf928NsHMfkazsGkuW7Tqz7tw4KTKXkbiUO58C4CHSRndwxHA+orwO5Lv2fY7AM7CqwVzB7oPreLW/BxaDWLUoXwnVs4hrtbFlDWKqEmbPXLTZUZ08ZyNnaMbA1TZ";
        static constexpr auto Home = "https://github.com/TreyoDev/one-fifteen/releases/";

        struct Piece { Text name, sha256; int64_t size = 0; };
        /// What a release says of itself, in update.json. The signature beside it is of exactly those bytes.
        struct Release {
            Text version;
            std::map<Text, Piece> files;
            /// Throws when it is not signed with the key.
            static Release From(std::string_view said, std::string_view signature, const std::string& key = Ours);
        };
        /// Three numbers, and nothing else: whatever is not that is never newer.
        static bool Newer(const Text& a, const Text& than);

        struct Setup {
            /// The mod's own folder, and the file the loader takes at the next start. Empty: it cannot be changed, and all there is to it is to say what there is.
            std::filesystem::path dir, installed;
            /// "quest 1.40.8": what runs here, for no other file is any use. home: where the releases are.
            Text version, platform, home = Home;
            /// For tests: another key than ours.
            std::string key = Ours;
            /// In milliseconds: between tries that failed, between looks when nothing did, and from the menu until a new version counts as one that works.
            std::vector<int> waits = {60000, 600000, 3600000};
            double every = 600000, settle = 5000, fresh = 30000;
        };

        /// First of all in a start of the game. `off`: this version did not get to the menu twice, and the one before is back for the next start: this one stays off.
        struct Start { bool off = false; Text said; };
        static Start Begins(const std::filesystem::path& dir, const std::filesystem::path& installed, const Text& version);

        /// Once the menu is there.
        explicit Updates(Setup setup);
        ~Updates();
        /// One of the three has changed. On its own thread.
        std::function<void()> Changed = [] {};
        /// Changed is set by now.
        void Go();

        bool Can() const { return !it.installed.empty(); }
        /// "on", "off", or none: never asked.
        MaybeText Choice() const { std::lock_guard lock(gate); return choice; }
        /// A version newer than this one. None: none known.
        MaybeText Newest() const { std::lock_guard lock(gate); return newest; }
        /// The version the next start of the game will have. None: this one.
        MaybeText Ready() const { std::lock_guard lock(gate); return ready; }
        const Text& Version() const { return it.version; }

        /// "now": it is being fetched. "failed": the player asked for it and it did not come. None: neither.
        MaybeText Doing() const;
        void Set(bool on);
        /// The newest one, this once, whatever the answer to always is.
        void Now();
        /// The player may be about to look at it: whether there is one is asked anew, if that was not just now.
        void Peek();
        /// Said by the game's thread, with every frame: whether anything may go on now.
        void Allow(bool now);

    private:
        void Loop();
        void Look(Net::Stop& stop);
        std::string Get(const Text& path, size_t most, Net::Stop& stop) const;
        void Install(const Text& version, std::string_view data);
        void Write();
        void Fetching(bool on);
        bool Wanted() const { return choice == "on" || once; }
        void TakeBack();

        const Setup it;
        mutable std::mutex gate;
        std::condition_variable news;
        MaybeText choice, newest, ready;
        std::atomic<bool> allowed = false;
        bool dirty = false, over = false, again = false, once = false, fetching = false, failed = false;
        double looked = -1e9;
        /// One that did not work here, or could not be written: not fetched again until the player says yes anew.
        Text refused;
        std::shared_ptr<Net::Stop> going;
        std::thread thread;
    };
}
