#include "Maps.hpp"

#include <thread>
#include <utility>

#include "Game.hpp"
#include "GlobalNamespace/AudioClipAsyncLoader.hpp"
#include "GlobalNamespace/AudioClipAsyncLoaderExtensions.hpp"
#include "GlobalNamespace/BeatmapBasicData.hpp"
#include "GlobalNamespace/BeatmapCharacteristicSO.hpp"
#include "GlobalNamespace/BeatmapDataLoader.hpp"
#include "GlobalNamespace/BeatmapDifficulty.hpp"
#include "GlobalNamespace/BeatmapDifficultySerializedMethods.hpp"
#include "GlobalNamespace/BeatmapLevelDataVersion.hpp"
#include "GlobalNamespace/IBeatmapLevelData.hpp"
#include "GlobalNamespace/ScoreModel.hpp"
#include "Room.hpp"
#include "UnityEngine/Object.hpp"
#include "System/Collections/Generic/Dictionary_2.hpp"
#include "System/ValueTuple_2.hpp"
#include "UnityEngine/AudioDataLoadState.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "songcore/shared/SongCore.hpp"

namespace OneFifteen {
    using namespace GlobalNamespace;
    namespace Songs = SongCore::API::Loading;
    static constexpr auto Busy = "In another song.";

    void Maps::Moved() {
        number++;
        plays++;
        job.reset();
        loaded.reset();
        next.reset();
        notes.clear();
        Keep({});
        site = std::make_shared<Site>();
        site->server = game.Session().Server();
        auto at = site;
        // the first one clears the folder of what an earlier game left; the others have one of their own in it, as the one before may still be at work
        auto fresh = std::make_unique<Core::Files>(at->server, [at] { std::lock_guard lock(at->gate); return at->key; }, moves ? temp / std::to_string(moves) : temp);
        moves++;
        std::swap(files, fresh);
        // (it waits for its threads, and those perhaps for the network)
        if (fresh) std::thread([old = std::move(fresh)] {}).detach();
    }

    /// Where to fetch from, with the key as it is now.
    Core::Files& Maps::From() {
        auto key = game.Session().KeyFor(site->server);
        std::lock_guard lock(site->gate);
        site->key = std::move(key);
        return *files;
    }

    void Maps::Keep(std::initializer_list<const Core::Match*> matches) {
        std::set<std::string> keep;
        for (auto m : matches) {
            if (!m) continue;
            for (auto& x : m->maps) keep.insert("covers/" + x.hash);
            for (auto& t : m->teams) {
                if (t.picture) keep.insert("pictures/" + *t.picture);
                for (auto& p : t.players) if (p.picture) keep.insert("pictures/" + *p.picture);
            }
        }
        auto gone = [&](auto& p) { return !keep.contains(p.first); };
        std::erase_if(came, gone);
        std::erase_if(askAgain, gone);
        std::erase_if(pictures, [&](auto& p) {
            if (!gone(p)) return false;
            if (p.second) UnityEngine::Object::Destroy(p.second.ptr());
            return true;
        });
        if (std::all_of(asked.begin(), asked.end(), [&](auto& p) { return keep.contains(p); })) return;
        round++;
        files->StopPictures();
        for (auto& p : std::exchange(asked, {})) if (keep.contains(p)) Picture(p);
    }

    void Maps::Load(const Core::Run& run, std::function<void(int)> percent, std::function<void(Core::MaybeText)> done) {
        files->StopMap();
        loaded.reset();
        next.reset();
        notes.clear();
        if (sound) old.push_back(std::move(sound));
        job = Job{.run = run, .percent = std::move(percent), .done = std::move(done), .number = ++number};
    }

    void Maps::Drop() {
        number++;
        plays++;
        files->StopPlays();
        files->StopMap();
        job.reset();
        next.reset();
        loaded.reset();
        notes.clear();
        if (sound) old.push_back(std::move(sound));
    }

