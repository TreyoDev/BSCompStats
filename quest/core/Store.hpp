#pragma once
#include <filesystem>
#include <functional>
#include <map>
#include <mutex>

#include "Messages.hpp"
#include "Net.hpp"
#include "Worker.hpp"

namespace OneFifteen::Core {
    /// Writes a file beside the old one and moves it over, so a crash leaves one or the other and never half of one. Throws.
    void Replace(const std::filesystem::path& path, std::span<const uint8_t> bytes);

    /// A choice of the player's for this game, whatever the site: one word, kept over restarts. For the game's thread.
    class Choice {
        std::filesystem::path file;
        Text word;
        Worker worker;

    public:
        explicit Choice(std::filesystem::path file);
        /// Empty: they have not chosen.
        const Text& Word() const { return word; }
        /// Written down in the background.
        void Set(const Text& to);
    };

    /// What outlives the game: this device's key, and results the server has not confirmed.
    class Store {
        std::filesystem::path keyFile, results;
        Worker& worker;
        mutable std::mutex gate;
        Text key;
        std::map<Text, Result> unsent;
        std::filesystem::path FileOf(const Text& id) const { return results / (id + ".json"); }

    public:
        Store(const std::filesystem::path& dir, Worker& worker);
        /// Empty: not linked.
        Text Key() const;
        void SaveKey(const Text& value);
        /// Oldest first.
        std::vector<Result> Unsent() const;
        bool Waiting(const Text& runId) const;
        /// Keeps a result; `then` runs once it is on the disk (or could not be written: it is still sent).
        void Add(const Result& r, std::function<void()> then);
        void Confirmed(const Text& id);
    };
}
