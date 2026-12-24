#include "Watcher.hpp"

#include <algorithm>
#include <fstream>
#include <mutex>
#include <thread>

#include "Game.hpp"
#include "GlobalNamespace/AudioClipAsyncLoader.hpp"
#include "GlobalNamespace/AudioClipAsyncLoaderExtensions.hpp"
#include "GlobalNamespace/BeatmapBasicData.hpp"
#include "GlobalNamespace/BeatmapCharacteristicSO.hpp"
#include "GlobalNamespace/BeatmapDifficulty.hpp"
#include "GlobalNamespace/BeatmapDifficultySerializedMethods.hpp"
#include "GlobalNamespace/IBeatmapLevelData.hpp"
#include "GlobalNamespace/SongPreviewPlayer.hpp"
#include "Stage.hpp"
#include "Theatre.hpp"
#include "System/Collections/Generic/Dictionary_2.hpp"
#include "System/Threading/Tasks/Task_1.hpp"
#include "System/ValueTuple_2.hpp"
#include "UnityEngine/Audio/AudioMixerGroup.hpp"
#include "UnityEngine/AudioClip.hpp"
#include "UnityEngine/AudioDataLoadState.hpp"
#include "UnityEngine/AudioSource.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/PlayerPrefs.hpp"
#include "UnityEngine/Resources.hpp"
#include "beatsaber-hook/shared/config/config-utils.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "songcore/shared/SongCore.hpp"

namespace OneFifteen {
    using namespace GlobalNamespace;
    using Core::Clock, Core::Text;
    namespace fs = std::filesystem;
    namespace Songs = SongCore::API::Loading;
    using Level = SongCore::SongLoader::CustomBeatmapLevel;
    using Opening = System::Threading::Tasks::Task_1<UnityW<UnityEngine::AudioClip>>;

    static Level* LevelOf(const Text& hash) { return Songs::AreSongsLoaded() && !Songs::AreSongsRefreshing() ? Songs::GetLevelByHash(hash) : nullptr; }

    /// The map's jump speed, when the player has the map. 0: not known.
    static float SpeedOf(const Core::MatchMap& map) {
        float speed = 0;
        Safely("The map's jump speed", [&] {
            auto level = LevelOf(map.hash);
            if (!level) return;
            auto all = level->_beatmapBasicDatas;
            for (auto i = 0; i < all->_count; i++) {
                auto& e = all->_entries[i];
                if (e.hashCode < 0 || !e.value) continue;
                UnityW<BeatmapCharacteristicSO> mode = e.key.Item1;
                if (mode->get_serializedName() == map.mode && BeatmapDifficultySerializedMethods::SerializedName(e.key.Item2) == map.difficulty) speed = e.value->noteJumpMovementSpeed;
            }
        });
        return speed;
    }

    // ------------------------------------------------------------ the sound

    /// Only the sound, from the map as the site has it, in a folder of its own: the map does not go among the player's. On a thread of its own,
    /// which nobody waits for: whoever is done with it says `stop`.
    struct Fetched {
        Core::Net::Stop stop;
        std::mutex gate;
        /// With `gate`: it is over, and the file, if there is one. Whoever takes the file takes the folder away.
        bool done = false;
        fs::path file;

        static void Away(const fs::path& file) {
            if (file.empty()) return;
            std::error_code e;
            fs::remove_all(file.parent_path(), e);
        }

        static std::shared_ptr<Fetched> Begin(const Text& server, const Text& key, const Text& hash) {
            auto it = std::make_shared<Fetched>();
            std::thread([it, server, key, hash, place = fs::path(getDataDir(std::string_view(MOD_ID))) / "watch"] {
                static std::once_flag once;
                std::error_code e;
                // what an earlier game that was closed in the middle left
                std::call_once(once, [&] { fs::remove_all(place, e); });
                auto folder = place / Core::NewId();
                fs::path file;
                try { file = it->Get(Core::Files::Beside(server) + "/maps/" + hash + ".zip", key, folder); }
                catch (const std::exception& x) { if (!it->stop.Is()) Log.info("No sound for what is watched: {}", x.what()); }
                std::lock_guard lock(it->gate);
                it->done = true;
                if (!it->stop.Is() && !file.empty()) it->file = file;
                else fs::remove_all(folder, e);
            }).detach();
            return it;
        }

