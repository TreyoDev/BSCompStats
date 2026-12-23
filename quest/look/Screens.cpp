#include "Screens.hpp"

#include <algorithm>
#include <array>

namespace OneFifteen {
    using namespace Core;
    using Maps = std::vector<const MatchMap*>;
    template <class T> using Row = std::vector<std::unique_ptr<T>>;

    static Text NameIn(const Team& t, const Text& id) {
        for (auto& p : t.players) if (p.id == id) return p.name;
        return {};
    }

    /// The font's 1 has all its weight on the right: moved so that its stroke stands in the middle, over the arrow's tip.
    static float Lean(int n, float size) { return n == 1 ? size * -0.018f : 0; }

    /// A team's note: its colour, the arrow, and its score or nothing.
    struct TeamNote {
        const bool numbered;
        Box foot, edge, face;
        // dark and light, down and up
        std::array<Art, 4> arrows;
        Label number;

        TeamNote(Group& g, bool numbered) : numbered(numbered), foot(g), edge(g), face(g),
            arrows{Art(g, "arrow", 0, 0, 0, 0, Look::Dark, false), Art(g, "arrow", 0, 0, 0, 0, Look::Dark, true), Art(g, "arrow", 0, 0, 0, 0, Look::White, false), Art(g, "arrow", 0, 0, 0, 0, Look::White, true)},
            number(g, Align::Center) {}

        void Show(const Side& s, float x, float y, float w) {
            // the face is square, as a block is; its foot stands out below it
            float f = w, low = w * 0.058f, h = f + low, round = w * 0.17f, thin = std::max(0.2f, h * 0.018f);
            foot.At(x, y + low, w, f); foot.Round(round); foot.Color(s.foot);
            edge.At(x, y, w, f); edge.Round(round); edge.Color(s.edge);
            face.At(x + thin, y + thin, w - 2 * thin, f - 2 * thin); face.Round(round - thin); face.Color(s.fill);
            // as on the game's own blocks, measured there: this wide and high, at an edge, pointing in
            float wide = w * (numbered ? 0.67f : 0.72f), high = wide * 0.32f;
            auto top = s.first ? y + f * 0.13f : y + f * 0.87f - high;
            for (auto i = 0; i < 4; i++) {
                arrows[i].On(i == (s.on == Look::White ? 2 : 0) + (s.first ? 0 : 1));
                arrows[i].At(x + (w - wide) / 2, top, wide, high);
            }
            number.On(numbered);
            number.At(x + Lean(s.team.wins, h * 0.66f), s.first ? y + f * 0.36f : y + f * 0.04f, w, f * 0.6f, h * 0.66f, h * 0.3f);
            number.Text(std::to_string(s.team.wins));
            number.Color(s.on);
        }
    };

    static MaybeText PictureOf(const Team& t, const Text& id) {
        for (auto& p : t.players) if (p.id == id) return p.picture;
        return {};
    }

    /// A player's picture, round. Until it is there, or without one, the first letter of their name.
    struct Face {
        Box ground;
        Label letter;
        Photo photo;
        explicit Face(Group& g) : ground(g), letter(g, Align::Center, Look::Muted), photo(g) { ground.Color(Look::Track); }
        void Off() { ground.On(false); letter.On(false); photo.On(false); }
        void Show(const Text& name, const MaybeText& picture, float x, float y, float s) {
            ground.On(true); ground.At(x, y, s, s); ground.Round(s / 2);
            // too small to read below that
            letter.On(s >= 4);
            letter.At(x, y, s, s, std::max(3.6f, s * 0.78f)); letter.Text(Label::Initial(name));
            photo.At(x, y, s, s); photo.Round(s / 2); photo.Show(picture);
        }
    };

    /// A map's place in the match, in the colour of the team that picked it.
    struct Badge {
        Group g;
        Box edge{g}, face{g};
        Label number{g, Align::Center};
        explicit Badge(Group& on) : g(on) {}
        void Show(const MatchMap& m, const Sides& sides, float x, float y, float s) {
            g.On(m.order.has_value());
            if (!m.order) return;
            auto by = Of(sides, m.teamId);
            g.At(x, y);
            edge.At(0, 0, s, s); edge.Round(s * 0.18f); edge.Color(by ? by->edge : Look::Edge);
            face.At(0.3f, 0.3f, s - 0.6f, s - 0.6f); face.Round(s * 0.18f - 0.3f); face.Color(by ? by->fill : Look::Raised);
            number.At(Lean(*m.order, s * 0.92f), 0, s, s, s * 0.92f, s * 0.5f);
            number.Text(std::to_string(*m.order));
            number.Color(by ? by->on : Look::Ink);
        }
    };

    /// Tall in one row, wide in two, and small once the match is over.
    enum class As { Tall, Wide, Played };

