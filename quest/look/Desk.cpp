#include "Desk.hpp"

#include "Small.hpp"

namespace OneFifteen {
    static const Side* SideOf(const Sides* sides, const Text& team) {
        if (sides) for (auto& s : *sides) if (s.team.id == team) return &s;
        return nullptr;
    }

    struct Chip {
        Group g;
        Box back{g}, line{g, Corners::AtLeft};
        Label name{g}, numbers{g, Align::Left, Look::Muted};
        Touch touch;
        Chip(Group& on, std::function<void()> pressed) : g(on), touch(g, 1.6f, std::move(pressed)) { back.Round(1.6f); line.Round(1.6f); }
        void Show(const WatchPlayer& p, const Side* side, bool chosen, float x, float y, float w, float h) {
            back.At(x, y, w, h); back.Color(chosen ? Look::Raised : Look::Card);
            line.At(x, y, 1.6f, h); line.Color(side ? side->line : Look::Muted);
            name.At(x + 4, y + 1.6f, w - 6, 5, 5, 3.6f); name.Text(p.name); name.Color(side ? side->name : Look::Ink);
            numbers.At(x + 4, y + 7.6f, w - 6, 3.6f, 3.8f, 3.6f); numbers.Text(Desk::Numbers(p));
            touch.At(x, y, w, h);
        }
    };

    Text Desk::Numbers(const WatchPlayer& p) {
        if (p.waiting) return "Waiting";
        if (p.score == 0 && p.misses == 0) return "";
        return Words::Percent(p.accuracy) + "   " + (p.failed ? "Failed" : p.misses == 0 ? "No misses" : p.misses == 1 ? "1 miss" : std::to_string(p.misses) + " misses");
    }

    static constexpr std::pair<Seen, const char*> Ways[] = {{Seen::All, "Everyone"}, {Seen::Behind, "Behind"}, {Seen::Side, "Side"}, {Seen::Place, "Their spot"}, {Seen::Eyes, "Their eyes"}};

    struct Desk::Things {
        Box panel;
        Label song;
        Row<Chip> chips;
        Row<Push> on, off;
        std::unique_ptr<Push> leave, hold, go;
        std::unique_ptr<Label> time;
        std::unique_ptr<Group> wound;
        Row<Push> winds;
        std::unique_ptr<Box> all, past;

        Things(Group& g, IDesk& to) : panel(g, 0, 0, 160, 48, Look::Panel, 4), song(g, {6, 3.4f, 84, 5, 5, 3.6f}) {
            for (auto i = 0; i < HallNow::Most; i++) chips.push_back(std::make_unique<Chip>(g, [&to, i] { to.Look(i); }));
            for (auto i = 0; i < 5; i++) {
                auto [how, words] = Ways[i];
                on.push_back(std::make_unique<Push>(g, words, 5 + i * 25.6f, 34, 24.4f, 10, true, [&to, how] { to.Look(how); }));
                off.push_back(std::make_unique<Push>(g, words, 5 + i * 25.6f, 34, 24.4f, 10, false, [&to, how] { to.Look(how); }));
            }
            leave = std::make_unique<Push>(g, "Leave", 137, 34, 18, 10, false, [&to] { to.Leave(); });
            time = std::make_unique<Label>(g, Label::Place{126, 3.4f, 29, 5, 4.4f, 3.4f}, Align::Right, Look::Muted);
            wound = std::make_unique<Group>(g);
            winds.push_back(std::make_unique<Push>(*wound, "-10", 66, 2.4f, 11, 7, false, [&to] { to.Wind(-10); }));
            hold = std::make_unique<Push>(*wound, "Stop", 78, 2.4f, 14, 7, false, [&to] { to.Hold(); });
            go = std::make_unique<Push>(*wound, "Play", 78, 2.4f, 14, 7, false, [&to] { to.Hold(); });
            winds.push_back(std::make_unique<Push>(*wound, "+10", 93, 2.4f, 11, 7, false, [&to] { to.Wind(10); }));
            all = std::make_unique<Box>(*wound, 106, 5.2f, 26, 1.4f, Look::Edge, 0.7f);
            past = std::make_unique<Box>(*wound, 106, 5.2f, 0, 1.4f, Look::Ink, 0.7f);
        }

        void Show(const HallNow& h, const Sides* sides) {
            song.At(6, 3.4f, h.live ? 110 : 58, 5, 5, 3.6f);
            song.Text(h.song);
            time->Text(h.live ? h.status.empty() ? "Live" : h.status : Words::Length(h.time) + " / " + Words::Length(h.length));
            wound->On(!h.live);
            hold->On(!h.still); go->On(h.still);
            past->At(106, 5.2f, h.length > 0 ? 26 * std::clamp(static_cast<float>(h.time / h.length), 0.0f, 1.0f) : 0, 1.4f);
            auto n = static_cast<int>(std::min(h.players.size(), chips.size()));
            auto w = n == 0 ? 0 : (150 - (n - 1) * 1.6f) / n;
            for (auto i = 0; i < static_cast<int>(chips.size()); i++) {
                chips[i]->g.On(i < n);
                if (i < n) chips[i]->Show(h.players[i], SideOf(sides, h.players[i].teamId), h.seen != Seen::All && h.who == i, 5 + i * (w + 1.6f), 13, w, 14);
            }
            for (auto i = 0; i < 5; i++) { on[i]->On(h.seen == Ways[i].first); off[i]->On(h.seen != Ways[i].first); }
        }
    };

    Desk::Desk(Group& on, IDesk& to) : it(std::make_unique<Things>(on, to)) {}
    Desk::~Desk() = default;
    void Desk::Show(const HallNow& now, const Sides* sides) { it->Show(now, sides); }
}