        fs::path Get(const Text& url, const Text& key, const fs::path& folder) {
            constexpr uint64_t Large = 200 << 20;
            fs::create_directories(folder);
            auto zip = folder / "map.zip";
            {
                std::ofstream f(zip, std::ios::binary);
                Core::Net::Request r;
                r.url = url;
                r.headers["Authorization"] = "Bearer " + key;
                uint64_t bytes = 0;
                r.sink = [&](std::span<const uint8_t> b) {
                    if ((bytes += b.size()) > Large) throw Core::Net::Error("the map is too large");
                    if (!f.write(reinterpret_cast<const char*>(b.data()), static_cast<std::streamsize>(b.size()))) throw Core::Net::Error("the disk is full");
                };
                auto a = Core::Net::Fetch(r, stop);
                if (a.status != 200) throw Core::Net::Error("the server said " + std::to_string(a.status));
                f.close();
                if (!f) throw Core::Net::Error("the disk is full");
            }
            auto all = folder / "map";
            fs::create_directories(all);
            Core::Unzip(zip, all);
            auto find = [&](const Text& name) {
                auto same = [](unsigned char a, unsigned char b) { return std::tolower(a) == std::tolower(b); };
                for (auto& f : fs::directory_iterator(all)) if (auto n = f.path().filename().string(); std::equal(n.begin(), n.end(), name.begin(), name.end(), same)) return f.path();
                throw Core::Net::Error("the map has no " + name);
            };
            auto info = find("Info.dat");
            if (fs::file_size(info) > 1 << 20) throw Core::Net::Error("the map's Info.dat is too large");
            std::ifstream f(info, std::ios::binary);
            auto name = Core::Watch::SoundFile(std::string(std::istreambuf_iterator<char>(f), {}));
            if (name.empty()) throw Core::Net::Error("the map does not say which file is its sound");
            auto sound = find(name);
            // the game goes by the ending, and does not know a map's own
            auto wav = sound.extension() == ".wav" || sound.extension() == ".WAV";
            auto to = folder / (wav ? "sound.wav" : "sound.ogg");
            fs::rename(sound, to);
            std::error_code e;
            fs::remove_all(all, e);
            fs::remove(zip, e);
            return to;
        }
    };

    /// The song itself, beside the picture. The picture never waits for it.
    class Watcher::Tune {
        /// A sound the game is opening or has open, and how it is given back.
        struct Open {
            SafePtr<AudioClipAsyncLoader> loader;
            /// The player's own map, or else the file we fetched.
            SafePtr<Level> level;
            fs::path file;
            SafePtr<Opening> clip;

            void Free() {
                Safely("Giving a sound back", [&] {
                    if (level) AudioClipAsyncLoaderExtensions::UnloadSong(loader.ptr(), level->beatmapLevelData);
                    else loader->Unload(StringW(file.string()));
                });
                if (!level) std::thread([file = file] { Fetched::Away(file); }).detach();
            }
        };
        /// An opening cannot be broken off: it is let go of as soon as it is over.
        static void Later(std::shared_ptr<Open> o) {
            Game::Instance->OnMain([o] { if (o->clip->get_IsCompleted()) o->Free(); else Later(o); });
        }

        Text server, key, hash;
        std::shared_ptr<Fetched> fetched;
        std::shared_ptr<Open> open;
        SafePtrUnity<UnityEngine::AudioClip> clip;
        SafePtrUnity<UnityEngine::AudioSource> source;
        SafePtrUnity<SongPreviewPlayer> menu;
        bool paused = false;
        float length = 0;
        double look = 0, until = 0;

    public:
        Tune(Text server, Text key) : server(std::move(server)), key(std::move(key)) {}
        ~Tune() { Silence(); }

        /// Another song, or none.
        void Play(const Text& of) {
            Silence();
            // (it becomes part of an address)
            if (of.size() != 40 || of.find_first_not_of("0123456789abcdefABCDEF") != Text::npos) return;
            hash = of;
            for (auto& c : hash) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
            Safely("The sound of what is watched", [&] {
                if (auto level = LevelOf(of); level && level->beatmapLevelData) Start(level, {});
                if (!open) fetched = Fetched::Begin(server, key, hash);
            });
        }

        void Silence() {
            if (auto f = std::move(fetched)) {
                f->stop.Now();
                std::lock_guard lock(f->gate);
                if (!f->file.empty()) std::thread([file = f->file] { Fetched::Away(file); }).detach();
            }
            fetched = nullptr;
            Safely("Silence", [&] {
                if (!source) return;
                source->Stop();
                source->set_clip(nullptr);
                UnityEngine::Object::Destroy(source->get_gameObject());
            });
            source.clear();
            clip.clear();
            if (auto o = std::move(open)) { if (o->clip->get_IsCompleted()) o->Free(); else Later(o); }
            open = nullptr;
            Safely("The menu's music", [&] { if (menu) menu->UnPauseCurrentChannel(); });
            menu.clear();
            hash.clear();
        }

