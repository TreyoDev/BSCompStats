#include "Maps.hpp"

#include "Game.hpp"
#include "GlobalNamespace/BeatmapBasicData.hpp"
#include "GlobalNamespace/BeatmapCharacteristicSO.hpp"
#include "GlobalNamespace/BeatmapDataLoader.hpp"
#include "GlobalNamespace/BeatmapDifficulty.hpp"
#include "GlobalNamespace/BeatmapDifficultySerializedMethods.hpp"
#include "GlobalNamespace/BeatmapLevelDataVersion.hpp"
#include "GlobalNamespace/IBeatmapLevelData.hpp"
#include "GlobalNamespace/ScoreModel.hpp"
#include "Room.hpp"
#include "System/Collections/Generic/Dictionary_2.hpp"
#include "System/ValueTuple_2.hpp"
#include "UnityEngine/HideFlags.hpp"
#include "UnityEngine/Texture2D.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "bsml/shared/Helpers/utilities.hpp"
#include "songcore/shared/SongCore.hpp"

namespace OneFifteen {
    using namespace GlobalNamespace;
    namespace Songs = SongCore::API::Loading;
    static constexpr auto Busy = "In another song.";

    Maps::Maps(Game& game, const std::string& server, const std::filesystem::path& dir) : game(game), files(server, [&game] { return game.session.Disk().Key(); }, dir / "temp") {}

    void Maps::Load(const Core::Run& run, std::function<void(int)> percent, std::function<void(Core::MaybeText)> done) {
        files.StopMap();
        loaded.reset();
        next.reset();
        notes.clear();
        job = Job{.run = run, .percent = std::move(percent), .done = std::move(done), .number = ++number};
    }

    void Maps::Done(Core::MaybeText error) {
        auto done = std::move(job->done);
        job.reset();
        next.reset();
        notes.clear();
        done(error);
    }

    void Maps::Tick() {
        if (job && !Safely("Loading a map", [&] { Work(); }) && job) Done("The map's files could not be read.");

        // a picture is made on the game's thread: not while a song is on, and one a frame
        if (pictures.empty() || game.session.InSong() || game.InOtherSong()) return;
        auto [hash, bytes] = *pictures.begin();
        pictures.erase(pictures.begin());
        Safely("Showing a cover", [&] {
            auto data = ArrayW<uint8_t>(static_cast<il2cpp_array_size_t>(bytes.size()));
            std::copy(bytes.begin(), bytes.end(), data.begin());
            auto sprite = BSML::Utilities::LoadSpriteRaw(data);
            if (!sprite) return;
            // else it goes with the next change of scenes
            sprite->set_hideFlags(UnityEngine::HideFlags::DontUnloadUnusedAsset);
            sprite->get_texture()->set_hideFlags(UnityEngine::HideFlags::DontUnloadUnusedAsset);
            covers[hash] = sprite;
        });
        ShowRoom();
    }

    void Maps::Work() {
        switch (job->step) {
            case Step::Look: return Look();
            case Step::Fetch:
                // the player went into a song of their own: it is fetched again after it
                if (game.InOtherSong()) {
                    files.StopMap();
                    Done(Busy);
                }
                return;
            case Step::Refresh:
                if (Songs::AreSongsRefreshing()) return;
                if (!game.CanEnter()) return Done(Busy);
                // all of them when this folder held something else before: SongCore keeps what it knows of a folder
                job->refresh = Songs::RefreshSongs(job->again);
                job->again = true;
                job->step = Step::Refreshing;
                return;
            case Step::Refreshing:
                if (!job->refresh.valid() || job->refresh.wait_for(std::chrono::seconds(0)) == std::future_status::ready) job->step = Step::Look;
                return;
            case Step::Notes:
                if (!notes->get_IsCompleted()) return;
                auto data = notes->get_IsCompletedSuccessfully() ? notes->get_Result() : nullptr;
                next->maxScore = data ? ScoreModel::ComputeMaxMultipliedScoreForBeatmap(data) : 0;
                if (next->maxScore <= 0) return Done("The map's files could not be read.");
                loaded = std::move(next);
                return Done();
        }
    }

