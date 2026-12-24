#include "Room.hpp"

#include "../core/Beside.hpp"
#include "Game.hpp"
#include "../look/Screens.hpp"
#include "GlobalNamespace/GameplaySetupViewController.hpp"
#include "GlobalNamespace/MainFlowCoordinator.hpp"
#include "GlobalNamespace/PlayerSettingsPanelController.hpp"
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
            On(void* sheet, float x, float y, float scale, IRoom& buttons) : g(sheet, x, y, scale), screen(g, buttons) {}
        };
        std::unique_ptr<On<CentreScreen>> centre;
        std::unique_ptr<On<LeftScreen>> left;
        std::unique_ptr<On<RightScreen>> right;
        SafePtrUnity<RoomFlow> flow;
        SafePtrUnity<Sheet> leftSheet;
        /// The game's own player options are there in its place.
        bool setup = false;
        SafePtrUnity<HMUI::ImageView> bar;
        SafePtr<BSML::MenuButton> button;
        UnityEngine::UI::Button* marked = nullptr;
        bool open = false;
        /// Something has been shown since it was opened: for the log.
        bool drawn = false;
        News news;
        Core::MaybeText latest;
        double forget = 0;
        std::optional<View> shown;
        /// The page whose pictures there are. None: the player's own match.
        std::optional<Core::At> lookedAt;
    };
    // never taken apart: the game may be gone before us when it closes
    static Room& room = *new Room();

    // The side screens are 120 units wide, but the outer half of that is out of sight for someone who looks ahead.
    static constexpr float SideScale = 0.75f, SideGap = 2.5f;

    /// The game's own panel as in solo, with the tabs other mods have there, in place of our left screen. It keeps what is changed by itself, and
    /// a song of ours begins with what is kept. Without modifiers: a match has none.
    static void Options(bool on) {
        if (room.setup == on || !room.flow || !room.leftSheet) return;
        Safely("The game's settings", [&] {
            if (on) {
                using namespace GlobalNamespace;
                auto panel = Need<GameplaySetupViewController*>(BSML::Helpers::GetDiContainer());
                panel->Setup(false, true, true, false, PlayerSettingsPanelController_PlayerSettingsPanelLayout::Singleplayer);
                room.flow->SetLeftScreenViewController(panel, HMUI::ViewController::AnimationType::In);
            } else room.flow->SetLeftScreenViewController(room.leftSheet.ptr(), HMUI::ViewController::AnimationType::Out);
            room.setup = on;
            Log.info("{}", on ? "The game's settings are open" : "The game's settings are closed");
        });
    }

    /// What the buttons do.
    struct Buttons : IRoom {
        static Core::Session& S() { return Game::Instance->Session(); }
        static Core::Around& A() { return Game::Instance->around; }
        void Back() override { if (!A().Back() && room.flow) BSML::Helpers::GetMainFlowCoordinator()->DismissFlowCoordinator(room.flow.ptr(), Direction::Horizontal, nullptr, false); }
        void GoIn() override { S().StepIn(); }
        void Take() override { S().Take(); }
        void Unlink() override { S().Unlink(); }
        void ReadyUp(bool on) override { S().ReadyUp(on); }
        void Setup() override {
            if (room.setup || (room.shown && room.shown->CanSetup())) Options(!room.setup);
            ShowRoom();
        }
        void Home() override { A().Home(); }
        void Tournament(Text id) override { A().Tournament(id); }
        void Match(Text id) override { A().Match(id); }
        void Scroll(int first) override { A().Scroll(first); }
        void Watch() override {
            auto past = A().CanWatch() || !room.shown ? nullptr : room.shown->Play();
            A().Watch(past ? Core::MaybeText(past->id) : Core::MaybeText());
        }
        void Inside() override { Game::Instance->watcher.Inside(); }
        void Sound() override {
            auto& w = Game::Instance->watcher;
            w.Sound(!w.Sound());
            ShowRoom();
        }
        void Choose(Text map) override { A().Choose(map); }
        void Press(Core::Can what) override { A().Press(what); }
        void Yes() override { A().Yes(); }
        void No() override { A().No(); }
        void ShowSites(bool on) override { A().ShowSites(on); }
        void ScrollSites(int first) override { A().ScrollSites(first); }
        void Use(Text host) override { A().Use(host); }
        void AskRemove(Text host) override { A().AskRemove(host); }
        void Remove() override { A().Remove(); }
        void StartTyping() override { A().StartTyping(); }
        void Type(Text what) override { A().Type(what); }
        void Erase() override { A().Erase(); }
        void Typed() override { A().Typed(); }
        void Trust() override { A().Trust(); }
        void AskLogs() override { A().AskLogs(); }
        void Logs(bool on) override { A().Logs(on); }
        void AskUpdates() override { A().AskUpdates(); }
        void Updates(bool on) override { A().Update(on); }
        void UpdateNow() override { A().UpdateNow(); }
        void Beside() override {
            auto& b = Game::Instance->beside;
            b.Set(Core::Beside::Word(Core::Beside::Next(Core::Beside::Of(b.Word()))));
            Log.info("The others beside this player: {}", b.Word());
            ShowRoom();
        }
    };
    static Buttons buttons;

    static const Core::Match* Own() {
        auto& s = Game::Instance->Session().State();
        return s && s->match ? &*s->match : nullptr;
    }

    void Sheet::DidActivate(bool first, bool, bool) {
        if (!first) return;
        Safely("Making a screen", [&] {
            auto on = get_transform().unsafePtr();
            constexpr float wide = 78 * SideScale, down = (80 - 80 * SideScale) / 2;
            if (which == Centre) room.centre = std::make_unique<Room::On<CentreScreen>>(on, 0, 0, 1, buttons);
            else if (which == Left) room.left = std::make_unique<Room::On<LeftScreen>>(on, 120 - SideGap - wide, down, SideScale, buttons);
            else room.right = std::make_unique<Room::On<RightScreen>>(on, SideGap, down, SideScale, buttons);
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
                auto left = sheet(Sheet::Left);
                room.leftSheet = left;
                ProvideInitialViewControllers(sheet(Sheet::Centre), left, sheet(Sheet::Right), nullptr, nullptr);
            }
            if (!addedToHierarchy) return;
            room.open = true;
            room.drawn = false;
            OneFifteen::Log.info("The room is open");
            Bar(false);
            Game::Instance->updates.Peek();
        });
        ShowRoom(true);
    }

    /// Whatever else was open does not outlive the room.
    static void Shut() {
        if (room.open) Log.info("The room is closed");
        room.open = false;
        // the game takes its own panel away with the rest, and gives us our left screen the next time
        room.setup = false;
        Safely("Leaving the pages", [] {
            Game::Instance->around.Close();
            Game::Instance->maps.Keep({Own()});
            room.lookedAt.reset();
        });
    }

    void RoomFlow::DidDeactivate(bool removedFromHierarchy, bool) {
        if (!removedFromHierarchy) return;
        Shut();
        Safely("Closing the room", [] { if (room.left) room.left->screen.Ask(false); });
        Bar(true);
    }
    void RoomFlow::BackButtonWasPressed(HMUI::ViewController*) { Safely("Going back", [] { buttons.Back(); }); }

    void ShowRoom(bool again) {
        auto& s = Game::Instance->Session();
        if (!room.open || s.InSong()) return;
        if (!room.flow) return Shut();
        // whatever is wrong with the picture, the match goes on
        Safely("Showing the room", [&] {
            Game::Instance->around.Tidy();
            if (auto id = room.news.Hear(s.State())) {
                room.latest = id;
                room.forget = Core::Clock::Local() + 20000;
            }
            View v{.linked = s.Linked(), .connected = s.Connected(), .steppedOut = s.SteppedOut(), .tooOld = s.TooOld(), .askedBy = s.AskedBy(), .news = room.latest, .state = s.State()};
            if (!s.Code().empty()) v.code = s.Code();
            auto& g = *Game::Instance;
            v.site = s.Site(); v.host = g.sites.Host(); v.sites = g.sites.All(); v.removing = g.sites.Removing();
            v.busy = s.Busy(); v.open = g.around.Now(); v.page = s.Page(); v.acting = s.Acting(); v.actError = s.ActError(); v.logs = s.Logs();
            if (s.Can("beside")) v.beside = Core::Beside::Word(Core::Beside::Of(g.beside.Word()));
            auto& u = g.updates;
            if (u.Can()) v.updates = u.Choice().value_or("ask");
            v.version = u.Version(); v.newest = u.Newest(); v.ready = u.Ready(); v.updating = u.Doing();
            v.watch = v.open.watching ? g.watcher.Now() : nullptr; v.sound = g.watcher.Sound();
            v.setup = room.setup;
            if (room.setup && !v.CanSetup()) {
                Options(false);
                v.setup = false;
            }
            if (!again && room.shown && v.Same(*room.shown)) return;
            room.shown = v;
            // what was on another page is let go of when it is left
            if (auto at = v.open.Last() ? std::optional(v.open.Last()->at) : std::nullopt; at != room.lookedAt) {
                room.lookedAt = at;
                g.maps.Keep({Own(), v.Match()});
            }
            // all of them now, so that they are there when their map's turn comes
            if (v.Match()) for (auto& m : v.Match()->maps) g.maps.Cover(m.hash);
            if (room.centre) room.centre->screen.Show(v, static_cast<int64_t>(time(nullptr)) * 1000);
            if (room.left) room.left->screen.Show(v);
            if (room.right) room.right->screen.Show(v);
            if (!room.drawn && room.centre && room.left && room.right) {
                room.drawn = true;
                Log.info("The room's screens are drawn");
            }
        });
    }

    void RoomMoved() {
        room.latest.reset();
        ShowRoom(true);
    }

    void RoomFrame() {
        if (room.open && !room.flow) Shut();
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
        Log.info("Pressed: One Fifteen, in the menu");
        if (!Game::Instance) return Log.warn("Not ready yet");
        if (!room.flow) {
            room.open = room.setup = false;
            room.centre.reset();
            room.left.reset();
            room.right.reset();
            room.flow = BSML::Helpers::CreateFlowCoordinator<RoomFlow*>();
        }
        BSML::Helpers::GetMainFlowCoordinator()->PresentFlowCoordinator(room.flow.ptr(), nullptr, Direction::Horizontal, false, false);
    }

    void AddRoomButton() { room.button = BSML::Register::RegisterMenuButton("One Fifteen", "", [] { Safely("Opening the room", Open); }); }
}