        /// Every frame: gets on with opening it, runs with the picture, stands still with it, and is put right when it is more than 60 ms off.
        void Follow(const std::optional<double>& t, double rate) {
            if (hash.empty()) return;
            if (!Safely("The sound of what is watched", [&] { if (source) Run(t, rate); else Get(); })) Silence();
        }

    private:
        void Start(Level* level, const fs::path& file) {
            auto loader = Part<AudioClipAsyncLoader*>(BSML::Helpers::GetDiContainer());
            auto task = !loader ? nullptr : level ? AudioClipAsyncLoaderExtensions::LoadSong(loader, level->beatmapLevelData) : loader->Load(StringW(file.string()));
            if (!task) return Fetched::Away(file);
            open = std::make_shared<Open>();
            open->loader = loader;
            if (level) open->level = level;
            open->file = file;
            open->clip = task;
        }

        /// The player's own copy did not work: the site's.
        void Failed() {
            auto own = static_cast<bool>(open->level);
            open->Free();
            open = nullptr;
            clip.clear();
            if (own) fetched = Fetched::Begin(server, key, hash);
            else {
                Log.info("No sound for what is watched: the game cannot play it");
                hash.clear();
            }
        }

        void Get() {
            if (fetched) {
                fs::path file;
                {
                    std::unique_lock lock(fetched->gate, std::try_to_lock);
                    if (!lock || !fetched->done) return;
                    file = std::move(fetched->file);
                    fetched->file.clear();
                }
                fetched = nullptr;
                if (!file.empty()) Start(nullptr, file);
                if (!open) hash.clear();
                return;
            }
            if (!open || !open->clip->get_IsCompleted()) return;
            if (!clip) {
                UnityW<UnityEngine::AudioClip> c;
                if (open->clip->get_IsCompletedSuccessfully()) c = open->clip->get_Result();
                if (!c) return Failed();
                clip = c.ptr();
                clip->LoadAudioData();
                until = Clock::Local() + 15000;
            }
            auto state = clip->get_loadState();
            if (state == UnityEngine::AudioDataLoadState::Loading && Clock::Local() < until) return;
            length = clip->get_length();
            if (state != UnityEngine::AudioDataLoadState::Loaded || length <= 0) return Failed();

            for (auto p : UnityEngine::Resources::FindObjectsOfTypeAll<SongPreviewPlayer*>()) if (p && p->get_isActiveAndEnabled()) { menu = p; break; }
            auto s = UnityEngine::GameObject::New_ctor("One Fifteen sound")->AddComponent<UnityEngine::AudioSource*>();
            source = s;
            s->set_playOnAwake(false);
            s->set_spatialBlend(0);
            if (menu) {
                // through the same mixer as the menu's music, so as loud as the player has that
                if (auto theirs = menu->GetComponentInChildren<UnityEngine::AudioSource*>(true)) s->set_outputAudioMixerGroup(theirs->get_outputAudioMixerGroup());
                menu->PauseCurrentChannel();
            }
            s->set_clip(clip.ptr());
            paused = true;
        }

        void Run(const std::optional<double>& t, double rate) {
            if (!t || rate == 0 || *t < 0 || *t >= length - 0.1) {
                if (!paused) source->Pause();
                paused = true;
                return;
            }
            // the picture hurries or slows by at most 3%: with it, so that it need not be put right again and again
            source->set_pitch(static_cast<float>(rate));
            auto now = Clock::Local();
            if (!paused && (now < look || std::abs(source->get_time() - *t) <= 0.06)) return;
            source->set_time(static_cast<float>(*t));
            if (paused) source->Play();
            paused = false;
            look = now + 500;
        }
    };

    // ------------------------------------------------------------ the whole

    Watcher::Watcher(std::function<Text()> server, std::function<Text()> key, std::function<const Core::Match*()> match)
        : server(std::move(server)), key(std::move(key)), match(std::move(match)) {}
    Watcher::~Watcher() { End(); }

    void Watcher::Begin(const Text& matchId, const Core::MatchMap* past) {
        // (it may be the page's, which may change)
        auto over = past ? std::optional(*past) : std::nullopt;
        End();
        Log.info("Watching match {}{}", matchId, over ? ", a map that is over: " + over->matchMapId.value_or("") : std::string(", live"));
        if (over) return Past(std::move(*over));
        if (!Safely("Beginning to watch", [&] {
            from = server();
            with = key();
            watch = std::make_unique<Core::Watch>(from, with, matchId);
            stage = Stage::Make([this] { return Frame(); }, [this] { End(); });
            if (Sound()) tune = std::make_unique<Tune>(from, with);
        })) End();
    }

