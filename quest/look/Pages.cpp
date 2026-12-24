#include "Pages.hpp"

namespace OneFifteen {
    /// Where the parts of a long list begin, so that Up and Down always show whole ones. `room`: whether these many items from there on fit together.
    static std::vector<int> PartsOf(int count, const std::function<bool(int from, int n)>& room) {
        std::vector<int> starts{0};
        for (auto at = 0, n = 1; at + n <= count; n++)
            if (n > 1 && !room(at, n)) {
                at += n - 1;
                n = 0;
                starts.push_back(at);
            }
        return starts;
    }

    /// A live match: both scores and names, and what the match is called.
    struct LiveCard {
        static constexpr float High = 20, Wide = 48.6f;
        Group g;
        Box ground{g, 0, 0, Wide, High, Look::Card, 1.6f};
        TeamNote a{g, true}, b{g, true};
        Label nameA{g, {10.4f, 1.8f, 36.2f, 6.2f, 5.6f, 3.8f}}, nameB{g, {10.4f, 8.8f, 36.2f, 6.2f, 5.6f, 3.8f}};
        Label name{g, {2.4f, 15.2f, 44, 3.6f, 3.8f, 3.6f}, Align::Left, Look::Muted};
        Text shown;
        Touch touch;

        LiveCard(Group& on, IRoom& room) : g(on), touch(g, 1.6f, [this, &room] { room.Match(shown); }) { touch.At(0, 0, Wide, High); }
        void Show(const Card& c, float x, float y) {
            g.At(x, y);
            shown = c.id;
            auto sides = SidesOf(c.teams);
            a.Show(sides[0], 2, 1.8f, 5.8f); b.Show(sides[1], 2, 8.8f, 5.8f);
            nameA.Text(c.teams[0].name); nameA.Color(sides[0].name);
            nameB.Text(c.teams[1].name); nameB.Color(sides[1].name);
            name.Text(c.name);
        }
    };

    /// A tournament in the list.
    struct TournamentRow {
        static constexpr float High = 7.5f;
        Group g;
        Box ground{g, 0, 0, 150, High, Look::Card, 1.4f};
        Face face{g};
        Label name{g, {10, 0, 106, High, 5.6f, 3.8f}}, matches{g, {118, 0, 29, High, 5, 3.8f}, Align::Right};
        Text shown;
        Touch touch;

        TournamentRow(Group& on, IRoom& room) : g(on), touch(g, 1.4f, [this, &room] { room.Tournament(shown); }) { touch.At(0, 0, 150, High); }
        void Show(const Tournament& t, float x, float y) {
            g.At(x, y);
            shown = t.id;
            face.Show(t.name, t.picture, 1.8f, 0.9f, 5.7f, 1.2f);
            name.Text(t.name);
            Color tint;
            matches.Text(Words::Matches(t, tint)); matches.Color(tint);
        }
    };

    /// A match of a tournament: when, who, and what it is called.
    struct MatchRow {
        static constexpr float High = 8.5f;
        Group g;
        Box ground{g, 0, 0, 150, High, Look::Card, 1.4f};
        Label when{g, {3, 0, 27, High, 5, 3.8f}};
        TeamNote a{g, true}, b{g, true};
        Label nameA{g, {31, 0, 35.4f, High, 5.6f, 3.8f}, Align::Right}, nameB{g, {83.6f, 0, 35.4f, High, 5.6f, 3.8f}};
        Label name{g, {121, 0, 26, High, 4.4f, 3.6f}, Align::Right, Look::Muted};
        Text shown;
        Touch touch;