    /// One map of the pool.
    struct Tile {
        Group g;
        Box card{g};
        Cover cover{g};
        Art cross{g, "cross", 0, 0, 0, 0, Look::Ink};
        Badge badge{g};
        Label name{g}, difficulty{g}, category{g};
        Box foot{g, Corners::Lower}, line{g};
        Label state{g};

        explicit Tile(Group& on) : g(on) {
            card.Round(1.4f); card.Color(Look::Card);
            foot.Round(1.4f);
        }

        /// A map's name in the middle of a space: on one line, or on two where it is too long for one.
        static void Fit(Label& name, const Text& text, float x, float y, float w, float h, float one, float two, float min) {
            name.Text(text);
            if (Label::Width(text, two) <= w) { name.At(x, y, w, h, one, two); return; }
            for (size_t i = 0; i < text.size();) {
                auto end = std::min(text.find(' ', i), text.size());
                if (end > i) two = std::min(two, w / Label::Width(text.substr(i, end - i), 1));
                i = end + 1;
            }
            two = std::max(two, min);
            name.At(x, y + h / 2 - 0.92f * two, w, h, two, min, 2);
        }

        void Show(const MatchMap& m, const Sides& sides, As kind, float x, float y, float w, float h) {
            auto wide = kind == As::Wide, tall = kind == As::Tall, out = m.status == "banned";
            auto quiet = out ? Look::Out : Look::Muted;
            g.At(x, y);
            card.On(!out);
            card.At(0, 0, w, h);
            float cw = wide ? 8.6f : w, ch = wide ? 8.6f : tall ? 16.4f : 10, foot_ = wide ? 4.9f : tall ? 6 : 5.6f;
            cover.At(0, 0, cw, ch);
            cover.Show(m.hash, out);
            cross.On(out);
            auto cs = wide ? cw * 0.52f : 9;
            cross.At((cw - cs) / 2, (ch - cs) / 2, cs, cs);
            auto rim = wide ? 0.5f : tall ? 0.9f : 0.8f;
            badge.Show(m, sides, rim, rim, wide ? 4.8f : tall ? 6.4f : 5.4f);

            difficulty.On(kind != As::Played); category.On(kind != As::Played);
            if (wide) {
                difficulty.At(cw + 1.2f, 0.4f, w - cw - 1.6f, 4, 4.2f, 3.6f);
                category.At(cw + 1.2f, 4.4f, w - cw - 1.6f, 4, 4, 3.6f);
                Fit(name, m.name, 1, ch, w - 1.6f, h - foot_ - ch, 4.6f, 4.2f, 3.5f);
            } else if (tall) {
                name.At(1.2f, ch + 0.8f, w - 1.6f, 9.2f, 5, 4.2f, 2); name.Text(m.name);
                difficulty.At(1.2f, ch + 10.2f, w - 2, 4, 4, 3.6f);
                category.At(1.2f, ch + 14.2f, w - 2, 4, 4, 3.6f);
            } else Fit(name, m.name, 1, ch, w - 1.6f, h - foot_ - ch, 4.8f, 4.3f, 3.5f);
            name.Color(out ? Look::Out : Look::Ink);
            difficulty.Text(Words::Difficulty(m)); difficulty.Color(quiet);
            category.Text(m.category.value_or("")); category.Color(quiet);

            MaybeText alone;
            auto word = Words::Map(m, sides, alone);
            auto won = alone == "Won", picked = alone == "Pick";
            foot.On(won);
            foot.At(0, h - foot_, w, foot_);
            line.On(won || picked);
            line.At(0, h - foot_ - (won ? 0 : 0.2f), w, won ? 0.3f : 0.6f);
            if (word.who) { foot.Color(word.who->fill); line.Color(won ? word.who->edge : word.who->line); }
            state.At(1.2f, h - foot_ + 0.2f, w - 2, foot_, wide ? 4.4f : 4.8f, 3.8f);
            state.Text(!alone || Label::Width(word.Whole(), 3.8f) <= w - 2 ? word.Whole() : *alone);
            state.Color(won ? word.who->on : picked ? word.who->name : out ? Look::OutWord : Look::Ink);
        }
    };

    /// The two scores and the teams' names.
    struct Head {
        const bool big;
        Group g;
        TeamNote a{g, true}, b{g, true};
        Label nameA{g, Align::Right}, nameB{g};
        Label yoursA{g, Align::Right, Look::Muted}, yoursB{g, Align::Left, Look::Muted};
        Photo logoA{g}, logoB{g};

        Head(Group& on, bool big) : big(big), g(on) { yoursA.Text("Your team"); yoursB.Text("Your team"); }

