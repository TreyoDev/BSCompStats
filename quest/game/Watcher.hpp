#pragma once
#include <functional>
#include <memory>
#include <optional>

#include "../core/HallNow.hpp"

namespace OneFifteen {
    class Stage;
    class Theatre;

    /// Somebody else's match, live: the connection, the picture's clock, the stage and the sound. Or a map of it that is over, which is watched in
    /// the map itself; the live one can be gone into too. Nothing of it is there while nothing is
    /// watched. The same as pc/Game/Watcher.cs. For the game's thread.
    class Watcher {
    public:
        /// `server`: the address of the site in use, as the session has it (".../mod/ws"). `key`: this game's key there. Both are asked when
        /// watching begins. `match`: the match on the page that is open, for its maps and the teams' colours. May say null.
        Watcher(std::function<Core::Text()> server, std::function<Core::Text()> key, std::function<const Core::Match*()> match);
        ~Watcher();
        Watcher(const Watcher&) = delete;

        /// Ends what was there. `past`: a map of it that is over. Null: live.
        void Begin(const Core::Text& matchId, const Core::MatchMap* past);
        /// From the live picture into its map.
        void Inside();
        /// At once, whenever and as often as anybody likes.
        void End();

        /// Off until it is asked for; kept from then on.
        bool Sound();
        void Sound(bool on);

        /// Null when nothing is watched. It goes on changing.
        const Core::WatchNow* Now() const { return watch || now.past ? &now : nullptr; }
        /// At most four times a second. It may end the watching.
        std::function<void()> Changed = [] {};
        /// A map that is over has been watched, or was left.
        std::function<void()> Finished = [] {};

    private:
        class Tune;
        const std::vector<Core::Shown>* Frame();
        void Another();
        void Going(Core::MaybeText how, bool trouble = false);
        void Stuck(const Core::Text& why);
        void Past(Core::MatchMap map);
        struct Fetching;
        void Enter(std::vector<Core::RunPlayer> people, bool live, std::function<void(const Core::Text&, const std::function<void(const Core::Timeline&)>&)> line);
        void Outside(const Theatre* t);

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
        /// The way into a map that is being prepared: what comes for another one is let go of.
        std::shared_ptr<int> way;
        std::shared_ptr<Theatre> inside;
    };
}
