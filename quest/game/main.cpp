#include "../core/Log.hpp"
#include "Game.hpp"
#include "Log.hpp"
#include "Room.hpp"
#include "beatsaber-hook/shared/utils/il2cpp-functions.hpp"
#include "bsml/shared/BSML.hpp"
#include "custom-types/shared/register.hpp"
#include "scotland2/shared/modloader.h"

#define EXPORT extern "C" __attribute__((visibility("default")))

// Scotland2 calls these: setup as soon as the mod is found, late_load once the game's own code is up.
EXPORT void setup(CModInfo* info) noexcept {
    *info = {MOD_ID, MOD_VERSION, 0};
    Paper::Logger::RegisterFileContextId(OneFifteen::Log.tag);
    OneFifteen::Core::Log::Info = [](std::string_view s) { OneFifteen::Log.info("{}", s); };
    OneFifteen::Core::Log::Warn = [](std::string_view s) { OneFifteen::Log.warn("{}", s); };
}

EXPORT void late_load() noexcept {
    il2cpp_functions::Init();
    BSML::Init();
    custom_types::Register::AutoRegister();
    OneFifteen::InstallHooks();
    OneFifteen::AddRoomButton();
    OneFifteen::Log.info("One Fifteen {} loaded", MOD_VERSION);
}
