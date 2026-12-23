#pragma once
#include <array>

#include "Parts.hpp"

namespace OneFifteen {
    // What more than one of the screens is made of. Only for Screens.cpp and Pages.cpp.
    using namespace Core;
    template <class T> using Row = std::vector<std::unique_ptr<T>>;


    inline Text NameIn(const Team& t, const Text& id) {
        for (auto& p : t.players) if (p.id == id) return p.name;
        return {};
    }

    /// The font's 1 has all its weight on the right: moved so that its stroke stands in the middle, over the arrow's tip.
    inline float Lean(int n, float size) { return n == 1 ? size * -0.018f : 0; }

    /// A team's note: its colour, the arrow, and its score or nothing.
    struct TeamNote {
        const bool numbered;
        Group g;
        Box foot, edge, face;
        // dark and light, down and up
        std::array<Art, 4> arrows;
        Label number;

        TeamNote(Group& on, bool numbered) : numbered(numbered), g(on), foot(g), edge(g), face(g),
            arrows{Art(g, "arrow", 0, 0, 0, 0, Look::Dark, false), Art(g, "arrow", 0, 0, 0, 0, Look::Dark, true), Art(g, "arrow", 0, 0, 0, 0, Look::White, false), Art(g, "arrow", 0, 0, 0, 0, Look::White, true)},
            number(g, Align::Center) {}

        void Show(const Side& s, float x, float y, float w, bool numbered) {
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
        void Show(const Side& s, float x, float y, float w) { Show(s, x, y, w, numbered); }
    };

    inline MaybeText PictureOf(const Team& t, const Text& id) {
        for (auto& p : t.players) if (p.id == id) return p.picture;
        return {};
    }

    /// A player's picture, round (a tournament's: square). Until it is there, or without one, the first letter of their name.
    struct Face {
        Box ground;
        Label letter;
        Photo photo;
        explicit Face(Group& g) : ground(g), letter(g, Align::Center, Look::Muted), photo(g) { ground.Color(Look::Track); }
        void Off() { ground.On(false); letter.On(false); photo.On(false); }
        void Show(const Text& name, const MaybeText& picture, float x, float y, float s) { Show(name, picture, x, y, s, s / 2); }
        void Show(const Text& name, const MaybeText& picture, float x, float y, float s, float round) {
            photo.At(x, y, s, s); photo.Round(round);
            auto there = photo.Show(picture);
            // logos are clear in places: nothing is to be seen through them
            ground.On(!there || round >= s / 2); ground.At(x, y, s, s); ground.Round(round);
            // too small to read below that
            letter.On(!there && s >= 4);
            letter.At(x, y, s, s, std::max(3.6f, s * 0.78f)); letter.Text(Label::Initial(name));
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
        /// `known`: whether anything is known about how far they are.
        void Show(const RunPlayer& p, const Side& s, bool you, float x, float y, float w, float h, bool known = true, bool faces = true) {
            g.At(x, y);
            auto size = std::clamp(h * 0.62f, 3.6f, 5.8f);
            strip.At(0, 0, 3, h); strip.Color(s.line);
            card.At(1.4f, 0, w - 1.4f, h);
            auto c = Look::Ink;
            auto word = known ? Words::Player(p, c) : Text();
            auto ready = word == "Ready";
            float wide = Label::Width(word, size) * 1.05f, all = wide + (ready ? 6.4f : 0);
            auto loading = p.online && p.state == "downloading" && p.percent;
            // in a low row the words stand clear of the bar
            auto room = loading && h < 6 ? h - 1 : h;
            state.At(w - 2 - wide, 0, wide, room, size); state.Text(word); state.Color(c);
            tick.On(ready); tick.At(w - 2 - all, h / 2 - 2.2f, 4.4f, 4.4f);
            // no faces where the rows are low, or the names need the room
            float d = faces && h > 6 ? std::min(6.6f, h - 2.2f) : 0, left = d > 0 ? d + 4.6f : 3.6f;
            if (d > 0) face.Show(p.name, PictureOf(s.team, p.id), 3, (h - d) / 2, d);
            else face.Off();
            name.At(left, 0, w - 3.4f - all - left, room, size, 3.6f); name.Text(p.name + (you ? " (you)" : ""));
            track.On(loading); bar.On(loading);
            if (!loading) return;
            track.At(2.6f, h - 1, w - 3.8f, 1); bar.At(2.6f, h - 1, (w - 3.8f) * std::clamp<int64_t>(*p.percent, 0, 100) / 100, 1);
        }
    };
}
