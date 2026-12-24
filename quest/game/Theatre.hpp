#pragma once
#include <functional>
#include <memory>
#include <optional>

#include "../core/Beside.hpp"
#include "../core/HallNow.hpp"
#include "../look/Look.hpp"

namespace OneFifteen {
    struct LoadedMap;

    /// Watching in the map itself: the game loads it with its lights and its sound as for a campaign level, which no leaderboard listens to, but no block
    /// of its own ever comes and the viewer holds no sabers. The players stand in it side by side. The viewer is moved, never the players. The same as
    /// pc/Game/Theatre.cs.
    class Theatre : public Core::IDesk, public std::enable_shared_from_this<Theatre> {
    public:
        /// Where a live picture is, how fast it runs, and what is to be said of it. None: nothing to show yet.
        struct Moment {
            std::optional<double> time;
            double rate = 0;
            Text status;
        };
        /// Calls what it is given with what is here of a player.
        using Line = std::function<void(const Text& player, const std::function<void(const Core::Timeline&)>&)>;

        static bool On();
        static Theatre* Now();
        /// `clock`: the live picture's time, which the song goes with. Null: a play that is over, which goes with the song and can be stopped and wound.
        /// `gone`: the menu comes back. Throws when it is not possible.
        static std::shared_ptr<Theatre> Enter(const LoadedMap& map, std::vector<Core::RunPlayer> players, std::optional<Sides> sides, const Core::Deciding& by, std::function<Moment()> clock, Line line, std::function<void(const Theatre*)> gone);

        Theatre();
        ~Theatre() override;
        /// Back to the menu, whenever: also while it is still being loaded.
        void Leave() override;
        /// The menu button: the desk goes, and comes again.
        void Button();

        void Look(Core::Seen how) override;
        void Look(int who) override;
        void Hold() override;
        void Wind(double by) override;

        /// Every frame, after the game has moved everything.
        void Frame();

    private:
        struct Things;
        std::unique_ptr<Things> it;
    };
}
