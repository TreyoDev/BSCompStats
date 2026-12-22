#include "Room.hpp"

#include <algorithm>
#include <cstdio>

#include "Game.hpp"
#include "GlobalNamespace/MainFlowCoordinator.hpp"
#include "HMUI/FlowCoordinator.hpp"
#include "HMUI/TableView.hpp"
#include "HMUI/ViewController.hpp"
#include "TMPro/TextMeshProUGUI.hpp"
#include "UnityEngine/GameObject.hpp"
#include "bsml/shared/BSML.hpp"
#include "bsml/shared/BSML/Components/CustomListTableData.hpp"
#include "bsml/shared/BSML/Components/ModalView.hpp"
#include "bsml/shared/Helpers/creation.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "bsml/shared/Helpers/utilities.hpp"

// The names of the fields and methods are the ids and actions of the two layouts below.
DECLARE_CLASS_CODEGEN(OneFifteen, MatchView, HMUI::ViewController) {
    DECLARE_INSTANCE_FIELD(TMPro::TextMeshProUGUI*, heading);
    DECLARE_INSTANCE_FIELD(TMPro::TextMeshProUGUI*, status);
    DECLARE_INSTANCE_FIELD(TMPro::TextMeshProUGUI*, code);
    DECLARE_INSTANCE_FIELD(TMPro::TextMeshProUGUI*, explain);
    DECLARE_INSTANCE_FIELD(BSML::CustomListTableData*, list);
    DECLARE_INSTANCE_FIELD(UnityEngine::GameObject*, linking);
    DECLARE_INSTANCE_FIELD(UnityEngine::GameObject*, room);
    DECLARE_INSTANCE_METHOD(void, picked, HMUI::TableView* table, int row);
    DECLARE_OVERRIDE_METHOD_MATCH(void, DidActivate, &HMUI::ViewController::DidActivate, bool first, bool added, bool enabling);

public:
    std::string shown = "-";
    void Show();
    void Fill(const std::vector<BSML::CustomCellInfo*>& cells, const std::string& key);
    DECLARE_DEFAULT_CTOR();
};

DECLARE_CLASS_CODEGEN(OneFifteen, PeopleView, HMUI::ViewController) {
    DECLARE_INSTANCE_FIELD(TMPro::TextMeshProUGUI*, you);
    DECLARE_INSTANCE_FIELD(TMPro::TextMeshProUGUI*, players);
    DECLARE_INSTANCE_FIELD(UnityEngine::GameObject*, notYou);
    DECLARE_INSTANCE_FIELD(UnityEngine::GameObject*, useThis);
    DECLARE_INSTANCE_FIELD(UnityEngine::GameObject*, goIn);
    DECLARE_INSTANCE_FIELD(BSML::ModalView*, sure);
    DECLARE_INSTANCE_METHOD(void, take);
    DECLARE_INSTANCE_METHOD(void, in);
    DECLARE_INSTANCE_METHOD(void, ask);
    DECLARE_INSTANCE_METHOD(void, no);
    DECLARE_INSTANCE_METHOD(void, yes);
    DECLARE_OVERRIDE_METHOD_MATCH(void, DidActivate, &HMUI::ViewController::DidActivate, bool first, bool added, bool enabling);

public:
    void Show();
};

DECLARE_CLASS_CODEGEN(OneFifteen, RoomFlow, HMUI::FlowCoordinator) {
    DECLARE_INSTANCE_FIELD(UnityW<OneFifteen::MatchView>, match);
    DECLARE_INSTANCE_FIELD(UnityW<OneFifteen::PeopleView>, people);
    DECLARE_OVERRIDE_METHOD_MATCH(void, DidActivate, &HMUI::FlowCoordinator::DidActivate, bool firstActivation, bool addedToHierarchy, bool screenSystemEnabling);
    DECLARE_OVERRIDE_METHOD_MATCH(void, DidDeactivate, &HMUI::FlowCoordinator::DidDeactivate, bool removedFromHierarchy, bool screenSystemDisabling);
    DECLARE_OVERRIDE_METHOD_MATCH(void, BackButtonWasPressed, &HMUI::FlowCoordinator::BackButtonWasPressed, HMUI::ViewController* top);
};

DEFINE_TYPE(OneFifteen, MatchView);
DEFINE_TYPE(OneFifteen, PeopleView);
DEFINE_TYPE(OneFifteen, RoomFlow);