    void Maps::Look() {
        if (!Songs::AreSongsLoaded() || Songs::AreSongsRefreshing()) return;
        auto& hash = job->run.hash;
        if (auto level = Songs::GetLevelByHash(hash)) return Read(level);

        // a map that turned out to be another version is not fetched over and over
        auto now = Core::Clock::Local();
        auto at = fetched.find(hash);
        auto just = at != fetched.end() && now - at->second < 60000;
        if (job->again && just) return Done("The downloaded map is not the version this match uses.");
        auto folder = Songs::GetPreferredCustomLevelPath() / ("One Fifteen " + hash);
        std::error_code e;
        auto there = std::filesystem::exists(folder / "Info.dat", e) || std::filesystem::exists(folder / "info.dat", e);
        if (just || (there && !job->again)) {
            job->step = Step::Refresh;
            return;
        }
        job->step = Step::Fetch;
        auto mine = job->number;
        auto still = [this, mine] { return job && job->number == mine && job->step == Step::Fetch; };
        files.Map(hash, folder,
            [=, this](int percent) { game.OnMain([=, this] { if (still()) job->percent(percent); }); },
            [=, this, hash = hash](std::string failed) {
                game.OnMain([=, this] {
                    if (!still()) return;
                    if (!failed.empty()) return Done(failed);
                    fetched[hash] = Core::Clock::Local();
                    job->step = Step::Refresh;
                });
            });
    }

    /// The notes, once through the game's own loader: it is known then that they can be read, and what the best score is.
    void Maps::Read(SongCore::SongLoader::CustomBeatmapLevel* level) {
        if (!game.CanEnter()) return Done(Busy);
        auto& run = job->run;
        std::optional<BeatmapKey> key;
        auto all = level->_beatmapBasicDatas;
        for (auto i = 0; i < all->_count; i++) {
            auto& e = all->_entries[i];
            if (e.hashCode < 0) continue;
            UnityW<BeatmapCharacteristicSO> mode = e.key.Item1;
            if (mode->get_serializedName() == run.mode && BeatmapDifficultySerializedMethods::SerializedName(e.key.Item2) == run.difficulty)
                key = BeatmapKey(mode, e.key.Item2, level->levelID);
        }
        if (!key) return Done("The map does not have the difficulty this match uses.");
        auto data = level->beatmapLevelData;
        if (!data) return Done("The map's files could not be read.");
        auto loader = Part<BeatmapDataLoader*>(BSML::Helpers::GetDiContainer());
        if (!loader) loader = BeatmapDataLoader::New_ctor();
        notes = loader->LoadBeatmapDataAsync(data, *key, level->beatsPerMinute, false, nullptr, nullptr, BeatmapLevelDataVersion::Original, nullptr, nullptr, false);
        next = std::make_unique<LoadedMap>(LoadedMap{.runId = run.id, .hash = run.hash, .level = level, .key = *key});
        for (auto& c : next->hash) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
        job->step = Step::Notes;
    }

    UnityEngine::Sprite* Maps::Cover(const std::string& hash) {
        if (auto c = covers.find(hash); c != covers.end() && c->second) return c->second.ptr();
        if (auto a = askAgain.find(hash); asked.count(hash) || (a != askAgain.end() && Core::Clock::Local() < a->second)) return nullptr;
        asked.insert(hash);
        files.Cover(hash, [this, hash](std::string picture) {
            game.OnMain([this, hash, picture = std::move(picture)] {
                asked.erase(hash);
                askAgain[hash] = Core::Clock::Local() + 20000;
                if (!picture.empty()) pictures[hash] = picture;
            });
        });
        return nullptr;
    }
}