        MatchRow(Group& on, IRoom& room) : g(on), touch(g, 1.4f, [this, &room] { room.Match(shown); }) { touch.At(0, 0, 150, High); }
        void Show(const Card& c, float x, float y, int64_t now) {
            g.At(x, y);
            shown = c.id;
            auto sides = SidesOf(c.teams);
            Color tint;
            when.Text(Words::When(c, now, tint)); when.Color(tint);
            // no scores before there are any
            auto scores = c.state != "SETUP";
            a.Show(sides[0], 68.2f, 0.95f, 6.2f, scores); b.Show(sides[1], 75.6f, 0.95f, 6.2f, scores);
            auto lost = [&](int i) { return c.winnerId && *c.winnerId != c.teams[i].id; };
            nameA.Text(c.teams[0].name); nameA.Color(lost(0) ? Look::Muted : sides[0].name);
            nameB.Text(c.teams[1].name); nameB.Color(lost(1) ? Look::Muted : sides[1].name);
            name.Text(c.name);
        }
    };

    /// A player on the board under what is watched.
    struct WatchRow {
        /// The right edges of the three numbers.
        static constexpr float Accuracy = 45.6f, Misses = 55.6f, Last = 71.8f;
        Group g;
        Box strip{g, Corners::AtLeft}, card{g};
        Face face{g};
        Label name{g}, accuracy{g, Align::Right}, misses{g, Align::Right}, last{g, Align::Right};

        explicit WatchRow(Group& on) : g(on) {
            strip.Round(1.2f);
            card.Round(1.2f); card.Color(Look::Card);
        }
        void Show(const WatchPlayer& p, const Side& s, float x, float y, float w, float h) {
            g.At(x, y);
            auto size = std::clamp(h * 0.72f, 3.6f, 5.6f);
            strip.At(0, 0, 3, h); strip.Color(s.line);
            card.At(1.4f, 0, w - 1.4f, h);
            auto d = std::min(6.f, h - 0.8f);
            face.Show(p.name, PictureOf(s.team, p.id), 3, (h - d) / 2, d);
            auto left = d + 4.6f;
            name.At(left, 0, 29.6f - left, h, size, 3.6f); name.Text(p.name); name.Color(s.name);
            auto tint = p.playing && !p.waiting ? Look::Ink : Look::Muted;
            accuracy.At(29.6f, 0, Accuracy - 29.6f, h, size, 3.6f); accuracy.Text(Words::Percent(p.accuracy)); accuracy.Color(tint);
            misses.At(46, 0, Misses - 46, h, size, 3.6f); misses.Text(std::to_string(p.misses)); misses.Color(tint);
            last.At(57, 0, Last - 57, h, size, 3.6f);
            last.Text(p.failed ? "Failed" : p.waiting ? "Waiting" : std::to_string(p.combo));
            last.Color(p.failed ? Look::Bad : p.waiting ? Look::Warn : tint);
        }
    };

    /// The board of who is watched. Only as high as it needs, at the lower edge: what is watched stands above it.
    struct Board {
        Group g;
        Box panel{g};
        Group top{g};
        Push back;
        Push inside;
        Label name{top, {43, 3.6f, 74, 6.4f, 7, 4.4f}, Align::Center}, status{top, {43, 10.4f, 74, 4.4f, 4.6f, 3.8f}, Align::Center};
        Push sound, silent;
        Row<Label> heads;
        Row<WatchRow> rows;

        Board(Group& on, IRoom& room) : g(on), back(top, "Back", 5, 4, 14, 10, false, [&room] { room.Back(); }),
            inside(top, "Go in", 21, 4, 20, 10, true, [&room] { room.Inside(); }),
            sound(top, "Sound on", 129, 4, 26, 10, false, [&room] { room.Sound(); }), silent(top, "Sound off", 129, 4, 26, 10, false, [&room] { room.Sound(); }) {
            panel.Color(Look::Panel); panel.Round(4);
            constexpr float edges[] = {WatchRow::Accuracy, WatchRow::Misses, WatchRow::Last};
            constexpr const char* words[] = {"Accuracy", "Misses", "Combo"};
            for (auto i = 0; i < 6; i++) {
                auto right = 5 + i / 3 * 76.4f + edges[i % 3];
                heads.push_back(std::make_unique<Label>(top, Label::Place{right - 16, 15.6f, 16, 4, 3.8f}, Align::Right, Look::Muted));
                heads[i]->Text(words[i % 3]);
            }
            for (auto i = 0; i < 12; i++) rows.push_back(std::make_unique<WatchRow>(g));
        }

