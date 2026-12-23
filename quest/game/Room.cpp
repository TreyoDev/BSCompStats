#include "Room.hpp"

#include "Game.hpp"
#include "../look/Screens.hpp"
#include "GlobalNamespace/MainFlowCoordinator.hpp"
#include "HMUI/FlowCoordinator.hpp"
#include "HMUI/ImageView.hpp"
#include "HMUI/ScreenSystem.hpp"
#include "HMUI/TitleViewController.hpp"
#include "HMUI/ViewController.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/Transform.hpp"
#include "UnityEngine/UI/Button.hpp"
#include "bsml/shared/BSML.hpp"
#include "bsml/shared/Helpers/creation.hpp"
#include "bsml/shared/Helpers/getters.hpp"

/// One screen of the game's, filled the first time it is seen.
DECLARE_CLASS_CODEGEN(OneFifteen, Sheet, HMUI::ViewController) {
    DECLARE_OVERRIDE_METHOD_MATCH(void, DidActivate, &HMUI::ViewController::DidActivate, bool first, bool added, bool enabling);
    DECLARE_DEFAULT_CTOR();

public:
    enum { Centre, Left, Right } which = Centre;
};

DECLARE_CLASS_CODEGEN(OneFifteen, RoomFlow, HMUI::FlowCoordinator) {
    DECLARE_OVERRIDE_METHOD_MATCH(void, DidActivate, &HMUI::FlowCoordinator::DidActivate, bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling);
    DECLARE_OVERRIDE_METHOD_MATCH(void, DidDeactivate, &HMUI::FlowCoordinator::DidDeactivate, bool removedFromHierarchy, bool screenSystemDisabling);
    DECLARE_OVERRIDE_METHOD_MATCH(void, BackButtonWasPressed, &HMUI::FlowCoordinator::BackButtonWasPressed, HMUI::ViewController* top);
};

DEFINE_TYPE(OneFifteen, Sheet);
DEFINE_TYPE(OneFifteen, RoomFlow);

namespace OneFifteen {
    using Direction = HMUI::ViewController::AnimationDirection;

    std::string Unmarked(std::string s) {
        for (size_t i = 0; (i = s.find('<', i)) != std::string::npos;) s.insert(++i, " ");
        return s;
    }

    /// Everything of the room outside the game's own objects. The game throws its menu away when settings are applied, and its objects go with it.
    struct Room {
        template <class T> struct On {
            Group g;
            T screen;
            template <class... A> On(void* sheet, float x, float y, float scale, A... a) : g(sheet, x, y, scale), screen(g, std::move(a)...) {}
        };
        std::unique_ptr<On<CentreScreen>> centre;
        std::unique_ptr<On<LeftScreen>> left;
        std::unique_ptr<On<RightScreen>> right;
        SafePtrUnity<RoomFlow> flow;
        SafePtrUnity<HMUI::ImageView> bar;
        SafePtr<BSML::MenuButton> button;
        UnityEngine::UI::Button* marked = nullptr;
        bool open = false;
        News news;
        Core::MaybeText latest;
        double forget = 0;
        std::optional<View> shown;
    };
    // never taken apart: the game may be gone before us when it closes
    static Room& room = *new Room();

    // The side screens are 120 units wide, but the outer half of that is out of sight for someone who looks ahead.
    static constexpr float SideScale = 0.75f, SideGap = 2.5f;

    void Sheet::DidActivate(bool first, bool, bool) {
        if (!first) return;
        Safely("Making a screen", [&] {
            auto on = get_transform().unsafePtr();
            auto& s = Game::Instance->session;
            constexpr float wide = 78 * SideScale, down = (80 - 80 * SideScale) / 2;
            if (which == Centre) room.centre = std::make_unique<Room::On<CentreScreen>>(on, 0, 0, 1, [&s] { s.StepIn(); }, [&s] { s.Take(); }, [] { if (room.flow) room.flow->BackButtonWasPressed(nullptr); });
            else if (which == Left) room.left = std::make_unique<Room::On<LeftScreen>>(on, 120 - SideGap - wide, down, SideScale, [&s] { s.Unlink(); });
            else room.right = std::make_unique<Room::On<RightScreen>>(on, SideGap, down, SideScale);
            if (which == Centre && room.flow) {
                // the game looks at showBackButton only before it makes the screens, so its arrow is there by now and has to be taken away
                room.flow->set_showBackButton(false);
                if (auto screens = room.flow->_screenSystem.unsafePtr()) screens->SetBackButton(false, false);
            }
        });
        ShowRoom(true);
    }

