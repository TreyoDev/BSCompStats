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
#include "UnityEngine/AudioClip.hpp"
#include "UnityEngine/Texture2D.hpp"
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

    /// Gets maps and pictures, and gets a map into memory. Everything slow is off the game's thread. SongCore works out the hash of what is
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
        UnityEngine::Texture2D* Cover(const std::string& hash) { return Picture("covers/" + hash); }
        /// The same for a team's logo or a player's picture.
        UnityEngine::Texture2D* Photo(const std::string& id) { return Picture("pictures/" + id); }

    private:
        enum class Step { Look, Sound, Fetch, Refresh, Refreshing, Notes };
        struct Job {
            Core::Run run;
            std::function<void(int)> percent;
            std::function<void(Core::MaybeText)> done;
            Step step = Step::Look;
            bool again = false;
            std::shared_future<void> refresh;
            int number = 0;
        };
        UnityEngine::Texture2D* Picture(const std::string& path);
        void Work();
        void Look();
        /// The map, from any folder, unless its sound is known not to play.
        SongCore::SongLoader::CustomBeatmapLevel* Find(const std::string& hash);
        SongCore::SongLoader::CustomBeatmapLevel* Ours(const std::string& hash);
        void Listen(SongCore::SongLoader::CustomBeatmapLevel* level);
        void Heard();
        void Get(bool mute);
        void Read(SongCore::SongLoader::CustomBeatmapLevel* level);
        void Done(Core::MaybeText error = {});

        Game& game;
        Core::Files files;
        std::optional<Job> job;
        int number = 0;
        std::unique_ptr<LoadedMap> loaded, next;
        SafePtr<System::Threading::Tasks::Task_1<GlobalNamespace::IReadonlyBeatmapData*>> notes;
        /// A map's sound, opened as the song will open it. It is given back once it is there, wanted or not.
        struct Sound {
            SafePtr<SongCore::SongLoader::CustomBeatmapLevel> level;
            SafePtr<System::Threading::Tasks::Task_1<UnityW<UnityEngine::AudioClip>>> clip;
            double until = 0;
        };
        std::unique_ptr<Sound> sound;
        std::vector<std::unique_ptr<Sound>> old;
        /// Folders here whose sound could not be played, and their maps' hashes.
        std::map<std::string, std::string> silent;
        std::map<std::string, double> fetched, askAgain;
        /// Covers, logos and players' pictures by their path on the server, and the files of those still to be made.
        std::map<std::string, SafePtrUnity<UnityEngine::Texture2D>> pictures;
        std::map<std::string, std::string> came;
        std::set<std::string> asked;
        bool songOn = false;
    };
}