        void Show(const View& v) {
            auto sides = SidesOf(*v.Match());
            auto now = v.watch;
            std::vector<const WatchPlayer*> columns[2];
            if (now)
                for (auto& p : now->players)
                    for (auto c = 0; c < 2; c++) if (p.teamId == sides[c].team.id && columns[c].size() < 6) columns[c].push_back(&p);
            auto n = static_cast<int>(std::max(columns[0].size(), columns[1].size()));
            float h = n <= 2 ? 7.6f : n <= 4 ? 5.6f : 4.2f, gap = n <= 4 ? 1.2f : 0.7f, all = n == 0 ? 0 : n * (h + gap) - gap;
            float high = 20.2f + all + (n == 0 ? -1.6f : 4), y = 80 - high;
            panel.At(0, y, 160, high);
            top.At(0, y);
            auto map = now && now->map ? &*now->map : nullptr, on = map ? map : v.Now();
            name.Text(on ? on->name : "");
            auto word = now ? now->going.value_or(now->status) : "Connecting";
            status.Text(!word.empty() ? word : map ? Words::Facts(*map) : "");
            status.Color(now && now->trouble ? Look::Bad : word == "Waiting" || word == "Reconnecting" ? Look::Warn : Look::Muted);
            auto past = now && now->past;
            sound.On(v.sound && !past); silent.On(!v.sound && !past);
            inside.On(map && !past && now->status != "Over"); inside.Enabled(!now || !now->going || now->trouble);
            for (auto i = 0; i < 6; i++) heads[i]->On(!columns[i / 3].empty());
            for (auto i = 0; i < 12; i++) {
                auto& c = columns[i / 6];
                auto there = i % 6 < static_cast<int>(c.size());
                rows[i]->g.On(there);
                if (there) rows[i]->Show(*c[i % 6], sides[i / 6], 5 + i / 6 * 76.4f, y + 20.2f + i % 6 * (h + gap), 73.6f, h);
            }
        }
    };

    /// For the name of a site: just what such a name can have in it. The game's own keyboard has no hyphen to rely on.
    struct Keys {
        Group g;
        Label note{g, {76, 5, 79, 11, 5.4f, 3.8f}, Align::Right, Look::Bad};
        Box edge{g, 5, 20, 100, 11, Look::Edge, 1.6f}, field{g, 5.3f, 20.3f, 99.4f, 10.4f, Look::Card, 1.4f};
        Label typed{g, {8, 20, 94, 11, 7, 3.6f}};
        Row<Push> keys;

        Keys(Group& on, IRoom& room) : g(on) {
            keys.push_back(std::make_unique<Push>(g, "Delete", 107, 20, 22, 11, false, [&room] { room.Erase(); }));
            keys.push_back(std::make_unique<Push>(g, "Add", 131, 20, 24, 11, true, [&room] { room.Typed(); }));
            auto r = 0;
            for (std::string_view row : {"1234567890", "qwertyuiop", "asdfghjkl-", "zxcvbnm.:"}) {
                for (size_t i = 0; i < row.size(); i++) {
                    Text key(1, row[i]);
                    keys.push_back(std::make_unique<Push>(g, key == ":" ? "Port" : key, 80 - (row.size() * 15.1f - 1.4f) / 2 + i * 15.1f, 34.6f + r * 10.5f, 13.7f, 9.3f, false, [&room, key] { room.Type(key); }));
                }
                r++;
            }
        }
        void Show(const View& v) {
            auto& s = *v.open.typed;
            typed.Text(s.empty() ? "Site, such as example.org" : s);
            typed.Color(s.empty() ? Look::Muted : Look::Ink);
            note.Text(v.open.note.value_or(""));
        }
    };