    void Maps::Play(const std::string& matchMap, const std::string& player, std::function<void(std::shared_ptr<Core::Timeline>)> done) {
        From().Play(matchMap, player, [this, mine = plays, done = std::move(done)](auto all) {
            // still on the thread that fetched it
            std::shared_ptr<Core::Timeline> line;
            if (!all.empty()) line = std::make_shared<Core::Timeline>();
            for (auto& p : all) line->Add(std::move(p), 0);
            game.OnMain([this, mine, done, line] { if (mine == plays) done(line); });
        });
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

        std::erase_if(old, [](auto& s) {
            if (!s->clip->get_IsCompleted()) return false;
            Safely("Giving a sound back", [&] { AudioClipAsyncLoaderExtensions::UnloadSong(Part<AudioClipAsyncLoader*>(BSML::Helpers::GetDiContainer()), s->level->beatmapLevelData); });
            return true;
        });

        // nothing is fetched while a song is on, and no picture made: that is done on the game's thread, one a frame
        auto on = game.Session().InSong() || game.InOtherSong();
        if (on && !songOn) files->StopPictures();
        songOn = on;
        if (came.empty() || on) return;
        auto [path, bytes] = *came.begin();
        came.erase(came.begin());
        Safely("Showing a picture", [&] {
            auto picture = MakePicture({reinterpret_cast<const uint8_t*>(bytes.data()), bytes.size()}, "One Fifteen " + path);
            if (picture) pictures[path] = picture;
        });
        ShowRoom(true);
    }

