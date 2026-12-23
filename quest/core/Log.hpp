#pragma once
#include <functional>
#include <string>
#include <string_view>

namespace OneFifteen::Core::Log {
    /// Where the core's words go. The game part points these at the game's log and at our own file (LogFile).
    inline std::function<void(std::string_view)> Info = [](std::string_view) {};
    inline std::function<void(std::string_view)> Warn = [](std::string_view) {};

    /// Whole milliseconds, for a line.
    inline std::string Ms(double ms) { return std::to_string(static_cast<long long>(ms < 0 ? ms - .5 : ms + .5)) + " ms"; }
}