    struct Pages::Things {
        static constexpr float Top = 19, Bottom = 76, Heading = 5, Gap = 1;
        static constexpr size_t Most = 6;
        Group& on;
        IRoom& room;
        Label empty{on, {5, 34, 150, 12, 12}, Align::Center};
        Group bar{on};
        Label place{bar, {104, 5, 13.5f, 11, 4.8f, 3.6f}, Align::Right, Look::Muted};
        Push up{bar, "Up", 119.6f, 5, 17, 11, false, [this] { room.Scroll(before); }}, down{bar, "Down", 138, 5, 17, 11, false, [this] { room.Scroll(after); }};
        Label title{on};
        Face picture{on};
        Group list{on};
        Label live{list, Align::Left, Look::Muted}, all{list, Align::Left, Look::Muted};
        Group trust{on};
        Label host{trust, {5, 22, 150, 12, 12, 5}, Align::Center}, what{trust, {20, 39.5f, 120, 12, 5.8f, 5, 3}, Align::Center, Look::Muted};
        Push no{trust, "No", 49, 62, 28, 12, false, [this] { room.No(); }}, add{trust, "Add", 83, 62, 28, 12, true, [this] { room.Trust(); }};
        Row<LiveCard> cards;
        Row<TournamentRow> tournaments;
        Row<MatchRow> matches;
        std::unique_ptr<Keys> keys;
        std::unique_ptr<Board> board;
        int before = 0, after = 0;

        Things(Group& on, IRoom& room) : on(on), room(room) {
            live.Text("Playing now");
            all.Text("Tournaments");
            what.Text("This site will see your player name and what you play in its matches. Add it only if you trust the people who run it.");
        }

        /// The next of these, made if there are not so many yet.
        template <class T> T& Next(Row<T>& row, size_t i) {
            if (i >= row.size()) row.push_back(std::make_unique<T>(list, room));
            row[i]->g.On(true);
            return *row[i];
        }
        template <class T> static void Rest(Row<T>& row, size_t from) { for (; from < row.size(); from++) row[from]->g.On(false); }

        void Show(const View& v, Scene scene, int64_t now) {
            auto home = scene == Scene::Home, one = scene == Scene::Tournament;
            auto bare = scene == Scene::Opening || scene == Scene::Gone || (home && v.page->tournaments.empty() && v.page->live.empty()) || (one && v.page->matches.empty());
            empty.On(bare);
            if (bare) empty.Text(scene == Scene::Opening ? "Loading" : scene == Scene::Gone ? "Not here any more" : home ? "No tournaments" : "No matches");
            list.On(home || one);
            bar.On(false);
            trust.On(scene == Scene::Trust);
            if (scene == Scene::Trust) host.Text(*v.open.trust);
            title.On(one);
            if (!one) picture.Off();
            if (!home) { live.On(false); all.On(false); Rest(cards, 0); Rest(tournaments, 0); }
            if (!one) Rest(matches, 0);
            if (home) Home(v);
            if (one) Tournament(v, now);

            if (scene == Scene::Typing) {
                if (!keys) keys = std::make_unique<Keys>(on, room);
                keys->Show(v);
            }
            if (keys) keys->g.On(scene == Scene::Typing);
            if (scene == Scene::Watching) {
                if (!board) board = std::make_unique<Board>(on, room);
                board->Show(v);
            }
            if (board) board->g.On(scene == Scene::Watching);
        }

        /// Which part of the list is on screen, and the arrows to the others.
        size_t Part(const View& v, const std::vector<int>& starts) {
            auto first = v.open.Last() ? v.open.Last()->first : 0;
            size_t at = 0;
            while (at + 1 < starts.size() && starts[at + 1] <= first) at++;
            auto more = at + 1 < starts.size();
            bar.On(starts.size() > 1);
            up.On(at > 0); down.On(more);
            before = at > 0 ? starts[at - 1] : 0; after = more ? starts[at + 1] : 0;
            place.Text(std::to_string(at + 1) + " / " + std::to_string(starts.size()));
            return at;
        }

