#pragma once
#include <functional>
#include <memory>
#include <optional>

#include "../core/Watch.hpp"

namespace OneFifteen {
    class Stage;

    /// Somebody else's match, live: the connection, the picture's clock, the stage and the sound. Nothing of it is there while nothing is
    /// watched. The same as pc/Game/Watcher.cs. For the game's thread.
    class Watcher {
    public:
        /// `server`: the address of the site in use, as the session has it (".../mod/ws"). `key`: this game's key there. Both are asked when
        /// watching begins. `match`: the match on the page that is open, for its maps and the teams' colours. May say null.
        Watcher(std::function<Core::Text()> server, std::function<Core::Text()> key, std::function<const Core::Match*()> match);
        ~Watcher();
        Watcher(const Watcher&) = delete;

        /// Ends what was there.
        void Begin(const Core::Text& matchId);
        /// At once, whenever and as often as anybody likes.
        void End();

        /// Off until it is asked for; kept from then on.
        bool Sound();
        void Sound(bool on);

        /// Null when nothing is watched. It goes on changing.
        const Core::WatchNow* Now() const { return watch ? &now : nullptr; }
        /// At most four times a second. It may end the watching.
        std::function<void()> Changed = [] {};

    private:
        class Tune;
        const std::vector<Core::Shown>* Frame();
        void Another();

        std::function<Core::Text()> server, key;
        std::function<const Core::Match*()> match;
        std::unique_ptr<Core::Watch> watch;
        std::shared_ptr<Stage> stage;
        std::unique_ptr<Tune> tune;
        Core::WatchNow now;
        /// The site this is from, with the key it had: neither can be another's later.
        Core::Text from, with;
        std::optional<bool> sound;
        Core::Text run;
        float speed = 0;
        double tellAt = 0;
    };
}