        void Show(const Sides& sides, const MaybeText& mine, bool lost) {
            // a logo stands between the score and the name, or above the name where that is large. The room for it is there before it is
            auto la = sides[0].team.picture.has_value(), lb = sides[1].team.picture.has_value();
            if (big) {
                a.Show(sides[0], 55, 5, 24); b.Show(sides[1], 81, 5, 24);
                nameA.At(20, la ? 19 : 12, 31, 12, 11, 5); nameB.At(109, lb ? 19 : 12, 33, 12, 11, 5);
                logoA.At(38, 5, 13, 13); logoB.At(109, 5, 13, 13);
            } else {
                a.Show(sides[0], 65, 4, 14); b.Show(sides[1], 81, 4, 14);
                float wa = la ? 31 : 43, xb = lb ? 109 : 97;
                nameA.At(20, 7.2f, wa, 8, 8.5f, 5); nameB.At(xb, 7.2f, (lost ? 125 : 140) - xb, 8, 8.5f, 5);
                yoursA.At(20, 15, wa, 4, 4.2f); yoursB.At(xb, 15, 140 - xb, 4, 4.2f);
                logoA.At(53, 6.2f, 10, 10); logoB.At(97, 6.2f, 10, 10);
            }
            nameA.Text(sides[0].team.name); nameA.Color(sides[0].name);
            nameB.Text(sides[1].team.name); nameB.Color(sides[1].name);
            logoA.Show(sides[0].team.picture); logoB.Show(sides[1].team.picture);
            yoursA.On(!big && mine == sides[0].team.id);
            yoursB.On(!big && mine == sides[1].team.id);
        }
    };

    /// A player and how far they are.
    struct PlayerRow {
        Group g;
        Box strip{g, Corners::AtLeft}, card{g}, track{g}, bar{g};
        Art tick{g, "tick", 0, 0, 0, 0, Look::Good};
        Label name{g}, state{g, Align::Right};
        Face face{g};

        explicit PlayerRow(Group& on) : g(on) {
            strip.Round(1.2f);
            card.Round(1.2f); card.Color(Look::Card);
            track.Color(Look::Track); bar.Color(Look::Ink);
        }
        void Show(const RunPlayer& p, const Side& s, bool you, float x, float y, float w, float h) {
            g.At(x, y);
            auto size = std::min(5.8f, h * 0.62f);
            strip.At(0, 0, 3, h); strip.Color(s.line);
            card.At(1.4f, 0, w - 1.4f, h);
            Color c;
            auto word = Words::Player(p, c);
            auto ready = word == "Ready";
            float wide = Label::Width(word, size) * 1.05f, all = wide + (ready ? 6.4f : 0);
            state.At(w - 2 - wide, 0, wide, h, size); state.Text(word); state.Color(c);
            tick.On(ready); tick.At(w - 2 - all, h / 2 - 2.2f, 4.4f, 4.4f);
            // no faces where the rows are low
            float d = h > 6 ? std::min(6.6f, h - 2.2f) : 0, left = d > 0 ? d + 4.6f : 3.6f;
            if (d > 0) face.Show(p.name, PictureOf(s.team, p.id), 3, (h - d) / 2, d);
            else face.Off();
            name.At(left, 0, w - 3.4f - all - left, h, size, 3.8f); name.Text(p.name + (you ? " (you)" : ""));
            auto loading = p.online && p.state == "downloading" && p.percent;
            track.On(loading); bar.On(loading);
            if (!loading) return;
            track.At(2.6f, h - 1, w - 3.8f, 1); bar.At(2.6f, h - 1, (w - 3.8f) * std::clamp<int64_t>(*p.percent, 0, 100) / 100, 1);
        }
    };

    /// The map of the hour, large, with who plays it.
    struct BigMap {
        Group g;
        Cover cover{g, 5, 36, 40, 40};
        Badge badge{g};
        Label by{g}, byRight{g, {110, 45.6f, 45, 5.2f, 5.2f, 3.8f}, Align::Right}, name{g}, facts{g, Align::Left, Look::Muted};
        Row<PlayerRow> rows;
        std::unique_ptr<Push> back;

        BigMap(Group& on, std::function<void()> goIn) : g(on) {
            for (auto i = 0; i < 8; i++) rows.push_back(std::make_unique<PlayerRow>(g));
            back = std::make_unique<Push>(g, "Go back in", 52, 61.6f, 56, 13, true, std::move(goIn));
        }