        void Home(const View& v) {
            // first the live ones, three in a row, then a row for each tournament
            auto& lives = v.page->live;
            auto rows = static_cast<int>(lives.size() + 2) / 3, count = rows + static_cast<int>(v.page->tournaments.size());
            auto high = [&](int from, int n) {
                auto a = std::max(0, std::min(n, rows - from)), b = n - a;
                return (a > 0 ? Heading + a * (LiveCard::High + Gap * 1.4f) - Gap * 1.4f : 0) + (a > 0 && b > 0 ? 2.4f : 0) + (b > 0 ? Heading + b * (TournamentRow::High + Gap) - Gap : 0);
            };
            auto starts = PartsOf(count, [&](int from, int n) { return high(from, n) <= Bottom - Top + 0.01f; });
            auto at = Part(v, starts);
            auto first = starts[at], end = at + 1 < starts.size() ? starts[at + 1] : count;
            size_t card = 0, row = 0;
            auto y = Top;
            auto playing = first < rows, others = end > rows;
            live.On(playing); all.On(others);
            if (playing) { live.At(6, y, 60, Heading - 0.8f, 4.8f); y += Heading; }
            for (auto i = first; i < std::min(end, rows); i++, y += LiveCard::High + Gap * 1.4f)
                for (auto k = static_cast<size_t>(i) * 3; k < std::min(lives.size(), static_cast<size_t>(i) * 3 + 3); k++, card++)
                    Next(cards, card).Show(lives[k], 5 + card % 3 * (LiveCard::Wide + 2.1f), y);
            if (playing) y += 2.4f - Gap * 1.4f;
            if (others) { all.At(6, y, 60, Heading - 0.8f, 4.8f); y += Heading; }
            for (auto i = std::max(first, rows); i < end; i++, row++, y += TournamentRow::High + Gap) Next(tournaments, row).Show(v.page->tournaments[i - rows], 5, y);
            Rest(cards, card);
            Rest(tournaments, row);
        }

        void Tournament(const View& v, int64_t now) {
            auto& t = *v.page->tournament;
            auto& these = v.page->matches;
            auto starts = PartsOf(static_cast<int>(these.size()), [](int, int n) { return n <= static_cast<int>(Most); });
            auto from = static_cast<size_t>(starts[Part(v, starts)]);
            picture.Show(t.name, t.picture, 23, 5.5f, 10, 1.8f);
            title.At(36, 5, (!v.connected ? 75 : starts.size() > 1 ? 103 : 155) - 36, 11, 9, 5);
            title.Text(t.name);
            size_t i = 0;
            for (; i < Most && from + i < these.size(); i++) Next(matches, i).Show(these[from + i], 5, Top + i * (MatchRow::High + 1.2f), now);
            Rest(matches, i);
        }
    };

    Pages::Pages(Group& on, IRoom& room) : it(std::make_unique<Things>(on, room)) {}
    Pages::~Pages() = default;
    void Pages::Show(const View& v, Scene scene, int64_t now) { it->Show(v, scene, now); }

    struct Organiser::Things {
        static constexpr size_t Most = 12;
        static constexpr float Low = 76, High = 9, Between = 1.3f;
        /// Buttons beside each other: one or two.
        using Rows = std::vector<std::vector<const Can*>>;

        Group g;
        Box panel{g, 0, 0, 78, 80, Look::Panel, 4};
        Label title{g, {5, 5, 30, 7, 7}}, ready{g, {36, 5, 37, 7, 5}, Align::Right, Look::Muted}, error{g, {5, 13.4f, 68, 9, 4.6f, 3.8f, 2}, Align::Left, Look::Bad};
        Row<PlayerRow> players;
        std::unique_ptr<Label> map, choose, question;
        Row<Push> buttons;
        std::array<Can, Most> what;
        std::unique_ptr<Group> ask;
        std::unique_ptr<Push> yes, no;

