#include "Game.hpp"
#include "Theatre.hpp"
#include "GlobalNamespace/GamePause.hpp"
#include "GlobalNamespace/GameSongController.hpp"
#include "GlobalNamespace/MainFlowCoordinator.hpp"
#include "GlobalNamespace/PauseController.hpp"
#include "GlobalNamespace/StandardLevelRestartController.hpp"
#include "GlobalNamespace/StandardLevelScenesTransitionSetupDataSO.hpp"
#include "System/Func_1.hpp"
#include "UnityEngine/SceneManagement/Scene.hpp"
#include "UnityEngine/SceneManagement/SceneManager.hpp"
#include "UnityEngine/WaitUntil.hpp"
#include "beatsaber-hook/shared/utils/hooking.hpp"
#include "custom-types/shared/delegate.hpp"

namespace OneFifteen {
    using namespace GlobalNamespace;
    using UnityEngine::WaitUntil;

    MAKE_HOOK_MATCH(TheMenu, &MainFlowCoordinator::DidActivate, void, MainFlowCoordinator* self, bool first, bool added, bool enabling) {
        TheMenu(self, first, added, enabling);
        Safely("Beginning", [] { Game::Begin(); });
    }

    MAKE_HOOK_MATCH(TheScene, &UnityEngine::SceneManagement::SceneManager::Internal_ActiveSceneChanged, void, UnityEngine::SceneManagement::Scene from, UnityEngine::SceneManagement::Scene to) {
        Safely("Which scene", [&] {
            inGameCore = to.get_name() == "GameCore";
            if (inGameCore) visit = Theatre::On();
        });
        TheScene(from, to);
    }

    // The game waits for its sound to be loaded before it begins a song. In a match it also waits for the shared moment. Nothing has begun
    // at that point, so nothing has to be paused, moved or sped up. Keeps whatever wait it was given.
    MAKE_HOOK_MATCH(HoldTheStart, &GameSongController::get_waitUntilIsReadyToStartTheSong, WaitUntil*, GameSongController* self) {
        auto own = HoldTheStart(self);
        auto song = Current();
        if (!song || !song->Holding()) return own;
        Safely("Holding the start", [&] {
            own = WaitUntil::New_ctor(custom_types::MakeDelegate<System::Func_1<bool>*>(std::function<bool()>([own = SafePtr<WaitUntil>(own)] {
                // when in doubt it waits: whoever is held can leave
                auto go = false;
                Safely("Holding", [&] {
                    auto song = Current();
                    go = (!own.ptr() || !own.ptr()->get_keepWaiting()) && (!song || song->MayBegin());
                });
                return go;
            })));
        });
        return own;
    }

    // Nobody can pause a match song. Everything that pauses goes through the first of these: the menu button, the headset coming off, the
    // system's menu taking the focus, the game being put to sleep, "start paused", and other mods. The other three are what it does then, in
    // case a mod does it by itself. All of them only while a song of ours is on.

    MAKE_HOOK_MATCH(NoPause, &PauseController::Pause, void, PauseController* self) { if (!Current() && !Theatre::On()) NoPause(self); }

    // Who watches in the map holds no sabers, and there is nothing to pause: the menu button puts the desk away and brings it back. (Only the button:
    // a headset that comes off is no press.)
    MAKE_HOOK_MATCH(TheButton, &PauseController::HandleMenuButtonTriggered, void, PauseController* self) {
        // (a song of the player's own comes before everything)
        if (!Theatre::On() || Current()) return TheButton(self);
        Safely("The menu button", [] { Theatre::Now()->Button(); });
    }
    MAKE_HOOK_MATCH(NoGamePause, &GamePause::Pause, void, GamePause* self) { if (!Current()) NoGamePause(self); }
    MAKE_HOOK_MATCH(NoSongPause, &GameSongController::PauseSong, void, GameSongController* self) { if (!Current()) NoSongPause(self); }
    MAKE_HOOK_MATCH(NoSoundPause, &AudioTimeSyncController::Pause, void, AudioTimeSyncController* self) { if (!Current()) NoSoundPause(self); }

    // A match map is played once: only an organiser restarts it.
    MAKE_HOOK_MATCH(NoRestart, &StandardLevelRestartController::RestartLevel, void, StandardLevelRestartController* self) { if (!Current()) NoRestart(self); }

    // Every way out of a song ends here: refused in a match unless the song is over, had not begun, or we asked. Its result is taken here too,
    // before the way back to the menu.
    MAKE_HOOK_MATCH(TheEnd, &StandardLevelScenesTransitionSetupDataSO::Finish, void, StandardLevelScenesTransitionSetupDataSO* self, LevelCompletionResults* results) {
        // a fault of ours must not keep anyone in a song
        auto may = true;
        if (auto song = Current()) Safely("The end", [&] { may = song->MayEnd(results); });
        if (may) TheEnd(self, results);
    }

#define ALL_HOOKS(X) X(TheMenu) X(TheScene) X(HoldTheStart) X(NoPause) X(TheButton) X(NoGamePause) X(NoSongPause) X(NoSoundPause) X(NoRestart) X(TheEnd)

    bool InstallHooks() {
        // asked for all of them first: the library ends the game for one that is not there
        auto all = true;
#define IS_THERE(name) if (!Hook_##name::getInfo()) { Log.error("The game has no place for our hook {}", #name); all = false; }
        ALL_HOOKS(IS_THERE)
        if (!all) return false;
        // each is on the disk before it is done, so that the last line says where it stopped. The game is still loading: nobody waits for this but it
#define PUT_IN(name) Log.info("Hook {}", #name); OwnLog().Flush(100); INSTALL_HOOK(GameLog, name)
        ALL_HOOKS(PUT_IN)
        Log.info("All hooks are in");
        return true;
    }
}