        void Show(const View& v, const MatchMap& m, const Sides& sides) {
            // with more than four a team only your own side fits; the others are on the left screen
            std::vector<const RunPlayer*> columns[2];
            if (v.Scene() == Scene::Run)
                for (auto& p : v.state->run->players)
                    for (auto c = 0; c < 2; c++) if (p.teamId == sides[c].team.id) columns[c].push_back(&p);
            const Side* owner[] = {&sides[0], &sides[1]};
            if (columns[0].size() > 4 || columns[1].size() > 4) {
                auto mine = v.state->you.teamId == sides[1].team.id ? 1 : 0;
                owner[0] = owner[1] = &sides[mine];
                auto own = columns[mine];
                auto half = own.begin() + static_cast<long>((own.size() + 1) / 2);
                columns[0].assign(own.begin(), half);
                columns[1].assign(half, own.end());
            }
            auto n = static_cast<int>(std::min<size_t>(4, std::max(columns[0].size(), columns[1].size())));
            auto many = n > 2;

            cover.Show(m.hash);
            badge.Show(m, sides, 50, 36, many ? 7.4f : 6.8f);
            auto left = !m.order ? 50 : many ? 59.6f : 59;
            MaybeText alone;
            auto word = Words::Map(m, sides, alone);
            auto tint = word.who ? word.who->name : Look::Ink;
            by.On(!many); byRight.On(many);
            by.At(left, 36, 155 - left, 6.8f, 5.8f, 3.8f);
            by.Text(word.Whole()); byRight.Text(word.Whole()); by.Color(tint); byRight.Color(tint);
            if (many) { name.At(left, 36, 155 - left, 7.4f, 9.5f, 6); facts.At(50, 45.6f, 60, 5.2f, 5.2f, 3.8f); }
            else { name.At(50, 44, 105, 8.6f, 10.5f, 6.5f); facts.At(50, 53.4f, 105, 5.4f, 5.4f, 3.8f); }
            name.Text(m.name);
            facts.Text(Words::Facts(m));

            float top = many ? 53.4f : 60.6f, room = many ? 22.6f : 15.4f, high = n == 0 ? 0 : std::min(10.f, (room - 1.2f * (n - 1)) / n);
            for (auto c = 0; c < 2; c++)
                for (auto i = 0; i < 4; i++) {
                    auto& row = *rows[c * 4 + i];
                    auto on = i < static_cast<int>(columns[c].size());
                    row.g.On(on);
                    if (on) row.Show(*columns[c][i], *owner[c], columns[c][i]->id == v.state->you.id, 50 + c * 54, top + i * (high + 1.2f), 51, high);
                }
            back->On(v.Scene() == Scene::Out);
        }
    };

    /// The last map and what everyone played, and what comes next.
    struct Between {
        struct Score {
            Box strip;
            Label name, score;
            explicit Score(Group& g) : strip(g), name(g), score(g, Align::Right) { strip.Round(0.6f); }
        };
        Group g;
        Box ground{g, 5, 36, 96, 40, Look::Card, 2};
        Cover cover{g, 8, 39, 14, 14};
        Label name{g, {25, 39, 73, 8, 7.6f, 5}}, facts{g, {25, 47.6f, 73, 4.8f, 4.8f, 3.8f}, Align::Left, Look::Muted};
        std::array<Score, 8> scores{Score(g), Score(g), Score(g), Score(g), Score(g), Score(g), Score(g), Score(g)};
        Group next{g, 104, 36};
        Box nextGround{next, 0, 0, 51, 40, Look::Card, 2};
        Label nextWord{next, {3, 2.6f, 20, 5.4f, 5.4f}, Align::Left, Look::Muted};
        Group nextMap{next};
        Cover nextCover{nextMap, 3, 9.4f, 17.6f, 17.6f};
        Badge badge{nextMap};
        Label difficulty{nextMap, {23, 9.6f, 26, 5.4f, 5, 3.8f}, Align::Left, Look::Muted}, category{nextMap, {23, 15.5f, 26, 5.4f, 5, 3.8f}, Align::Left, Look::Muted},
            length{nextMap, {23, 21.4f, 26, 5.4f, 5}, Align::Left, Look::Muted}, nextName{nextMap, {3, 29.4f, 45, 7.4f, 7, 4.6f}};
        Group nextStep{next};
        Label team{nextStep, {3, 13, 45, 9, 10, 5}}, step{nextStep, {3, 22.5f, 45, 9, 10}};

        explicit Between(Group& on) : g(on) { nextWord.Text("Next"); }

