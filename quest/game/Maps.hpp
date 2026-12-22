#pragma once
#include <future>
#include <map>
#include <memory>
#include <set>

#include "../core/Files.hpp"
#include "../core/Messages.hpp"
#include "GlobalNamespace/BeatmapKey.hpp"
#include "GlobalNamespace/IReadonlyBeatmapData.hpp"
#include "System/Threading/Tasks/Task_1.hpp"
#include "UnityEngine/Sprite.hpp"
#include "beatsaber-hook/shared/utils/typedefs.h"
#include "songcore/shared/SongLoader/CustomBeatmapLevel.hpp"

namespace OneFifteen {
    class Game;

    struct LoadedMap {
        std::string runId, hash;
        SafePtr<SongCore::SongLoader::CustomBeatmapLevel> level;
        GlobalNamespace::BeatmapKey key;
        int maxScore = 0;
    };

    /// Gets maps and covers, and gets a map into memory. Everything slow is off the game's thread. SongCore works out the hash of what is
    /// in a folder: only a map it knows under the run's own hash is ever used.
    class Maps {
    public:
        Maps(Game& game, const std::string& server, const std::filesystem::path& dir);
        /// A newer load takes the place of an older one, whose `done` is never called then.
        void Load(const Core::Run& run, std::function<void(int)> percent, std::function<void(Core::MaybeText)> done);
        const LoadedMap* Loaded() const { return loaded.get(); }
        /// Every frame.
        void Tick();
        /// A map's cover, or null for now: the room is shown again when it has come.
        UnityEngine::Sprite* Cover(const std::string& hash);

    private:
        enum class Step { Look, Fetch, Refresh, Refreshing, Notes };
        struct Job {
            Core::Run run;
            std::function<void(int)> percent;
            std::function<void(Core::MaybeText)> done;
            Step step = Step::Look;
            bool again = false;
            std::shared_future<void> refresh;
            int number = 0;
        };
        void Work();
        void Look();
        void Read(SongCore::SongLoader::CustomBeatmapLevel* level);
        void Done(Core::MaybeText error = {});

        Game& game;
        Core::Files files;
        std::optional<Job> job;
        int number = 0;
        std::unique_ptr<LoadedMap> loaded, next;
        SafePtr<System::Threading::Tasks::Task_1<GlobalNamespace::IReadonlyBeatmapData*>> notes;
        std::map<std::string, double> fetched, askAgain;
        std::map<std::string, SafePtrUnity<UnityEngine::Sprite>> covers;
        std::map<std::string, std::string> pictures;
        std::set<std::string> asked;
    };
}