    /// The blue bar behind the title, which we have none of.
    static void Bar(bool on) {
        Safely("The title's bar", [&] {
            if (!room.bar)
                for (auto t : UnityEngine::Resources::FindObjectsOfTypeAll<HMUI::TitleViewController*>())
                    if (auto bg = t->get_transform()->Find("BG")) if (auto image = bg->GetComponent<HMUI::ImageView*>()) { room.bar = image; break; }
            if (room.bar) room.bar->set_enabled(on);
        });
    }

    void RoomFlow::DidActivate(bool firstActivation, bool addedToHierarchy, bool) {
        Safely("Opening the room", [&] {
            if (firstActivation) {
                // The game's back button hangs far above the room. It is there only until ours is, so there always is a way out.
                // It hangs on the title: with no title at all the game takes both away.
                SetTitle(" ", HMUI::ViewController::AnimationType::In);
                set_showBackButton(true);
                auto sheet = [](auto which) {
                    auto s = BSML::Helpers::CreateViewController<Sheet*>();
                    s->which = which;
                    return s;
                };
                ProvideInitialViewControllers(sheet(Sheet::Centre), sheet(Sheet::Left), sheet(Sheet::Right), nullptr, nullptr);
            }
            if (!addedToHierarchy) return;
            room.open = true;
            Bar(false);
        });
        ShowRoom(true);
    }

    void RoomFlow::DidDeactivate(bool removedFromHierarchy, bool) {
        if (!removedFromHierarchy) return;
        room.open = false;
        Safely("Closing the room", [] { if (room.left) room.left->screen.Ask(false); });
        Bar(true);
    }
    void RoomFlow::BackButtonWasPressed(HMUI::ViewController*) { BSML::Helpers::GetMainFlowCoordinator()->DismissFlowCoordinator(this, Direction::Horizontal, nullptr, false); }

    void ShowRoom(bool again) {
        auto& s = Game::Instance->session;
        if (!room.open || s.InSong()) return;
        if (!room.flow) {
            room.open = false;
            return;
        }
        // whatever is wrong with the picture, the match goes on
        Safely("Showing the room", [&] {
            if (auto id = room.news.Hear(s.State())) {
                room.latest = id;
                room.forget = Core::Clock::Local() + 20000;
            }
            View v{.linked = s.Linked(), .connected = s.Connected(), .steppedOut = s.SteppedOut(), .tooOld = s.TooOld(), .askedBy = s.AskedBy(), .news = room.latest, .state = s.State()};
            if (!s.Code().empty()) v.code = s.Code();
            if (!again && room.shown == v) return;
            room.shown = v;
            // all of them now, so that they are there when their map's turn comes
            if (v.Match()) for (auto& m : v.Match()->maps) Game::Instance->maps.Cover(m.hash);
            if (room.centre) room.centre->screen.Show(v, static_cast<int64_t>(time(nullptr)) * 1000);
            if (room.left) room.left->screen.Show(v);
            if (room.right) room.right->screen.Show(v);
        });
    }

    void RoomFrame() {
        if (room.latest && Core::Clock::Local() > room.forget) {
            room.latest.reset();
            ShowRoom();
        }
        // BSML makes the buttons anew each time one is added: the logo goes on again after it
        if (!room.button) return;
        auto b = room.button->menuButton;
        if (b == room.marked) return;
        room.marked = b;
        if (UnityW<UnityEngine::UI::Button>(b)) Safely("The logo on the button", [&] { PutLogo(b->get_transform()); });
    }

    static void Open() {
        if (!Game::Instance) return;
        if (!room.flow) {
            room.open = false;
            room.centre.reset();
            room.left.reset();
            room.right.reset();
            room.flow = BSML::Helpers::CreateFlowCoordinator<RoomFlow*>();
        }
        BSML::Helpers::GetMainFlowCoordinator()->PresentFlowCoordinator(room.flow.ptr(), nullptr, Direction::Horizontal, false, false);
    }

    void AddRoomButton() { room.button = BSML::Register::RegisterMenuButton("One Fifteen", "", [] { Safely("Opening the room", Open); }); }
}
