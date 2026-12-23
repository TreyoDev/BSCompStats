#include "Emu.hpp"

#include <filesystem>
#include <fstream>
#include <sstream>

#include "../game/Game.hpp"
#include "GlobalNamespace/AudioTimeSyncController.hpp"
#include "GlobalNamespace/GamePause.hpp"
#include "GlobalNamespace/GameSongController.hpp"
#include "GlobalNamespace/PauseController.hpp"
#include "HMUI/ViewController.hpp"
#include "TMPro/TMP_Text.hpp"
#include "UnityEngine/Component.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/SceneManagement/Scene.hpp"
#include "UnityEngine/SceneManagement/SceneManager.hpp"
#include "UnityEngine/Time.hpp"
#include "UnityEngine/Transform.hpp"
#include "UnityEngine/UI/Button.hpp"
#include "beatsaber-hook/shared/config/config-utils.hpp"

DECLARE_CLASS_CODEGEN(OneFifteen::Emu, Hand, UnityEngine::MonoBehaviour) { DECLARE_INSTANCE_METHOD(void, Update); };
DEFINE_TYPE(OneFifteen::Emu, Hand);

namespace OneFifteen::Emu {
    using namespace GlobalNamespace;
    using UnityEngine::SceneManagement::SceneManager;

    static std::filesystem::path Dir() { return getDataDir(std::string_view(MOD_ID)); }

    /// The first one that is really in a scene and switched on.
    template <class T> T* There() {
        for (auto x : UnityEngine::Resources::FindObjectsOfTypeAll<T*>())
            if (auto p = static_cast<T*>(x); p->get_gameObject()->get_activeInHierarchy()) return p;
        return nullptr;
    }

    static std::string Words(UnityEngine::UI::Button* b) {
        std::string s;
        for (auto t : b->GetComponentsInChildren<TMPro::TMP_Text*>(true)) s += (s.empty() ? "" : " ") + static_cast<std::string>(static_cast<TMPro::TMP_Text*>(t)->get_text());
        return s;
    }

    static std::vector<UnityEngine::UI::Button*> Buttons() {
        std::vector<UnityEngine::UI::Button*> all;
        for (auto b : UnityEngine::Resources::FindObjectsOfTypeAll<UnityEngine::UI::Button*>())
            if (auto p = static_cast<UnityEngine::UI::Button*>(b); p->get_gameObject()->get_activeInHierarchy()) all.push_back(p);
        return all;
    }

    static void Look() {
        std::string s;
        for (auto i = 0; i < SceneManager::get_sceneCount(); i++) s += static_cast<std::string>(SceneManager::GetSceneAt(i).get_name()) + " ";
        Log.info("EMU scenes: {}", s);
        for (auto v : UnityEngine::Resources::FindObjectsOfTypeAll<HMUI::ViewController*>())
            if (auto p = static_cast<HMUI::ViewController*>(v); p->get_gameObject()->get_activeInHierarchy()) Log.info("EMU screen: {}", static_cast<std::string>(p->get_name()));
        for (auto b : Buttons()) Log.info("EMU button: {} [{}]{}", static_cast<std::string>(b->get_name()), Words(b), b->IsInteractable() ? "" : " off");
    }

    static void Press(const std::string& what) {
        for (auto b : Buttons())
            if (static_cast<std::string>(b->get_name()) == what || Words(b) == what) {
                Log.info("EMU pressing {}", what);
                return b->get_onClick()->Invoke();
            }
        Log.warn("EMU no button {}", what);
    }

    static void Say(const char* when) {
        auto a = There<AudioTimeSyncController>();
        auto g = There<PauseController>();
        if (!a) return;
        Log.info("EMU song {}: at {:.3f} state {} scale {} real {:.0f} ours {} paused {}", when, a->get_songTime(), a->get_state().value__, UnityEngine::Time::get_timeScale(), Core::Clock::Local(),
                 Current() != nullptr, g ? static_cast<int>(g->_paused.value__) : -1);
    }

    /// Every way there is to stop a song, one after the other.
    static void PauseAll() {
        Say("before");
        if (auto p = There<PauseController>()) {
            p->HandleMenuButtonTriggered(); Say("menu button");
            p->HandleHMDUnmounted(); Say("headset off");
            p->HandleFocusWasCaptured(); Say("focus taken");
            p->HandleControllersDidDisconnectEvent(); Say("controllers gone");
            p->OnApplicationPause(true); Say("put to sleep");
            p->Pause(); Say("Pause");
            if (auto g = p->_gamePause) { g->Pause(); Say("GamePause"); }
        }
        if (auto s = There<GameSongController>()) { s->PauseSong(); Say("PauseSong"); }
        if (auto a = There<AudioTimeSyncController>()) { a->Pause(); Say("sound's Pause"); }
    }

    static void Do(const std::string& line) {
        std::istringstream in(line);
        std::string what, rest;
        in >> what;
        std::getline(in >> std::ws, rest);
        if (what == "look") Look();
        else if (what == "press") Press(rest);
        else if (what == "begin") Game::Begin();
        else if (what == "pause") PauseAll();
        else if (what == "restart") { if (auto p = There<PauseController>()) p->Restart(); Say("restart"); }
        else if (what == "quit") { if (auto p = There<PauseController>()) p->HandlePauseMenuManagerDidPressMenuButton(); Say("menu pressed in the pause menu"); }
        else if (what == "session" && Game::Instance) {
            auto& s = Game::Instance->session;
            Log.info("EMU session: linked {} connected {} code {} in song {} can enter {}", s.Linked(), s.Connected(), !s.Code().empty(), s.InSong(), Game::Instance->CanEnter());
        } else Log.warn("EMU does not know {}", what);
    }

    void Hand::Update() {
        Safely("EMU", [] {
            static double next = 0, said = 0;
            auto now = Core::Clock::Local();
            if (now - said > 1000) { said = now; Say("now"); }
            if (now < next) return;
            next = now + 200;
            auto f = Dir() / "do.txt";
            std::error_code e;
            if (!std::filesystem::exists(f, e)) return;
            std::vector<std::string> lines;
            { std::ifstream in(f); for (std::string l; std::getline(in, l);) if (!l.empty()) lines.push_back(l); }
            std::filesystem::remove(f, e);
            for (auto& l : lines) Safely(l.c_str(), [&] { Do(l); });
        });
    }

    void Begin() {
        auto o = UnityEngine::GameObject::New_ctor("OneFifteenEmu");
        UnityEngine::Object::DontDestroyOnLoad(o);
        o->AddComponent<Hand*>();
        Log.warn("EMU: this is a build for tests in the emulator, with another server");
    }
}
