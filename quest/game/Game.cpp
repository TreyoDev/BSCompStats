#include "Game.hpp"

#include <dlfcn.h>
#include <unistd.h>

#include "GlobalNamespace/GameScenesManager.hpp"
#include "GlobalNamespace/IPlatformUserModel.hpp"
#include "GlobalNamespace/UserInfo.hpp"
#include "Room.hpp"
#include "System/Collections/Generic/List_1.hpp"
#include "System/Threading/CancellationToken.hpp"
#include "System/Threading/Tasks/Task_1.hpp"
#include "UnityEngine/Application.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Resources.hpp"
#include "beatsaber-hook/shared/config/config-utils.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "scotland2/shared/modloader.h"
#include "songcore/shared/SongCore.hpp"

DEFINE_TYPE(OneFifteen, Host);

namespace OneFifteen {
    void Host::Update() { Safely("Update", [] { Game::Instance->Update(); }); }
    // after the game has moved everything for this frame: what is taken down is what is seen
    void Host::LateUpdate() { Safely("LateUpdate", [] { Game::Instance->LateUpdate(); }); }
    void Host::OnApplicationPause(bool paused) { Safely("OnApplicationPause", [=] { Game::Instance->Sleeps(paused); }); }

    void Host::OnApplicationQuit() {
        GameLog.info("The game closes");
        OwnLog().Close();
    }

    /// For the emulator: another address for our own site.
#ifdef EMU_SERVER
    static constexpr auto Instead = EMU_SERVER;
#else
    static constexpr auto Instead = "";
#endif
    using Who = System::Threading::Tasks::Task_1<GlobalNamespace::UserInfo*>;
    static SafePtr<Who> who;

    Game* Game::Instance = nullptr;
    bool inGameCore = false, visit = false;

    static std::filesystem::path Dir() { return getDataDir(std::string_view(MOD_ID)); }

    static Core::Text Releases() {
        std::string_view at = Instead;
        if (at.empty()) return Core::Updates::Home;
        at.remove_prefix(at.find("://") + 3);
        return "https://" + Core::Text(at.substr(0, at.find('/'))) + "/releases/";
    }

    std::filesystem::path Installed() {
        // this very code: from the copy the loader made
        Dl_info own{};
        if (!dladdr(reinterpret_cast<const void*>(&Installed), &own) || !own.dli_fname) return {};
        std::filesystem::path runs = own.dli_fname;
        auto file = modloader::get_modloader_root_load_path() / runs.parent_path().filename() / runs.filename();
        std::error_code e;
        // (a loader that uses the file itself, or has it elsewhere, is not one we know)
        if (!std::filesystem::is_regular_file(file, e) || std::filesystem::equivalent(file, runs, e) || e) return {};
        return access(file.c_str(), W_OK) || access(file.parent_path().c_str(), W_OK) ? std::filesystem::path() : file;
    }

    // (a session with another site is made on another thread: nothing is asked of the game there)
    Game::Game(Core::Mod mod)
        : sites(Dir(), [this, mod](auto& dir, auto& server) { return std::make_unique<Core::Session>(*this, Core::Session::Setup{.dir = dir, .server = server, .mod = mod, .log = &OwnLog(), .folder = modloader::get_application_id()}); }, Instead),
          maps(*this, Dir()),
          watcher([this] { return Session().Server(); }, [this] { return Session().KeyFor(Session().Server()); }, [this]() -> const Core::Match* {
              auto& page = Session().Page();
              return page && page->match ? &*page->match : nullptr;
          }),
          around(sites, [this](auto& match, auto past) { watcher.Begin(match, past); }, [this] { watcher.End(); }),
          beside(Dir() / "beside.txt"),
          updates({.dir = Dir(), .installed = Installed(), .version = mod.version, .platform = "quest " + mod.gameVersion.substr(0, mod.gameVersion.find('_')), .home = Releases()}) {
        around.Updates = &updates;
        updates.Changed = [this] { OnMain([] { ShowRoom(); }); };
    }

    void Game::Begin() {
        if (Instance) return;
        Log.info("The menu is there");
        Safely("Errors of the game will not be in the log", HearErrors);
        TellMachine();
        Instance = new Game({MOD_VERSION, "quest", static_cast<std::string>(UnityEngine::Application::get_version())});
        Instance->around.Changed = [] { ShowRoom(); };
        Instance->around.Moved = [] { Instance->Took(); RoomMoved(); };
        Instance->watcher.Changed = [] { ShowRoom(); };
        Instance->watcher.Finished = [] { Instance->around.Watched(); };
        Instance->Took();
        Safely("Asking whose game this is", [] {
            if (auto model = Part<GlobalNamespace::IPlatformUserModel*>(BSML::Helpers::GetDiContainer()))
                who = model->GetUserInfo(System::Threading::CancellationToken::get_None());
        });
        Instance->askUntil = Core::Clock::Local() + 10000;
        auto o = UnityEngine::GameObject::New_ctor("OneFifteen");
        UnityEngine::Object::DontDestroyOnLoad(o);
        o->AddComponent<Host*>();
        Log.info("Ready, with the site {}", Instance->sites.Host());
    }