namespace OneFifteen {
    using Direction = HMUI::ViewController::AnimationDirection;
    using std::string;

    static constexpr std::string_view MatchLayout = R"(<bg>
  <vertical id='linking' child-control-height='true' child-expand-height='false' child-align='MiddleCenter' spacing='4' pref-width='110'>
    <text text='Who is playing?' font-size='6' align='Center'/>
    <text id='code' text='' font-size='16' align='Center'/>
    <text id='explain' text='' font-size='4' align='Center' word-wrapping='true'/>
  </vertical>
  <vertical id='room' spacing='1' pad-top='1' child-control-height='true' child-expand-height='false' child-align='UpperCenter'>
    <text id='heading' text='' font-size='6' align='Center' word-wrapping='false' overflow-mode='Ellipsis'/>
    <text id='status' text='' font-size='4' align='Center' word-wrapping='false' overflow-mode='Ellipsis'/>
    <list id='list' visible-cells='7' cell-size='8.5' expand-cell='true' list-width='110' show-scrollbar='true' select-cell='picked'/>
  </vertical>
</bg>)";

    static constexpr std::string_view PeopleLayout = R"(<bg>
  <vertical spacing='2' pad='3' child-control-height='true' child-expand-height='false' child-align='UpperCenter'>
    <text id='you' text='' font-size='5' align='Center'/>
    <button id='useThis' text='Use this game' on-click='take' pref-width='36'/>
    <button id='goIn' text='Go back in' on-click='in' pref-width='36'/>
    <text id='players' text='' font-size='4' align='Left' word-wrapping='false' overflow-mode='Ellipsis'/>
    <button id='notYou' text='Not you?' on-click='ask' pref-width='28'/>
  </vertical>
  <modal id='sure' size-delta-x='76' size-delta-y='34' move-to-center='true' click-off-closes='true'>
    <vertical pad='4' spacing='3' child-align='MiddleCenter'>
      <text text='Unlink this game?' font-size='5' align='Center'/>
      <text text='It gets a new code, and needs an organiser or the site again.' font-size='3.4' align='Center' word-wrapping='true'/>
      <horizontal spacing='4'>
        <button text='Keep' on-click='no' pref-width='28'/>
        <button text='Unlink' on-click='yes' pref-width='28'/>
      </horizontal>
    </vertical>
  </modal>