        Things(Group& on, IRoom& room) : g(on) {
            for (size_t i = 0; i < Most; i++) players.push_back(std::make_unique<PlayerRow>(g));
            map = std::make_unique<Label>(g);
            choose = std::make_unique<Label>(g, Label::Place{5, 33, 68, 12, 9}, Align::Center);
            choose->Text("Choose a map");
            for (size_t i = 0; i < Most; i++) buttons.push_back(std::make_unique<Push>(g, "", 0, 0, 10, 9, false, [this, i, &room] { room.Press(what[i]); }));
            ask = std::make_unique<Group>(g);
            question = std::make_unique<Label>(*ask, Label::Place{5, 39.8f, 68, 22, 5.6f, 3.8f, 5}, Align::Center);
            yes = std::make_unique<Push>(*ask, "Yes", 9, 65, 28, 11, false, [&room] { room.Yes(); });
            no = std::make_unique<Push>(*ask, "No", 41, 65, 28, 11, false, [&room] { room.No(); });
        }

        /// Two beside each other where their words are short, else one over the whole width.
        static Rows RowsOf(const std::vector<Can>& can, const MaybeText& map) {
            Rows rows;
            auto open = false;
            for (auto& c : can) {
                if (c.mapId != map) continue;
                auto half = Label::Width(Words::Upper(c.label), 4.4f) + 5 <= 34.4f;
                if (half && open) { rows.back().push_back(&c); open = false; }
                else { rows.push_back({&c}); open = half; }
            }
            return rows;
        }

        void Show(const View& v) {
            auto& can = v.Manage()->can;
            // a captain in their own match
            auto own = !v.Away();
            title.Text(!own ? "Run it" : std::any_of(can.begin(), can.end(), [](auto& c) { return c.action == "ban"; }) ? "Your ban" : "Your pick");
            auto chosen = v.Chosen();
            auto always = RowsOf(can, {}), ofMap = chosen ? RowsOf(can, chosen->id) : Rows();
            auto asked = v.Asked();
            auto asks = asked != nullptr;
            ask->On(asks);
            // who plays is on the left already: the question has the room
            if (own) question->At(5, 24, 68, 34, 9, 4.6f, 5);
            else question->At(5, 39.8f, 68, 22, 5.6f, 3.8f, 5);
            if (asks) question->Text(asked->sure ? *asked->sure : v.open.sure->sure.value_or(""));

            // from the bottom up: what is always there, above it what goes for the map, and the players in the room that is left
            size_t used = 0;
            auto put = [&](const Rows& rows, float bottom) {
                auto y = bottom - rows.size() * (High + Between) + Between;
                for (size_t r = 0; r < rows.size(); r++)
                    for (size_t i = 0; i < rows[r].size() && used < Most; i++, used++) {
                        auto& b = *buttons[used];
                        what[used] = *rows[r][i];
                        b.On(true);
                        b.Enabled(!v.acting);
                        b.At(4 + i * 35.6f, y + r * (High + Between), rows[r].size() == 1 ? 70 : 34.4f, High);
                        b.Text(rows[r][i]->label);
                    }
                return rows.empty() ? bottom : y;
            };
            auto top = asks ? 40 : put(always, Low);
            choose->On(own && !asks && !chosen);
            map->On(!asks && chosen);
            if (!asks && chosen) {
                top = put(ofMap, always.empty() ? Low : top - 3) - 7;
                map->At(5, top, 68, 6, 5.6f, 3.8f); map->Text(chosen->name);
            }
            for (; used < Most; used++) buttons[used]->On(false);

            error.On(v.actError.has_value());
            error.Text(v.actError.value_or(""));
            auto from = v.actError ? 24.6f : 14.6f;
            auto run = v.Run();
            ready.On(run);
            if (run) ready.Text(run->phase == "playing" ? "Playing now" : Words::Ready(*run));

            auto sides = SidesOf(*v.Match());
            std::vector<RunPlayer> columns[2];
            for (auto c = 0; c < 2; c++) {
                auto& team = sides[c].team;
                if (run) { for (auto& p : run->players) if (p.teamId == team.id && columns[c].size() < 6) columns[c].push_back(p); }
                else for (auto& p : team.players) if (columns[c].size() < 6) columns[c].push_back({{p.id, p.name}, team.id, "", {}, true, {}, {}});
            }
            auto n = std::max<size_t>({1, columns[0].size(), columns[1].size()});
            auto high = std::min(7.4f, (top - 3 - from + 1) / n - 1);
            for (size_t i = 0; i < Most; i++) {
                auto& c = columns[i / 6];
                auto on = !own && i % 6 < c.size() && high >= 4.7f;
                players[i]->g.On(on);
                if (on) players[i]->Show(c[i % 6], sides[i / 6], false, 4 + i / 6 * 35.6f, from + i % 6 * (high + 1), 34.4f, high, run, false);
            }
        }
    };