        void Show(const View& v, const Sides& sides) {
            auto& m = *v.Last();
            cover.Show(m.hash); name.Text(m.name); facts.Text(Words::Facts(m));
            std::vector<const MapScore*> columns[2];
            for (auto& s : m.scores)
                for (auto c = 0; c < 2; c++) if (s.teamId == sides[c].team.id) columns[c].push_back(&s);
            auto n = std::clamp<size_t>(std::max(columns[0].size(), columns[1].size()), 1, 4);
            float high = std::min(8.6f, 17.4f / n), size = std::min(6.f, std::max(3.6f, high * 0.72f));
            for (auto c = 0; c < 2; c++)
                for (auto i = 0; i < 4; i++) {
                    auto& row = scores[c * 4 + i];
                    auto on = i < static_cast<int>(columns[c].size());
                    row.strip.On(on); row.name.On(on); row.score.On(on);
                    if (!on) continue;
                    float x = 8 + c * 47, y = 56.4f + i * high;
                    row.strip.At(x, y + 0.5f, 1.4f, high - 1.4f); row.strip.Color(sides[c].line);
                    row.name.At(x + 3.2f, y, 23, high, size, 3.6f);
                    row.name.Text(NameIn(sides[c].team, columns[c][i]->playerId));
                    row.score.At(x + 26.5f, y, 16.5f, high, size, 3.6f);
                    row.score.Text(Words::Percent(columns[c][i]->accuracy));
                    auto ink = !m.winnerId || *m.winnerId == sides[c].team.id ? Look::Ink : Look::Muted;
                    row.name.Color(ink); row.score.Color(ink);
                }
            auto& turn = v.Match()->turn;
            // whose turn it is after the map just played is known before anyone has closed its scores
            auto held = turn ? v.Map(turn->waitingForMapId) : nullptr;
            auto picks = turn && (!held || Done(*held)) ? Of(sides, turn->teamId) : nullptr;
            auto to = picks ? nullptr : v.Next();
            next.On(picks || to);
            nextStep.On(picks);
            nextMap.On(to);
            if (picks) { team.Text(picks->team.name); team.Color(picks->name); step.Text(Words::Step(*turn)); }
            if (!to) return;
            nextCover.Show(to->hash); badge.Show(*to, sides, 3.6f, 10, 5.6f);
            difficulty.Text(Words::Difficulty(*to));
            // no gap where a map has no category
            category.Text(to->category.value_or(Words::Length(to->duration)));
            length.Text(to->category ? Words::Length(to->duration) : "");
            nextName.Text(to->name);
        }
    };

    struct CentreScreen::Things {
        Group& g;
        Box ground{g, 0, 0, 160, 80, Look::Panel, 4};
        std::unique_ptr<Push> back;
        Art logo{g, "logo", 0, 0, 0, 0}, wordmark{g, "wordmark", 37, 7.6f, 36.7f, 5.8f};
        Head head{g, false}, over{g, true};
        Label status{g, Align::Center};
        Group code{g};
        Label label{code, {5, 23, 150, 8, 8, 5}, Align::Center}, digits{code, Align::Center}, where{code, {5, 64, 150, 8, 7}, Align::Center};
        Group me{g};
        TeamNote note{me, false};
        Label you{me}, team{me}, below{g, Align::Center};
        Row<Tile> tiles;
        std::unique_ptr<BigMap> map;
        std::unique_ptr<Between> between;
        std::unique_ptr<Push> take;
        std::unique_ptr<Group> lost;
        std::unique_ptr<Box> lostGround, lostDot;
        std::unique_ptr<Label> lostWord;

        Things(Group& on, std::function<void()> goIn, std::function<void()> takeOver, std::function<void()> goBack)
            : g(on), back(std::make_unique<Push>(g, "Back", 5, 5, 14, 11, false, std::move(goBack))) {
            where.Text("Enter at bs.treyo.dev");
            for (auto i = 0; i < 12; i++) tiles.push_back(std::make_unique<Tile>(g));
            map = std::make_unique<BigMap>(g, std::move(goIn));
            between = std::make_unique<Between>(g);
            take = std::make_unique<Push>(g, "Use this game", 50, 46, 60, 13, true, std::move(takeOver));
            lost = std::make_unique<Group>(g);
            lostGround = std::make_unique<Box>(*lost, 126.5f, 5, 28.5f, 8, Look::WarnGround, 1.6f);
            lostDot = std::make_unique<Box>(*lost, 128.9f, 8, 2, 2, Look::Warn, 1);
            lostWord = std::make_unique<Label>(*lost, Label::Place{132.1f, 5, 22, 8, 4.6f}, Align::Left, Look::Warn);
            lostWord->Text("Reconnecting");
        }

