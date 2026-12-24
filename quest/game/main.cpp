#include "../core/Log.hpp"
#ifdef EMU_SERVER
#include "../emu/Emu.hpp"
#endif
#include "Game.hpp"
#include "Log.hpp"
#include "Room.hpp"
#include "beatsaber-hook/shared/utils/il2cpp-functions.hpp"
#include "UnityEngine/Application.hpp"
#include "beatsaber-hook/shared/config/config-utils.hpp"
#include "bsml/shared/BSML.hpp"
#include "custom-types/shared/register.hpp"
#include "scotland2/shared/modloader.h"

#define EXPORT extern "C" __attribute__((visibility("default")))

/// A new version that did not work: the one before is back at the next start.
static bool off = false;

// Scotland2 calls these: setup as soon as the mod is found, late_load once the game's own code is up.
EXPORT void setup(CModInfo* info) noexcept {
    *info = {MOD_ID, MOD_VERSION, 0};
    // before anything of a new version that may go wrong
    std::string begins;
    try {
        auto b = OneFifteen::Core::Updates::Begins(getDataDir(std::string_view(MOD_ID)), OneFifteen::Installed(), MOD_VERSION);
        off = b.off;
        begins = b.said;
    }
    catch (const std::exception& e) { begins = std::string("Whether this version works is not known: ") + e.what(); }
    Paper::Logger::RegisterFileContextId(OneFifteen::GameLog.tag);
    // (without a folder to write in there still is the game's own log)
    try {
        std::filesystem::path dir = getDataDir(std::string_view(MOD_ID));
        // first of all: a start that ends in the next moment is the one whose log is wanted most
        try { OneFifteen::Core::Logs::Begins(OneFifteen::Core::Sites::FolderAtStart(dir), OneFifteen::OwnLog().Id()); }
        catch (const std::exception& e) { OneFifteen::Log.warn("This start is not on the list of logs to send: {}", e.what()); }
        OneFifteen::OwnLog().Open(dir / "logs");
    }
    catch (const std::exception& e) { OneFifteen::GameLog.warn("No log of our own: {}", e.what()); }
    OneFifteen::Log.info("One Fifteen {}, Quest: found by the mod loader", MOD_VERSION);
    if (!begins.empty()) OneFifteen::Log.warn("{}", begins);
    OneFifteen::Core::Log::Info = [](std::string_view s) { OneFifteen::Log.info("{}", s); };
    OneFifteen::Core::Log::Warn = [](std::string_view s) { OneFifteen::Log.warn("{}", s); };
}

EXPORT void late_load() noexcept {
    using namespace OneFifteen;
    if (off) return;
    // what a step is about to do is on the disk before it: most of what can go wrong here ends the game at once
    auto step = [](const char* what) { Log.info("{}", what); OwnLog().Flush(100); };
    try {
        step("Loading: the game's code");
        il2cpp_functions::Init();
        Safely("Which game", [] { Log.info("Beat Saber {}, Unity {}", static_cast<std::string>(UnityEngine::Application::get_version()), static_cast<std::string>(UnityEngine::Application::get_unityVersion())); });
        step("Loading: BSML");
        BSML::Init();
        step("Loading: our types");
        custom_types::Register::AutoRegister();
        step("Loading: hooks");
        if (!InstallHooks()) return Log.error("One Fifteen stays off: this is not the game it was made for");
        step("Loading: the button in the menu");
        AddRoomButton();
#ifdef EMU_SERVER
        Emu::Begin();
#endif
        Log.info("One Fifteen {} loaded", MOD_VERSION);
    }
    catch (const std::exception& e) { Log.error("One Fifteen stays off: {}", e.what()); }
    catch (...) { Log.error("One Fifteen stays off: something unknown"); }
}
