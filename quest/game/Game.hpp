#pragma once
#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <vector>

#include "../core/Around.hpp"
#include "Log.hpp"
#include "Maps.hpp"
#include "Song.hpp"
#include "Watcher.hpp"
#include "UnityEngine/MonoBehaviour.hpp"
#include "Zenject/DiContainer.hpp"
#include "custom-types/shared/macros.hpp"

/// Lives as long as the game and passes on its frames.
DECLARE_CLASS_CODEGEN(OneFifteen, Host, UnityEngine::MonoBehaviour) {
    DECLARE_INSTANCE_METHOD(void, Update);
    DECLARE_INSTANCE_METHOD(void, LateUpdate);
    DECLARE_INSTANCE_METHOD(void, OnApplicationPause, bool paused);
    DECLARE_INSTANCE_METHOD(void, OnApplicationQuit);
};

namespace OneFifteen {
    /// Whether the nth time is worth a line: what goes wrong in every frame is not told ninety times a second.
    inline bool Worth(unsigned n) { return n <= 5 || !(n & (n - 1)); }

    /// Nothing of ours may ever reach into the game's own frame. False when it went wrong.
    template <class F> bool Safely(const char* what, F f) {
        // of this place in the code
        static std::atomic<unsigned> times = 0;
        try { f(); return true; }
        catch (const std::exception& e) { if (auto n = ++times; Worth(n)) Log.error("{}: {}{}", what, e.what(), n > 5 ? " (" + std::to_string(n) + " times by now)" : std::string()); }
        catch (...) { if (auto n = ++times; Worth(n)) Log.error("{}: something unknown{}", what, n > 5 ? " (" + std::to_string(n) + " times by now)" : std::string()); }
        return false;
    }

    /// Asks the game for one of its parts. Null when it has none, or no menu to ask.
    template <class T> T Part(Zenject::DiContainer* c) { return !c ? nullptr : reinterpret_cast<T>(c->TryResolve(static_cast<System::Type*>(csTypeOf(T)))); }
    /// The same, for what we cannot do without.
    template <class T> T Need(Zenject::DiContainer* c) {
        auto p = Part<T>(c);
        if (!p) throw std::runtime_error(std::string("the game has no ") + il2cpp_utils::il2cpp_type_check::il2cpp_no_arg_class<T>::get()->name);
        return p;
    }

    /// Gives the session its time each frame, and does in the game what it asks for.
    class Game : public Core::IGame {
    public:
        static Game* Instance;
        /// Once the menu is there: before that nothing can be done anyway. Again after the settings were applied: then it is there already.
        static void Begin();

        Core::Sites sites;
        /// With the site in use: another one after a move, so nobody keeps it.
        Core::Session& Session() { return sites.Session(); }
        Maps maps;
        Watcher watcher;
        Core::Around around;
        /// The others beside the player while they play.
        Core::Choice beside;
        Core::Updates updates;
        std::shared_ptr<Song> song;

        /// From any thread: done in the next frame.
        void OnMain(std::function<void()> f);
        void Update();
        void LateUpdate();
        void Sleeps(bool asleep);

        bool CanEnter() override;
        bool InOtherSong() override;
        void Load(const Core::Run& run, std::function<void(int)> percent, std::function<void(Core::MaybeText)> done) override;
        void Enter(const Core::Run& run) override;
        void BeginAt(double local) override;
        void Leave() override;
        /// The song is over and its scene is gone.
        void Gone();

    private:
        Game(Core::Mod mod);
        void AskWho();
        /// The first session, or one with another site.
        void Took();

        std::mutex gate;
        std::vector<std::function<void()>> waiting;
        // let go of a frame later: it is what tells us that it is over
        std::shared_ptr<Song> gone;
        bool started = false;
        std::optional<Core::Account> account;
        double askUntil = 0;
    };

    /// Our file in the folder the mod loader copies at the next start. Empty: it is not where we look for it, or not ours to change.
    std::filesystem::path Installed();

    /// The active scene is the one a song is played in.
    extern bool inGameCore;
    /// It is there for watching a map from the inside, which is no song of the player's.
    extern bool visit;
    /// The song of ours that is on, if there is one.
    inline Song* Current() { return Game::Instance ? Game::Instance->song.get() : nullptr; }
    /// False when the game has no place for one of them. Then there is none: half of what we do would be worse than nothing.
    bool InstallHooks();
}