        void Show(const View& v, int64_t now) {
            auto scene = v.Scene();
            auto match = scene >= Scene::Out;
            auto sides = v.Match() && v.Match()->teams.size() > 1 ? SidesOf(*v.Match()) : Sides();
            auto gone = !v.connected && scene != Scene::Connecting && scene != Scene::TooOld;
            lost->On(gone);
            wordmark.On(!match);
            // in a match the names need the room beside the button, and what is lost stands where the logo is
            logo.At(match ? 144 : 23, 5, 11, 11);
            logo.On(!match || !gone);
            head.g.On(match && scene != Scene::Over);
            over.g.On(scene == Scene::Over);
            if (match) (scene == Scene::Over ? over : head).Show(sides, v.state->you.teamId, gone);
            auto linking = scene == Scene::Code || scene == Scene::Asked || (scene == Scene::Connecting && !v.linked);
            code.On(linking);
            status.On(!linking);
            me.On(scene == Scene::NoMatch);
            below.On(scene == Scene::NoMatch || scene == Scene::TooOld);
            take->On(scene == Scene::Other);
            if (linking) Code(v, scene);
            else if (!match) Plain(v, scene);

            auto pool = scene == Scene::Pool ? Pool(*v.Match()) : scene == Scene::Over ? Played(*v.Match()) : Maps();
            auto two = scene == Scene::Pool && pool.size() > 7;
            if (match) {
                if (scene == Scene::Over) status.At(2, 35.5f, 156, 12, 11, 5.5f);
                else if (two) status.At(2, 19.6f, 156, 9, 8, 5);
                else status.At(2, 22, 156, 11, 9.5f, 5);
                status.Line(Words::Status(v, sides, now));
            }
            Tiles(pool, sides, scene == Scene::Over ? As::Played : two ? As::Wide : As::Tall);

            // before the first result there is only the map to come
            auto rest = scene == Scene::Between;
            auto ahead = rest && !v.Last();
            between->g.On(rest && !ahead);
            if (rest && !ahead) between->Show(v, sides);
            auto big = scene == Scene::Run || scene == Scene::Out ? v.Now() : ahead ? v.Next() : nullptr;
            map->g.On(big);
            if (big) map->Show(v, *big, sides);
        }

        void Code(const View& v, Scene scene) {
            label.Text(scene == Scene::Asked ? "Code used by " + *v.askedBy : scene == Scene::Code ? "Link code" : "");
            digits.Space(scene == Scene::Code ? 5 : 0);
            if (scene == Scene::Code) digits.At(0, 34, 160, 24, 32);
            else digits.At(5, 36, 150, 14, 14);
            digits.Text(scene == Scene::Asked ? "Waiting for approval" : scene == Scene::Connecting ? "Connecting" : v.code->size() == 6 ? v.code->substr(0, 3) + " " + v.code->substr(3) : *v.code);
            where.On(scene == Scene::Code);
        }

        void Plain(const View& v, Scene scene) {
            if (scene == Scene::Other || scene == Scene::TooOld) status.At(5, 27, 150, 11, 11);
            else status.At(5, 30, 150, 12, 12);
            status.Text(scene == Scene::TooOld ? "Update One Fifteen" : scene == Scene::Other ? "Another game is in use" : scene == Scene::NoMatch ? "No match right now" : "Connecting");
            if (scene == Scene::TooOld) { below.At(5, 46, 150, 8, 7); below.Text("bs.treyo.dev"); below.Color(Look::Ink); }
            if (scene != Scene::NoMatch) return;
            below.At(5, 61, 150, 6, 5.4f, 3.8f); below.Text(v.state->event ? v.state->event->name : ""); below.Color(Look::Muted);

            // the note, the name and the team stand in the middle together, however long they are
            auto& y = v.state->you;
            auto has = y.teamName.has_value();
            auto mine = Side::Alone(y);
            float size = 6.5f, gap = has ? 3 : 0, a = Label::Width(y.name, size), b = has ? Label::Width(*y.teamName, size) : 0, lead = has ? 10.5f : 0;
            if (a + b + gap + lead > 146) { auto k = (146 - gap - lead) / (a + b); size *= k; a *= k; b *= k; }
            auto x = 80 - (a + b + gap + lead) / 2;
            note.Show(mine, has ? x : -100, 49, 7.5f);
            you.At(x + lead, 49, a + 2, 7.5f, size, 3.6f); you.Text(y.name);
            team.On(has); team.At(x + lead + a + gap, 49, b + 2, 7.5f, size, 3.6f); team.Text(y.teamName.value_or(""));
            if (has) team.Color(mine.name);
        }

        static Maps Pool(const Core::Match& m) {
            Maps all;
            for (auto& x : m.maps) if (all.size() < 12 && (m.maps.size() <= 12 || x.status != "banned")) all.push_back(&x);
            return all;
        }
        static Maps Played(const Core::Match& m) {
            Maps all;
            for (auto& x : m.maps) if (Done(x)) all.push_back(&x);
            std::stable_sort(all.begin(), all.end(), [](auto a, auto b) { return a->order.value_or(99) < b->order.value_or(99); });
            if (all.size() > 12) all.resize(12);
            return all;
        }

