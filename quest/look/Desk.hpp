#pragma once
#include "../core/HallNow.hpp"
#include "Parts.hpp"

namespace OneFifteen {
    /// What the viewer in a map has in front of them: who is who, from where to look, and for a play that is over, its time. 160 by 48. The same as
    /// pc/Game/Desk.cs.
    class Desk {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        Desk(Group& on, Core::IDesk& to);
        ~Desk();
        /// `sides`: null when there are not two teams.
        void Show(const Core::HallNow& now, const Sides* sides);
        /// "95.1%   2 misses", also under the name in the map.
        static Text Numbers(const Core::WatchPlayer& p);
    };
}
