#include "Room.hpp"

#include "GlobalNamespace/MainFlowCoordinator.hpp"
#include "Log.hpp"
#include "bsml/shared/BSML.hpp"
#include "bsml/shared/Helpers/creation.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "songcore/shared/SongCore.hpp"

DEFINE_TYPE(OneFifteen, RoomFlow);

namespace OneFifteen {
    using Direction = HMUI::ViewController::AnimationDirection;

    void RoomFlow::DidActivate(bool firstActivation, bool, bool) {
        if (!firstActivation) return;
        SetTitle("One Fifteen", HMUI::ViewController::AnimationType::In);
        showBackButton = true;
        match = BSML::Helpers::CreateViewController<HMUI::ViewController*>();
        ProvideInitialViewControllers(match, nullptr, nullptr, nullptr, nullptr);
    }

    void RoomFlow::BackButtonWasPressed(HMUI::ViewController*) {
        BSML::Helpers::GetMainFlowCoordinator()->DismissFlowCoordinator(this, Direction::Horizontal, nullptr, false);
    }

    static void Open() {
        // the game throws its menu away when settings are applied, and this goes with it
        static SafePtrUnity<RoomFlow> flow;
        if (!flow) flow = BSML::Helpers::CreateFlowCoordinator<RoomFlow*>();
        Log.info("Room opened, songs loaded: {}", SongCore::API::Loading::AreSongsLoaded());
        BSML::Helpers::GetMainFlowCoordinator()->PresentFlowCoordinator(flow.ptr(), nullptr, Direction::Horizontal, false, false);
    }

    void AddRoomButton() {
        BSML::Register::RegisterMenuButton("One Fifteen", "Your tournament match", Open);
    }
}