        void Tiles(const Maps& maps, const Sides& sides, As kind) {
            auto n = static_cast<int>(maps.size());
            auto wide = kind == As::Wide, tall = kind == As::Tall;
            auto columns = !wide ? std::max(1, n) : n <= 8 ? 4 : n <= 10 ? 5 : 6;
            float gap = tall ? 1.4f : 2, y0 = wide ? 29.6f : tall ? 35 : 51, h = wide ? 22.7f : tall ? 41 : 25;
            auto w = (150 - gap * (columns - 1)) / columns;
            if (!wide) w = std::min(26.f, w);
            for (auto i = 0; i < 12; i++) {
                tiles[i]->g.On(i < n);
                if (i >= n) continue;
                auto row = i / columns, inRow = std::min(columns, n - row * columns);
                tiles[i]->Show(*maps[i], sides, kind, 80 - (w * inRow + gap * (inRow - 1)) / 2 + i % columns * (w + gap), y0 + row * (h + 2), w, h);
            }
        }
    };

    CentreScreen::CentreScreen(Group& on, std::function<void()> goIn, std::function<void()> takeOver, std::function<void()> back) : it(std::make_unique<Things>(on, std::move(goIn), std::move(takeOver), std::move(back))) {}
    CentreScreen::~CentreScreen() = default;
    void CentreScreen::Show(const View& v, int64_t now) { it->Show(v, now); }

    struct LeftScreen::Things {
        struct Card {
            const float x;
            Box ground;
            TeamNote note;
            Label team;
            Row<Face> faces;
            Row<Label> players;
            Card(Group& g, float x) : x(x), ground(g, x, 31, 33.5f, 44, Look::Card, 1.6f), note(g, false), team(g, {x + 12, 34, 20, 7, 6.4f, 4}) {
                for (auto i = 0; i < 8; i++) { faces.push_back(std::make_unique<Face>(g)); players.push_back(std::make_unique<Label>(g)); }
            }
        };
        Group g;
        Box panel{g, 0, 0, 78, 80, Look::Panel, 4};
        Label event{g, {5, 5, 68, 5, 5, 3.8f}, Align::Left, Look::Muted}, you{g, {5, 12.5f, 38, 11, 12, 5}};
        Push notYou{g, "Not you?", 44, 13, 28, 10, false, [this] { Ask(true); }};
        Group cards{g};
        std::array<Card, 2> both{Card(cards, 5), Card(cards, 39.5f)};
        Group sure{g};
        Box dark{sure, 0, 0, 78, 80, Color{0, 0, 0, 0.5f}, 4}, rim{sure, 3, 31, 72, 46, Look::Edge, 3}, face{sure, 3.4f, 31.4f, 71.2f, 45.2f, Look::Raised, 2.6f};
        Label question{sure, {5, 35.5f, 68, 9, 9, 5}, Align::Center}, what{sure, {5, 46, 68, 6, 5.4f}, Align::Center, Look::Muted};
        Push keep{sure, "Keep", 9, 59, 28, 11, false, [this] { Ask(false); }};
        Push unlink;

        Things(Group& on, std::function<void()> gone) : g(on), unlink(sure, "Unlink", 41, 59, 28, 11, false, [this, gone = std::move(gone)] { Ask(false); gone(); }) {
            what.Text("Unlinks this game");
            Ask(false);
        }
        void Ask(bool on) { sure.On(on); notYou.On(!on); }

        void Show(const View& v) {
            auto on = v.linked && !v.tooOld && v.state;
            g.On(on);
            if (!on) return Ask(false);
            event.Text(v.state->event ? v.state->event->name : "");
            you.Text(v.state->you.name);
            question.Text("Not " + v.state->you.name + "?");
            auto match = v.Match() && v.Match()->teams.size() > 1;
            cards.On(match);
            if (!match) return;
            auto sides = SidesOf(*v.Match());
            for (auto c = 0; c < 2; c++) {
                auto& card = both[c];
                card.note.Show(sides[c], card.x + 3, 34, 7);
                card.team.Text(sides[c].team.name); card.team.Color(sides[c].name);
                auto& all = sides[c].team.players;
                auto n = static_cast<int>(all.size());
                auto high = std::min(7.4f, 29.f / std::clamp(n, 1, 8));
                for (auto i = 0; i < 8; i++) {
                    card.players[i]->On(i < n);
                    if (i >= n) { card.faces[i]->Off(); continue; }
                    float d = std::min(6.f, high - 0.6f), tall = 7 * high / 7.4f;
                    card.faces[i]->Show(all[i].name, all[i].picture, card.x + 2.4f, 45 + i * high + (tall - d) / 2, d);
                    card.players[i]->At(card.x + d + 3.8f, 45 + i * high, 28.4f - d, tall, std::max(3.6f, 6 * high / 7.4f), 3.6f);
                    card.players[i]->Text(all[i].name);
                }
            }
        }
    };

    LeftScreen::LeftScreen(Group& on, std::function<void()> unlink) : it(std::make_unique<Things>(on, std::move(unlink))) {}
    LeftScreen::~LeftScreen() = default;
    void LeftScreen::Ask(bool on) { it->Ask(on); }
    void LeftScreen::Show(const View& v) { it->Show(v); }