    void Maps::Work() {
        switch (job->step) {
            case Step::Look: return Look();
            case Step::Sound: return Heard();
            case Step::Fetch:
                // the player went into a song of their own: it is fetched again after it
                if (game.InOtherSong()) {
                    files->StopMap();
                    Done(Busy);
                }
                return;
            case Step::Refresh:
                if (Songs::AreSongsRefreshing()) return;
                if (!game.CanEnter()) return Done(Busy);
                // all of them when this folder held something else before: SongCore keeps what it knows of a folder
                Log.info("The map is handed to SongCore{}", job->again ? ", which reads all songs again" : "");
                job->since = Core::Clock::Local();
                job->refresh = Songs::RefreshSongs(job->again);
                job->again = true;
                job->step = Step::Refreshing;
                return;
            case Step::Refreshing:
                if (!job->refresh.valid() || job->refresh.wait_for(std::chrono::seconds(0)) == std::future_status::ready) {
                    Log.info("SongCore is done with it after {:.0f} ms", Core::Clock::Local() - job->since);
                    job->step = Step::Look;
                }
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
        if (auto level = Find(hash)) {
            Log.info("SongCore has the map: {}", static_cast<std::string>(level->customLevelPath));
            return Listen(level);
        }
        Get(false);
    }

    SongCore::SongLoader::CustomBeatmapLevel* Maps::Ours(const std::string& hash) {
        return Songs::GetLevelByPath(Songs::GetPreferredCustomLevelPath() / ("One Fifteen " + hash));
    }

    SongCore::SongLoader::CustomBeatmapLevel* Maps::Find(const std::string& hash) {
        auto any = Songs::GetLevelByHash(hash);
        if (any && !silent.contains(std::string(any->customLevelPath))) return any;
        // its folder may hold what another version left there: only under the run's own hash
        auto ours = Ours(hash);
        if (!ours || silent.contains(std::string(ours->customLevelPath))) return nullptr;
        auto id = static_cast<std::string>(ours->levelID), want = "custom_level_" + hash;
        return id.size() >= want.size() && std::equal(want.begin(), want.end(), id.begin(), [](unsigned char a, unsigned char b) { return std::tolower(a) == std::tolower(b); }) ? ours : nullptr;
    }

    /// Opens the sound as the song will and asks what the game asks once the song would begin, when it is too late to say so.
    /// Anything else that is wrong is Read's to say.
    void Maps::Listen(SongCore::SongLoader::CustomBeatmapLevel* level) {
        if (!game.CanEnter()) return Done(Busy);
        auto loader = Part<AudioClipAsyncLoader*>(BSML::Helpers::GetDiContainer());
        if (!loader || !level->beatmapLevelData) return Read(level);
        auto clip = AudioClipAsyncLoaderExtensions::LoadSong(loader, level->beatmapLevelData);
        if (!clip) return Read(level);
        Log.info("Its sound is opened");
        sound = std::make_unique<Sound>(Sound{.level = level, .clip = clip});
        job->step = Step::Sound;
    }

    void Maps::Heard() {
        if (!sound->clip->get_IsCompleted()) return;
        auto plays = false;
        UnityW<UnityEngine::AudioClip> clip;
        if (sound->clip->get_IsCompletedSuccessfully()) clip = sound->clip->get_Result();
        if (clip) {
            auto now = Core::Clock::Local();
            if (sound->until == 0) {
                sound->until = now + 15000;
                clip->LoadAudioData();
            }
            auto state = clip->get_loadState();
            if (state == UnityEngine::AudioDataLoadState::Loading && now < sound->until) return;
            plays = state != UnityEngine::AudioDataLoadState::Failed && clip->get_samples() != 0 && clip->get_length() != 0;
        }
        auto level = sound->level;
        old.push_back(std::move(sound));
        if (plays) return Read(level.ptr());
        // the hash does not cover the sound. A copy of the player's own is left as it is: ours goes beside it
        std::string folder(level->customLevelPath);
        Log.warn("The sound in {} cannot be played", folder);
        silent[folder] = job->run.hash;
        Get(true);
    }

    void Maps::Get(bool mute) {
        auto& hash = job->run.hash;
        // a map that turned out to be another version is not fetched over and over
        auto now = Core::Clock::Local();
        auto at = fetched.find(hash);
        auto just = at != fetched.end() && now - at->second < 60000;
        if (job->again && just) {
            auto known = std::any_of(silent.begin(), silent.end(), [&](auto& s) { return s.second == hash; });
            return Done(known ? "The map's sound cannot be played." : "The downloaded map is not the version this match uses.");
        }
        auto folder = Songs::GetPreferredCustomLevelPath() / ("One Fifteen " + hash);
        std::error_code e;
        auto there = std::filesystem::exists(folder / "Info.dat", e) || std::filesystem::exists(folder / "info.dat", e);
        if (just || (there && !job->again && !mute)) {
            job->step = Step::Refresh;
            return;
        }
        job->step = Step::Fetch;
        auto mine = job->number;
        auto still = [this, mine] { return job && job->number == mine && job->step == Step::Fetch; };
        From().Map(hash, folder,
            [=, this](int percent) { game.OnMain([=, this] { if (still()) job->percent(percent); }); },
            [=, this, hash = hash](std::string failed) {
                game.OnMain([=, this] {
                    if (!still()) return;
                    if (!failed.empty()) return Done(failed);
                    fetched[hash] = Core::Clock::Local();
                    if (auto replaced = Ours(hash)) silent.erase(std::string(replaced->customLevelPath));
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
        Log.info("Its notes are read");
        notes = loader->LoadBeatmapDataAsync(data, *key, level->beatsPerMinute, false, nullptr, nullptr, BeatmapLevelDataVersion::Original, nullptr, nullptr, false);
        next = std::make_unique<LoadedMap>(LoadedMap{.runId = run.id, .hash = run.hash, .level = level, .key = *key});
        for (auto& c : next->hash) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
        job->step = Step::Notes;
    }

    UnityEngine::Texture2D* Maps::Picture(const std::string& path) {
        if (auto p = pictures.find(path); p != pictures.end() && p->second) return p->second.ptr();
        // (one that has come and waits for its turn is not asked for again: the second would stay for ever)
        if (auto a = askAgain.find(path); songOn || asked.count(path) || came.count(path) || (a != askAgain.end() && Core::Clock::Local() < a->second)) return nullptr;
        asked.insert(path);
        From().Picture(path, [this, path, mine = round](std::string picture) {
            game.OnMain([this, path, mine, picture = std::move(picture)] {
                if (mine != round) return;
                asked.erase(path);
                // broken off by a song: again as soon as it is over
                if (!songOn) askAgain[path] = Core::Clock::Local() + 20000;
                if (!picture.empty()) came[path] = picture;
            });
        });
        return nullptr;
    }
}
