#pragma once
#include <fmt/format.h>

#include "../core/LogFile.hpp"
#include "paper2_scotland2/shared/logger.hpp"

namespace OneFifteen {
    /// Lands in ModData/com.beatgames.beatsaber/logs2/OneFifteen.log and in logcat.
    static constexpr auto GameLog = Paper::ConstLoggerContext("OneFifteen");
    /// Our own, for the player to send: ModData/com.beatgames.beatsaber/Mods/onefifteen/logs/log.txt.
    Core::LogFile& OwnLog();

    /// What is said goes into both.
    struct Both {
        static void Say(Core::LogFile::Level level, const std::string& s);
        template <class... A> void info(fmt::format_string<A...> f, A&&... a) const { Say(Core::LogFile::Info, fmt::format(f, std::forward<A>(a)...)); }
        template <class... A> void warn(fmt::format_string<A...> f, A&&... a) const { Say(Core::LogFile::Warn, fmt::format(f, std::forward<A>(a)...)); }
        template <class... A> void error(fmt::format_string<A...> f, A&&... a) const { Say(Core::LogFile::Error, fmt::format(f, std::forward<A>(a)...)); }
    };
    static constexpr Both Log;

    /// What the log begins with once the menu is there: only then is all of it known.
    void TellMachine();
    /// Errors of the game and of other mods are written down from now on: each once.
    void HearErrors();
}
