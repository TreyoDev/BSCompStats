#pragma once
#include <functional>
#include <string_view>

namespace OneFifteen::Core::Log {
    /// Where the core's words go. The game part points these at the game's log.
    inline std::function<void(std::string_view)> Info = [](std::string_view) {};
    inline std::function<void(std::string_view)> Warn = [](std::string_view) {};
}