    struct RightScreen::Things {
        static constexpr int Most = 9;
        struct Line {
            Group g;
            Box card{g};
            Cover cover{g};
            Badge badge{g};
            Label name{g}, first{g}, second{g}, word{g, Align::Right};
            explicit Line(Group& on) : g(on) { card.Round(1.6f); card.Color(Look::Card); }
        };
        Group g;
        Box panel{g, 0, 0, 78, 80, Look::Panel, 4};
        Label title{g, {5, 5, 60, 7, 7}};
        Row<Line> rows;

        explicit Things(Group& on) : g(on) {
            title.Text("Maps");
            for (auto i = 0; i < Most; i++) rows.push_back(std::make_unique<Line>(g));
        }

        void Show(const View& v) {
            auto m = v.linked && !v.tooOld && v.Match() && v.Match()->teams.size() > 1 ? v.Match() : nullptr;
            Maps maps;
            if (m && std::any_of(m->maps.begin(), m->maps.end(), [](auto& x) { return x.order.has_value(); }))
                for (auto& x : m->maps) if (x.order || x.status == "tiebreaker") maps.push_back(&x);
            std::stable_sort(maps.begin(), maps.end(), [](auto a, auto b) { return a->order.value_or(99) < b->order.value_or(99); });
            // the last ones, if there are ever more
            if (maps.size() > Most) maps.erase(maps.begin(), maps.end() - Most);
            auto n = static_cast<int>(maps.size());
            g.On(n > 0);
            if (n == 0) return;
            auto sides = SidesOf(*m);
            auto full = n <= 3;
            auto h = full ? 19.5f : std::min(19.5f, 62.5f / n - 1.4f);
            for (auto i = 0; i < Most; i++) {
                auto& r = *rows[i];
                r.g.On(i < n);
                if (i >= n) continue;
                auto& x = *maps[i];
                r.g.At(4, 15.5f + i * (h + 1.4f));
                r.card.At(0, 0, 70, h);
                // the number is on the cover, or before it where the cover is too small for that
                float edge = full ? 2 : std::min(1.f, h * 0.1f), cs = h - 2 * edge, bs = std::min(6.f, cs), at = full ? edge : edge + bs + 1, left = at + cs + 2.5f;
                r.cover.At(at, edge, cs, cs); r.cover.Show(x.hash);
                if (full) r.badge.Show(x, sides, edge + 0.6f, edge + 0.6f, 5);
                else r.badge.Show(x, sides, edge, (h - bs) / 2, bs);
                MaybeText alone;
                auto word = Words::Map(x, sides, alone);
                auto tint = word.who ? word.who->name : Look::Ink;
                r.first.On(full); r.second.On(full);
                r.word.On(!full);
                r.name.Text(x.name);
                if (!full) {
                    auto say = Label::Width(word.Whole(), 4.4f) <= 24 ? word.Whole() : alone.value_or(word.text);
                    auto wide = Label::Width(say, 4.4f) + 0.5f;
                    r.word.At(68 - wide, 0, wide, h, 4.4f, 3.6f); r.word.Text(say); r.word.Color(tint);
                    auto room = 68 - wide - 2 - left;
                    if (h >= 6.8f) Tile::Fit(r.name, x.name, left, 0, room, h, std::min(5.4f, h * 0.8f), std::min(4.4f, h * 0.5f), 3.2f);
                    else r.name.At(left, 0, room, h, std::min(5.4f, h * 0.8f), 3.8f);
                    continue;
                }
                r.name.At(20, 2.2f, 48, 5.6f, 5.8f, 4.2f);
                auto played = Done(x) && !x.scores.empty();
                r.first.At(20, played ? 8.4f : 8.6f, 48, 4.6f, played ? 4.4f : 4.6f, 3.6f);
                r.second.At(20, played ? 13.4f : 13.2f, 48, 4.6f, played ? 4.4f : 4.6f, 3.6f);
                r.first.Text(played ? Scores(x, sides[0]) : Words::Facts(x));
                r.second.Text(played ? Scores(x, sides[1]) : word.Whole());
                r.first.Color(played && x.winnerId == sides[0].team.id ? sides[0].name : Look::Muted);
                r.second.Color(!played ? tint : x.winnerId == sides[1].team.id ? sides[1].name : Look::Muted);
            }
        }

        static Text Scores(const MatchMap& m, const Side& s) {
            Text all;
            for (auto& x : m.scores) if (x.teamId == s.team.id) all += (all.empty() ? "" : "    ") + NameIn(s.team, x.playerId) + " " + Words::Percent(x.accuracy, "");
            return all;
        }
    };

    RightScreen::RightScreen(Group& on) : it(std::make_unique<Things>(on)) {}
    RightScreen::~RightScreen() = default;
    void RightScreen::Show(const View& v) { it->Show(v); }
}
