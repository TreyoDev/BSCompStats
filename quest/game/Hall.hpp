#pragma once
#include <functional>
#include <memory>
#include <optional>

#include "../core/Beside.hpp"
#include "../core/HallNow.hpp"
#include "../core/Timeline.hpp"
#include "../look/Look.hpp"
#include "UnityEngine/Color.hpp"

namespace OneFifteen {
    /// The players in the map itself, full size and side by side, drawn with the game's own blocks, sabers, trails and sparks. Those are only looked up:
    /// nothing of the game's is made or changed. Nothing in here can be cut, counts, or is known to anybody else. The same as pc/Game/Hall.cs.
    class Hall {
    public:
        using Line = std::function<void(const Text& player, const std::function<void(const Core::Timeline&)>&)>;

        /// Where the lanes are when the player is in the map themselves, and which of them is their own: the game draws that one, only the sign is over
        /// it. The signs are far away then, over what comes at them.
        struct Around { std::vector<float> places; int own; /* only the signs: closer together, in the middle, no lanes and nobody in them */ bool bare; };

        /// `colors`: the map's own, left and right. `by`: what the map is decided on. The map's walls are in nobody's lane: a wide one would stand in the next. Throws when the game has not what it takes. `around`: for a song of the player's
        /// own. Then nothing is made any more once each thing has been drawn, and it is drawn with Fresh, Lane and Drawn, in as few pieces as possible.
        Hall(const std::vector<Core::RunPlayer>& players, const Sides* sides, const Core::Deciding& by, const UnityEngine::Color (&colors)[2], float speed, float distance, const Around* around = nullptr);
        /// All of it, now.
        ~Hall();
        Hall(const Hall&) = delete;

        int Count() const;
        /// One alone, or everybody (-1).
        int only = -1;
        /// Whose head is not drawn, as the viewer stands in it. -1: nobody's.
        int inside = -1;

        /// How one stands. `rank` 0: not known.
        void Say(int i, int rank, const Core::WatchPlayer& p);
        /// By how much the first team is ahead, as Standing::Lead has it. None: not known.
        void Lead(std::optional<int> by);
        /// The names look to the viewer, who only ever turns around upright.
        void Face(float turn);
        /// Every frame. `now`: the song's time; none when there is nothing to show yet. Each stands still where their own play ends.
        void Draw(const std::optional<double>& now, const Line& line);

        // ---- in a song of the player's own
        /// All of it drawn, but so small and far away that nobody sees it.
        void Small(bool on);
        void Fresh();
        void Lane(int i, const Core::Timeline* line, double t);
        /// Again when there was nothing new since the last time.
        void Drawn();
        /// Nothing is drawn from now on. It is taken down with the rest, later.
        void Hide();

    private:
        struct Things;
        std::unique_ptr<Things> it;
    };
}
