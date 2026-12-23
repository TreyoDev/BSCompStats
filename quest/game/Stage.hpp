#pragma once
#include <functional>
#include <memory>

#include "../core/Watch.hpp"
#include "../look/Look.hpp"

namespace OneFifteen {
    class StageFrame;

    /// The players that are watched, small and side by side, as in pc/Game/Stage.cs. No object for each block: every frame one list for each shape
    /// and colour is filled and drawn in one go. The sums are the core's (Lane) and StageShapes.hpp's. It is there only while something is watched.
    class Stage : public std::enable_shared_from_this<Stage> {
    public:
        /// `frame` is asked once each frame, after the game has moved everything: what to show, in the order of the players of Cast. Null: nothing.
        /// It may end the stage. `gone`: the game took it away, as it makes its menu anew after some settings change.
        static std::shared_ptr<Stage> Make(std::function<const std::vector<Core::Shown>*()> frame, std::function<void()> gone);
        /// All of it, now.
        void End();
        /// While the viewer is in the map itself there is nobody to look at it, and it asks for nothing.
        void On(bool on);
        /// Who is on it. Costs nothing when that is as it was. `sides`: the teams with their colours, empty when nobody knows them.
        void Cast(const Core::WatchNow& now, const Sides& sides);

        Stage();
        ~Stage();

        // ---- for its frames
        bool Is(StageFrame* f) const;
        void Frame();
        void Gone();

    private:
        struct Inside;
        std::unique_ptr<Inside> in;
    };
}