    Organiser::Organiser(Group& on, IRoom& room) : it(std::make_unique<Things>(on, room)) {}
    Organiser::~Organiser() = default;
    void Organiser::On(bool on) { it->g.On(on); }
    void Organiser::Show(const View& v) { it->Show(v); }

    struct SiteList::Things {
        static constexpr int Most = 3;
        struct Site {
            Group g;
            Box ground{g, 0, 0, 70, 9.8f, Look::Card, 1.6f};
            Label host{g}, use{g, {3, 5.4f, 40, 4, 4}, Align::Left, Look::Good};
            Text shown;
            Touch touch;
            Push remove;
            Site(Group& on, float y, IRoom& room) : g(on, 4, y), touch(g, 1.6f, [this, &room] { room.Use(shown); }),
                remove(g, "Remove", 50.6f, 0.6f, 18, 8.6f, false, [this, &room] { room.AskRemove(shown); }) {}
        };
        IRoom& room;
        Group g;
        Box panel{g, 0, 0, 78, 80, Look::Panel, 4};
        Label title{g, {5, 5, 20, 7, 7}}, note{g, {24, 5, 49, 7, 4.6f, 3.6f}, Align::Right, Look::Warn}, place{g, {53, 5, 20, 7, 4.8f}, Align::Right, Look::Muted};
        Group normal{g};
        Row<Site> rows;
        std::unique_ptr<Push> logsOn, logsOff, scores, lanes, besideOff, updates, updatesNot, fetch, back, add, up, down;
        std::unique_ptr<Label> version;
        Group ask{g};
        Label question{ask, {5, 27, 68, 9, 8, 4}, Align::Center}, what{ask, {5, 37, 68, 6, 5.4f}, Align::Center, Look::Muted};
        Push remove{ask, "Remove", 9, 51, 28, 11, false, [this] { room.Remove(); }}, no{ask, "No", 41, 51, 28, 11, false, [this] { room.No(); }};
        int first = 0;

