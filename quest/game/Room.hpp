#pragma once
#include "HMUI/FlowCoordinator.hpp"
#include "HMUI/ViewController.hpp"
#include "custom-types/shared/macros.hpp"

/// The screen behind the menu button.
DECLARE_CLASS_CODEGEN(OneFifteen, RoomFlow, HMUI::FlowCoordinator) {
    DECLARE_INSTANCE_FIELD(UnityW<HMUI::ViewController>, match);

    DECLARE_OVERRIDE_METHOD_MATCH(void, DidActivate, &HMUI::FlowCoordinator::DidActivate, bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling);
    DECLARE_OVERRIDE_METHOD_MATCH(void, BackButtonWasPressed, &HMUI::FlowCoordinator::BackButtonWasPressed, HMUI::ViewController* top);
};

namespace OneFifteen {
    void AddRoomButton();
}