</bg>)";

    // ------------------------------------------------------------ words

    string Safe(std::string_view s) {
        string out = "<noparse>";
        for (auto c : s) {
            out += c;
            if (c == '<') out += "\u200B";
        }
        return out + "</noparse>";
    }
    static string Maybe(const Core::MaybeText& s) { return s ? Safe(*s) : ""; }

    /// A team's colour, light enough to be read on black.
    static string Light(const string& hex) {
        int c[3];
        if (hex.size() != 7 || std::sscanf(hex.c_str(), "#%2x%2x%2x", reinterpret_cast<unsigned*>(c), reinterpret_cast<unsigned*>(c + 1), reinterpret_cast<unsigned*>(c + 2)) != 3) return "#ffffff";
        float most = std::max({c[0], c[1], c[2]}), least = std::min({c[0], c[1], c[2]});
        auto v = std::max(most / 255, 0.85f), s = most > 0 ? std::min((most - least) / most, 0.65f) : 0;
        for (auto& x : c) x = static_cast<int>(255 * v * (1 - (most > least ? s * (most - x) / (most - least) : 0)) + 0.5f);
        char out[8];
        std::snprintf(out, sizeof out, "#%02x%02x%02x", c[0], c[1], c[2]);
        return out;
    }
    static string In(const string& color, std::string_view s) { return "<color=" + Light(color) + ">" + Safe(s) + "</color>"; }

    static string Length(double seconds) {
        char s[16];
        std::snprintf(s, sizeof s, "%d:%02d", static_cast<int>(seconds) / 60, static_cast<int>(seconds) % 60);
        return s;
    }

    static string Status(const Core::Session& s, const Core::State& state, const Core::Match& m) {
        if (!s.Connected()) return "<color=#ff8a8a>Connection lost.</color> Reconnecting…";
        if (!state.active) return "Another of your games is in use.";
        if (s.SteppedOut()) return "You left the map before it began. <b>Go back in</b> when you are ready";
        if (state.run) return state.run->waitingFor ? Maybe(state.run->waitingFor) : "The map is being played";
        if (m.state == "COMPLETE") {
            auto w = m.TeamOf(m.winnerId);
            return w ? Safe(w->name) + " won the match" : "The match is over";
        }
        if (m.turn) {
            if (auto next = m.MapOf(m.turn->waitingForMapId)) return "Next: " + Safe(next->name);
            if (auto t = m.TeamOf(m.turn->teamId)) return In(t->color, t->name) + (m.turn->action == "PICK" ? " picks a map" : " bans a map") + ". An organiser enters it.";
        }
        return m.state == "SETUP" ? "The match has not started yet" : "All maps are picked";
    }

    static string Word(const Core::RunPlayer& p) {
        if (!p.online && p.state != "finished") return "not connected";
        if (p.state == "waiting" || p.state == "loading" || p.state == "ready" || p.state == "playing" || p.state == "finished") return p.state;
        if (p.state == "downloading") return "downloading" + (p.percent ? " " + std::to_string(*p.percent) + "%" : "");
        if (p.state == "loaded") return "has the map";
        if (p.state == "entering") return "going in";
        if (p.state == "failed") return "could not load the map";
        if (p.state == "left") return "left the song";
        return "lost";
    }

    // ------------------------------------------------------------ the match

    void MatchView::DidActivate(bool first, bool, bool) {
        if (first) Safely("The match screen", [&] { BSML::parse_and_construct(MatchLayout, get_transform(), this); });
        Safely("The match screen", [&] { Show(); });
    }
    void MatchView::picked(HMUI::TableView* table, int) { table->ClearSelection(); }

    void MatchView::Show() {
        if (!list || !room || !linking) return;
        auto& s = Game::Instance->session;
        auto linked = s.Linked() && !s.TooOld();
        linking->SetActive(!linked);
        room->SetActive(linked);
        if (!linked) {
            auto c = s.TooOld() ? "" : s.Code();
            code->set_text(c.size() > 3 ? c.substr(0, 3) + " " + c.substr(3) : c);
            explain->set_text(s.TooOld() ? Maybe(s.TooOld())
                : !s.Connected() ? "Connecting to bs.treyo.dev…"
                : s.AskedBy() ? Maybe(s.AskedBy()) + " asked to use this game. An organiser has to say which player that is."
                : "Give this code to an organiser, or type it in yourself at bs.treyo.dev.\nIt tells the site which player this game belongs to.");
            return;
        }
        auto state = s.State();
        if (!state || !state->match || state->match->teams.size() < 2) {
            heading->set_text(state && state->event ? Safe(state->event->name) : "One Fifteen");
            status->set_text(state ? "You have no match right now. It shows up here by itself." : s.Connected() ? "Loading…" : "Connecting to bs.treyo.dev…");
            return Fill({}, "");
        }
        auto& m = *state->match;
        auto &a = m.teams[0], &b = m.teams[1];
        heading->set_text(In(a.color, a.name) + "  " + std::to_string(a.wins) + " : " + std::to_string(b.wins) + "  " + In(b.color, b.name));
        status->set_text(Status(s, *state, m));

        std::vector<const Core::MatchMap*> maps;
        for (auto& map : m.maps) maps.push_back(&map);
        auto place = [](const Core::MatchMap* x) { return x->order.value_or(x->status == "open" ? 100 : x->status == "tiebreaker" ? 200 : 300); };
        std::stable_sort(maps.begin(), maps.end(), [&](auto x, auto y) { return place(x) < place(y); });
        string key;
        std::vector<BSML::CustomCellInfo*> cells;
        for (auto map : maps) {
            auto by = m.TeamOf(map->teamId), won = m.TeamOf(map->winnerId);
            auto team = by ? by->name : "";
            string say = won ? "Won by " + won->name
                : state->run && state->run->mapId == map->id ? (state->run->phase == "playing" ? "Playing now" : "Up now")
                : map->status == "banned" ? "Banned by " + team
                : map->status == "picked" ? "Picked by " + team
                : map->status == "tiebreaker" ? "Tiebreaker" : "Open";
            auto name = Safe(map->name);
            if (map->status == "banned") name = "<s><color=#888888>" + name + "</color></s>";
            if (map->order) name = std::to_string(*map->order) + ".  " + name;
            auto cover = Game::Instance->maps.Cover(map->hash);
            auto under = Safe(say) + "  ·  " + Safe(map->label) + (map->category ? "  ·  " + Maybe(map->category) : "") + "  ·  " + Length(map->duration);
            cells.push_back(BSML::CustomCellInfo::construct(name, under, cover ? cover : BSML::Utilities::ImageResources::GetBlankSprite()));
            key += name + under + (cover ? "+" : "-") + "\n";
        }
        Fill(cells, key);
    }

    void MatchView::Fill(const std::vector<BSML::CustomCellInfo*>& cells, const string& key) {
        // the list is only built again when something in it changed: it keeps its place
        if (shown == key) return;
        shown = key;
        list->data->Clear();
        for (auto c : cells) list->data->Add(c);
        list->tableView->ReloadDataKeepingPosition();
    }

    // ------------------------------------------------------------ the people

    void PeopleView::DidActivate(bool first, bool, bool) {
        if (first) Safely("The people screen", [&] { BSML::parse_and_construct(PeopleLayout, get_transform(), this); });
        Safely("The people screen", [&] { Show(); });
    }
    void PeopleView::take() { Game::Instance->session.Take(); }
    void PeopleView::in() { Safely("Going back in", [] { Game::Instance->session.StepIn(); }); }
    void PeopleView::ask() { sure->Show(); }
    void PeopleView::no() { sure->Hide(); }
    void PeopleView::yes() {
        sure->Hide();
        Game::Instance->session.Unlink();
    }

    void PeopleView::Show() {
        if (!you || !players || !notYou || !useThis || !goIn) return;
        auto& s = Game::Instance->session;
        auto state = s.State();
        auto who = s.Linked() && state;
        notYou->SetActive(who);
        useThis->SetActive(who && !state->active);
        goIn->SetActive(s.SteppedOut());
        you->set_text(!who ? "" : "You are <b>" + Safe(state->you.name) + "</b>" + (state->you.teamName ? "\n" + In(state->you.teamColor.value_or(""), *state->you.teamName) : ""));
        string t;
        if (who && state->run) {
            for (auto& p : state->run->players) {
                auto team = state->match ? state->match->TeamOf(p.teamId) : nullptr;
                t += In(team ? team->color : "", p.name) + "  <color=#aaaaaa>" + Word(p) + "</color>\n";
                if (p.error) t += "<size=80%><color=#ff8a8a>" + Maybe(p.error) + "</color></size>\n";
            }
        } else if (who && state->match) {
            for (auto& team : state->match->teams) {
                t += In(team.color, team.name) + "\n";
                for (auto& p : team.players) t += "  " + Safe(p.name) + "\n";
            }
        }
        players->set_text(t);
    }

    // ------------------------------------------------------------ the room

    // the game throws its menu away when settings are applied, and this goes with it
    static SafePtrUnity<RoomFlow> flow;
    static bool isOpen = false;

    void RoomFlow::DidActivate(bool firstActivation, bool addedToHierarchy, bool) {
        if (firstActivation) {
            SetTitle("One Fifteen", HMUI::ViewController::AnimationType::In);
            showBackButton = true;
            match = BSML::Helpers::CreateViewController<MatchView*>();
            people = BSML::Helpers::CreateViewController<PeopleView*>();
            ProvideInitialViewControllers(match, people, nullptr, nullptr, nullptr);
        }
        if (addedToHierarchy) isOpen = true;
        ShowRoom();
    }

    void RoomFlow::DidDeactivate(bool removedFromHierarchy, bool) { if (removedFromHierarchy) isOpen = false; }
    void RoomFlow::BackButtonWasPressed(HMUI::ViewController*) { BSML::Helpers::GetMainFlowCoordinator()->DismissFlowCoordinator(this, Direction::Horizontal, nullptr, false); }

    void ShowRoom() {
        if (!isOpen || !flow || Game::Instance->session.InSong()) return;
        Safely("Showing the room", [] {
            if (flow->match) flow->match->Show();
            if (flow->people) flow->people->Show();
        });
    }

    static void Open() {
        if (!Game::Instance) return;
        if (!flow) {
            isOpen = false;
            flow = BSML::Helpers::CreateFlowCoordinator<RoomFlow*>();
        }
        BSML::Helpers::GetMainFlowCoordinator()->PresentFlowCoordinator(flow.ptr(), nullptr, Direction::Horizontal, false, false);
    }

    void AddRoomButton() { BSML::Register::RegisterMenuButton("One Fifteen", "Your tournament match", [] { Safely("Opening the room", Open); }); }
}