        Things(Group& on, IRoom& room) : room(room), g(on) {
            title.Text("Sites");
            what.Text("Unlinks this game there");
            for (auto i = 0; i < Most; i++) rows.push_back(std::make_unique<Site>(normal, 15 + i * 10.9f, room));
            logsOn = std::make_unique<Push>(normal, "Send logs: on", 4, 47.6f, 34, 8, true, [this] { this->room.AskLogs(); });
            logsOff = std::make_unique<Push>(normal, "Send logs: off", 4, 47.6f, 34, 8, false, [this] { this->room.AskLogs(); });
            scores = std::make_unique<Push>(normal, "Opponents: scores", 40, 47.6f, 34, 8, true, [this] { this->room.Beside(); });
            lanes = std::make_unique<Push>(normal, "Opponents: lanes", 40, 47.6f, 34, 8, true, [this] { this->room.Beside(); });
            besideOff = std::make_unique<Push>(normal, "Opponents: off", 40, 47.6f, 34, 8, false, [this] { this->room.Beside(); });
            updates = std::make_unique<Push>(normal, "Update by itself: on", 4, 56.6f, 34, 8, true, [this] { this->room.AskUpdates(); });
            updatesNot = std::make_unique<Push>(normal, "Update by itself: off", 4, 56.6f, 34, 8, false, [this] { this->room.AskUpdates(); });
            version = std::make_unique<Label>(normal, Label::Place{40, 56.6f, 34, 8, 4.8f, 3.6f}, Align::Center, Look::Muted);
            fetch = std::make_unique<Push>(normal, "Update now", 40, 56.6f, 34, 8, true, [this] { this->room.UpdateNow(); });
            back = std::make_unique<Push>(normal, "Back", 4, 66, 16.4f, 10, false, [this] { this->room.ShowSites(false); });
            add = std::make_unique<Push>(normal, "Add", 21.9f, 66, 16.4f, 10, false, [this] { this->room.StartTyping(); });
            up = std::make_unique<Push>(normal, "Up", 39.8f, 66, 16.4f, 10, false, [this] { this->room.ScrollSites(first - Most); });
            down = std::make_unique<Push>(normal, "Down", 57.6f, 66, 16.4f, 10, false, [this] { this->room.ScrollSites(first + Most); });
        }

        void Show(const View& v) {
            normal.On(!v.open.remove);
            ask.On(v.open.remove.has_value());
            if (v.open.remove) question.Text("Remove " + *v.open.remove + "?");
            logsOn->On(v.logs == "on"); logsOff->On(v.logs && v.logs != "on");
            scores->On(v.beside == "scores"); lanes->On(v.beside == "lanes"); besideOff->On(v.beside == "off");
            updates->On(v.updates == "on"); updatesNot->On(v.updates && v.updates != "on");
            // (one that cannot update itself still says that there is a newer one)
            fetch->On(v.CanUpdate()); fetch->Text(v.updating == "failed" ? "Try again" : "Update to " + v.newest.value_or(""));
            version->On((v.updates || v.newest) && !v.CanUpdate());
            version->Text(v.ready ? *v.ready + " at the next start" : v.updating == "now" ? "Updating" : v.newest ? *v.newest + " is out" : "Version " + v.version);
            version->Color(v.ready ? Look::Good : v.newest ? Look::Ink : Look::Muted);
            auto n = static_cast<int>(v.sites.size());
            first = std::clamp(v.open.firstSite, 0, (std::max(1, n) - 1) / Most * Most);
            up->On(first > 0); down->On(first + Most < n);
            // it would begin the name anew
            add->On(!v.open.typed);
            auto says = !v.open.note.value_or("").empty() && !v.open.typed;
            note.On(says); note.Text(v.open.note.value_or(""));
            place.On(!says && n > Most);
            place.Text(std::to_string(first / Most + 1) + " / " + std::to_string((n + Most - 1) / Most));
            for (auto i = 0; i < Most; i++) {
                auto& r = *rows[i];
                r.g.On(first + i < n);
                if (first + i >= n) continue;
                r.shown = v.sites[first + i];
                auto now = r.shown == v.host, going = r.shown == v.removing;
                // ours stays for good, and the one in use as long as it is
                auto stays = now || r.shown == Sites::Ours || going;
                r.remove.On(!stays);
                r.host.At(3, now || going ? 0.7f : 0, stays ? 64 : 46, now || going ? 5 : 9.8f, 5.4f, 3.6f); r.host.Text(r.shown);
                r.use.On(now || going); r.use.Text(going ? "Removing" : "In use"); r.use.Color(going ? Look::Warn : Look::Good);
                r.touch.On(!now && !going);
                r.touch.At(0, 0, stays ? 70 : 49.4f, 9.8f);
            }
        }
    };

    SiteList::SiteList(Group& on, IRoom& room) : it(std::make_unique<Things>(on, room)) {}
    SiteList::~SiteList() = default;
    void SiteList::On(bool on) { it->g.On(on); }
    void SiteList::Show(const View& v) { it->Show(v); }
}