    void Watcher::End() {
        if (watch || stage || way || inside) Log.info("Not watching any more");
        // what is asked for while it goes finds nothing any more
        auto w = std::move(watch);
        auto s = std::move(stage);
        auto t = std::move(tune);
        auto i = std::move(inside);
        inside = nullptr;
        if (std::exchange(way, nullptr)) Safely("Not going into the map", [] { Game::Instance->maps.Drop(); });
        if (i) Safely("Leaving the map", [&] { i->Leave(); });
        w.reset();
        t.reset();
        if (s) s->End();
        now = {};
        from.clear();
        with.clear();
        run.clear();
        speed = 0;
        tellAt = 0;
    }

    static constexpr auto Choice = "OneFifteen.WatchSound";
    bool Watcher::Sound() {
        if (!sound) sound = UnityEngine::PlayerPrefs::GetInt(Choice, 0) == 1;
        return *sound;
    }
    void Watcher::Sound(bool on) {
        if (Sound() == on) return;
        sound = on;
        UnityEngine::PlayerPrefs::SetInt(Choice, on);
        tune.reset();
        // (in the map there is the map's own)
        if (!watch || !on || inside) return;
        tune = std::make_unique<Tune>(from, with);
        if (now.map) tune->Play(now.map->hash);
    }

    /// Every frame, asked by the stage or by whoever is in the map: what to show.
    const std::vector<Core::Shown>* Watcher::Frame() {
        if (!watch) return nullptr;
        // it has ended by now: this is for the day somebody changes the order
        if (inGameCore && !visit) return End(), nullptr;
        auto local = Clock::Local();
        watch->Frame(local, speed, !inside);
        auto other = run != watch->Now().runId;
        if (other) Another();
        if (tune) tune->Follow(watch->Time(), watch->Rate());
        if (!other && local < tellAt) return &watch->Shown();
        tellAt = local + 250;

        auto going = std::move(now.going);
        auto trouble = now.trouble;
        now = watch->Now();
        now.going = std::move(going);
        now.trouble = trouble;
        auto m = match ? match() : nullptr;
        // the page knows more about the map than the run says
        if (now.map && m) if (auto more = m->MapOf(now.map->id)) now.map = *more;
        if (stage) stage->Cast(now, m && m->teams.size() == 2 ? SidesOf(*m) : Sides{});
        Changed();
        return watch ? &watch->Shown() : nullptr;
    }

    void Watcher::Another() {
        auto& is = watch->Now();
        run = is.runId;
        // another song: that map is not the place for it. What is going on is on the board outside
        if (inside) inside->Leave();
        now.going.reset();
        now.trouble = false;
        if (std::exchange(way, nullptr)) Game::Instance->maps.Drop();
        speed = is.map ? SpeedOf(*is.map) : 0;
        if (tune) tune->Play(is.map ? is.map->hash : "");
    }

    // ------------------------------------------------------------ in the map itself

    // the hash becomes the name of a folder, and not every site is ours
    static bool Fit(const Text& hash) { return hash.size() == 40 && hash.find_first_not_of("0123456789abcdefABCDEF") == Text::npos; }

    void Watcher::Going(Core::MaybeText how, bool trouble) {
        if (!Now()) return;
        now.going = std::move(how);
        now.trouble = trouble;
        Changed();
    }
    void Watcher::Stuck(const Text& why) {
        Log.warn("Not into the map: {}", why);
        way = nullptr;
        Going(why, true);
    }

    void Watcher::Inside() {
        auto is = watch ? watch->Which() : std::nullopt;
        if (!is || way || inside || !Game::Instance->CanEnter()) return;
        if (!Fit(is->hash)) return Stuck("The map cannot be loaded");
        auto mine = way = std::make_shared<int>();
        Going("Loading");
        // (showing that may have ended it all)
        if (way != mine) return;
        Game::Instance->maps.Load(*is, [this, mine](int percent) { if (way == mine) Going("Downloading " + std::to_string(percent) + "%"); }, [this, mine](Core::MaybeText wrong) {
            if (way != mine) return;
            if (wrong) return Stuck(*wrong);
            auto run = watch ? watch->Which() : std::nullopt;
            Enter(run ? run->players : std::vector<Core::RunPlayer>(), true, [this](auto& player, auto& f) { if (watch) watch->Line(player, f); });
        });
    }

