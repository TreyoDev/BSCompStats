#pragma once
#include "Watch.hpp"

namespace OneFifteen::Core {
    /// From where the players in a map are seen: all of them from behind, or one from behind, from the side, from where they stand, or through their eyes.
    enum class Seen { All, Behind, Shoulder, Side, Place, Eyes };

    /// What the desk in front of the viewer shows while they are in the map.
    struct HallNow {
        static constexpr int Most = 4;
        /// In the order they stand, from the left.
        std::vector<WatchPlayer> players;
        Text song;
        Core::Seen seen = Seen::All;
        int who = 0;
        /// Live: the time is not the viewer's to change.
        bool live = false, still = false;
        /// In seconds.
        double time = 0, length = 0;
        /// "Waiting", "Reconnecting", "Over", or nothing.
        Text status;
    };

    struct IDesk {
        virtual ~IDesk() = default;
        virtual void Look(Seen how) = 0;
        virtual void Look(int who) = 0;
        virtual void Hold() = 0;
        virtual void Wind(double by) = 0;
        virtual void Leave() = 0;
    };
}