    void Game::Took() {
        auto& s = Session();
        s.Changed = [] { ShowRoom(); };
        // after Around has closed what was open: pictures of other matches go too, before the map of our own is loaded
        s.Closing = [this, close = std::move(s.Closing)] {
            close();
            auto& state = Session().State();
            maps.Keep({state && state->match ? &*state->match : nullptr});
        };
        maps.Moved();
        if (account) s.SetAccount(*account);
        if (started) s.Start();
    }

    /// Only for organisers to read, and for the replay file: who someone is, the key says.
    void Game::AskWho() {
        auto asked = static_cast<bool>(who);
        if (asked && !who->get_IsCompleted() && Core::Clock::Local() < askUntil) return;
        started = true;
        if (!updates.Can()) Log.warn("This mod cannot update itself here");
        updates.Go();
        Safely("Whose game this is", [&] {
            if (!asked || !who->get_IsCompletedSuccessfully()) return Log.warn("The game does not say whose account this is");
            if (auto u = who->get_Result()) account = Core::Account{static_cast<std::string>(u->platformUserId), static_cast<std::string>(u->userName)};
        });
        who.clear();
        if (account) Session().SetAccount(*account);
        Session().Start();
    }

    void Game::OnMain(std::function<void()> f) {
        std::lock_guard lock(gate);
        waiting.push_back(std::move(f));
    }

    void Game::Update() {
        gone.reset();
        std::vector<std::function<void()>> now;
        {
            std::lock_guard lock(gate);
            now.swap(waiting);
        }
        for (auto& f : now) Safely("A message from another thread", f);
        if (!started) AskWho();
        sites.Tick();
        maps.Tick();
        if (!Session().InSong() && !inGameCore) RoomFrame();
        updates.Allow(!inGameCore && !song && !Session().Busy() && !around.Now().watching);
        if (auto s = song) s->Tick();
    }

    void Game::LateUpdate() { if (song) song->Frame(); }
    void Game::Sleeps(bool asleep) {
        // (it is also told that it is awake when it begins)
        static auto was = false;
        if (std::exchange(was, asleep) != asleep) OwnLog().Sleeps(asleep);
        if (song) song->Sleeps(asleep);
    }

    bool Game::InOtherSong() { return inGameCore && !song && !visit; }

    bool Game::CanEnter() {
        if (song || inGameCore || !SongCore::API::Loading::AreSongsLoaded() || SongCore::API::Loading::AreSongsRefreshing()) return false;
        static SafePtrUnity<GlobalNamespace::GameScenesManager> scenes;
        if (!scenes) {
            auto all = UnityEngine::Resources::FindObjectsOfTypeAll<GlobalNamespace::GameScenesManager*>();
            if (all.size() == 0) return false;
            scenes = static_cast<GlobalNamespace::GameScenesManager*>(all[0]);
        }
        if (scenes->get_isInTransition()) return false;
        auto menu = false;
        for (auto name : ListW<StringW>(scenes->GetCurrentlyLoadedSceneNames())) {
            if (name == "GameCore") return false;
            menu |= name == "MainMenu";
        }
        return menu;
    }

    void Game::Load(const Core::Run& run, std::function<void(int)> percent, std::function<void(Core::MaybeText)> done) {
        // it has ended by now: this is for the day somebody changes the order
        watcher.End();
        maps.Load(run, std::move(percent), std::move(done));
    }

    void Game::Enter(const Core::Run& run) {
        auto map = maps.Loaded();
        // loaded for another run after all: it is loaded again
        if (!map || map->runId != run.id) {
            Log.warn("The map in memory is not this run's");
            return Session().Ended();
        }
        song = std::make_shared<Song>(run, *map, *this);
        if (!Safely("Entering the song", [&] { song->Enter(); })) Gone();
    }

    void Game::BeginAt(double local) { if (song) song->BeginAt(local); }
    void Game::Leave() {
        if (!song) return Session().Ended();
        Safely("Leaving the song", [&] { song->Leave(); });
    }

    void Game::Gone() {
        gone = std::move(song);
        song = nullptr;
        Session().Ended();
    }
}