    /// A map that is over: it and everybody's play of it are fetched, and in.
    struct Watcher::Fetching {
        std::vector<Core::RunPlayer> people;
        std::map<Text, std::shared_ptr<Core::Timeline>> lines;
        size_t open = 0;
        bool loaded = false;
    };
    void Watcher::Past(Core::MatchMap map) {
        now = {};
        now.past = true;
        now.status.clear();
        now.map = map;
        auto m = match ? match() : nullptr;
        if (!m || !Fit(map.hash)) return Stuck("The map cannot be loaded");
        auto all = std::make_shared<Fetching>();
        for (auto& t : m->teams) {
            auto room = m->teams.size() > 1 ? Core::Lane::Most / 2 : Core::Lane::Most;
            for (auto& p : t.players) {
                if (!room || std::find(map.plays.begin(), map.plays.end(), p.id) == map.plays.end()) continue;
                room--;
                Core::RunPlayer who;
                who.id = p.id; who.name = p.name; who.teamId = t.id; who.state = "done";
                all->people.push_back(who);
            }
        }
        all->open = all->people.size();
        auto mine = way = std::make_shared<int>();
        Going("Loading");
        if (way != mine) return;
        auto ready = [this, mine, all] {
            if (way != mine || !all->loaded || all->open) return;
            std::erase_if(all->people, [&](auto& p) { auto& l = all->lines[p.id]; return !l || !l->Start(); });
            if (all->people.empty()) return Stuck("The plays could not be loaded");
            Enter(all->people, false, [all](auto& player, auto& f) { if (auto l = all->lines.find(player); l != all->lines.end() && l->second) f(*l->second); });
        };
        auto& maps = Game::Instance->maps;
        for (auto& p : all->people) maps.Play(*map.matchMapId, p.id, [=, id = p.id](std::shared_ptr<Core::Timeline> line) {
            all->lines[id] = std::move(line);
            all->open--;
            ready();
        });
        Core::Run run;
        run.id = "past"; run.hash = map.hash; run.mode = map.mode; run.difficulty = map.difficulty;
        maps.Load(run, [this, mine](int percent) { if (way == mine) Going("Downloading " + std::to_string(percent) + "%"); }, [=, this](Core::MaybeText wrong) {
            if (way != mine) return;
            if (wrong) {
                // the plays are of no use without it
                Game::Instance->maps.Drop();
                return Stuck(*wrong);
            }
            all->loaded = true;
            ready();
        });
    }

    void Watcher::Enter(std::vector<Core::RunPlayer> people, bool live, std::function<void(const Text&, const std::function<void(const Core::Timeline&)>&)> line) {
        way = nullptr;
        auto& g = *Game::Instance;
        auto map = g.maps.Loaded();
        if (!g.CanEnter() || !map) return Stuck("Not possible now");
        auto m = match ? match() : nullptr;
        std::optional<Sides> sides;
        if (m && m->teams.size() == 2) sides = SidesOf(*m);
        // a team beside each other, and of each as many as there is room for
        std::vector<Core::RunPlayer> order;
        if (sides) for (auto& s : *sides) {
            auto room = Core::Lane::Most / 2;
            for (auto& p : people) if (p.teamId == s.team.id && room > 0) { room--; order.push_back(p); }
        }
        if (order.empty()) order = std::move(people);
        tune.reset();
        if (stage) stage->On(false);
        Log.info("Going into the map, with {} players", order.size());
        auto clock = [this]() -> Theatre::Moment {
            Frame();
            return watch ? Theatre::Moment{watch->Time(), watch->Rate(), now.status} : Theatre::Moment{};
        };
        if (Safely("Going into the map", [&] {
            inside = Theatre::Enter(*map, std::move(order), std::move(sides), m && now.map ? Core::Deciding(*m, now.map->id) : Core::Deciding(), live ? std::function<Theatre::Moment()>(clock) : nullptr, std::move(line), [this](const Theatre* t) { Outside(t); });
        })) return Going({});
        inside = nullptr;
        Outside(nullptr);
        Stuck("The map cannot be loaded");
    }

    /// The menu comes back. When it was ended from here nothing is watched any more, and there is nothing to do. Null: it never came that far.
    void Watcher::Outside(const Theatre* t) {
        if (!Now() || inside.get() != t) return;
        inside = nullptr;
        Log.info("Out of the map, the menu is back");
        if (now.past) { if (t) Finished(); return; }
        if (stage) stage->On(true);
        if (!Sound() || !watch) return;
        tune = std::make_unique<Tune>(from, with);
        if (now.map) tune->Play(now.map->hash);
    }
}
