#include "Log.hpp"

#include <sys/system_properties.h>

#include <unordered_set>

#include "Game.hpp"
#include "Unity/XR/Oculus/Performance.hpp"
#include "UnityEngine/Application.hpp"
#include "UnityEngine/LogType.hpp"
#include "UnityEngine/SystemInfo.hpp"
#include "UnityEngine/XR/XRSettings.hpp"
#include "custom-types/shared/delegate.hpp"
#include "scotland2/shared/modloader.h"
#include "songcore/shared/SongCore.hpp"

namespace OneFifteen {
    using Core::LogFile;

    // never taken apart: other threads still speak while the game closes
    LogFile& OwnLog() { static auto& log = *new LogFile(); return log; }

    void Both::Say(LogFile::Level level, const std::string& s) {
        // ours first: it is the one that has to be there after a crash
        OwnLog().Add(level, s);
        if (level == LogFile::Info) GameLog.info("{}", s);
        else if (level == LogFile::Warn) GameLog.warn("{}", s);
        else GameLog.error("{}", s);
    }

    static std::string Property(const char* name) {
        char value[PROP_VALUE_MAX] = "";
        __system_property_get(name, value);
        return value;
    }

    void TellMachine() {
        using UnityEngine::SystemInfo, UnityEngine::XR::XRSettings;
        // each by itself: one that is not to be had is no reason to miss the others
        Safely("Which headset", [] {
            Log.info("Headset: {} {} ({}), {}", Property("ro.product.manufacturer"), Property("ro.product.model"), Property("ro.product.device"), static_cast<std::string>(SystemInfo::get_operatingSystem()));
            Log.info("System: Android {}, build {}, {}", Property("ro.build.version.release"), Property("ro.build.display.id"), Property("ro.build.version.incremental"));
        });
        Safely("Which hardware", [] { Log.info("Hardware: {}, {} MB for the game to see", static_cast<std::string>(SystemInfo::get_graphicsDeviceName()), SystemInfo::get_systemMemorySize()); });
        Safely("Which picture", [] { Log.info("Picture: through {}, {} x {} for each eye", static_cast<std::string>(XRSettings::get_loadedDeviceName()), XRSettings::get_eyeTextureWidth(), XRSettings::get_eyeTextureHeight()); });
        Safely("Which refresh rate", [] {
            float_t rate = 0;
            if (Unity::XR::Oculus::Performance::TryGetDisplayRefreshRate(ByRef<float_t>(rate))) Log.info("Refresh rate: {} Hz", rate);
            else Log.info("Refresh rate: the headset does not say");
        });
        Safely("Which mods", [] {
            auto all = modloader_get_loaded();
            std::string list;
            for (size_t i = 0; i < all.size; i++) {
                auto& m = all.array[i].info;
                list += (list.empty() ? "" : ", ") + std::string(m.id ? m.id : "?") + " " + (m.version ? m.version : "?");
            }
            Log.info("Mods: {}", list);
            modloader_free_results(&all);
        });
        Safely("Which songs", [] {
            if (SongCore::API::Loading::AreSongsLoaded()) Log.info("Songs: {} of the player's own", SongCore::API::Loading::GetAllLevels().size());
            else Log.info("Songs: still loading");
        });
    }

    void HearErrors() {
        UnityEngine::Application::add_logMessageReceived(custom_types::MakeDelegate<UnityEngine::Application_LogCallback*>(std::function<void(StringW, StringW, UnityEngine::LogType)>([](StringW what, StringW where, UnityEngine::LogType kind) {
            constexpr size_t Most = 50;
            static auto& told = *new std::unordered_set<size_t>();
            if (kind.value__ != UnityEngine::LogType::Exception.value__ || told.size() >= Most) return;
            try {
                // the same one may come with every frame: nothing is made of it then
                auto of = [](StringW s) { return s ? std::hash<std::u16string_view>()(static_cast<std::u16string_view>(s)) : 0; };
                if (!told.insert(of(what) * 31 + of(where)).second) return;
                auto text = [](StringW s) { return s ? static_cast<std::string>(s) : std::string(); };
                OwnLog().Add(LogFile::Error, "The game or a mod: " + text(what) + "\n" + text(where) + (told.size() == Most ? "\n(no more of these are written down)" : ""));
            } catch (...) {}
        })));
    }
}
