#pragma once
#include <algorithm>

#include "Look.hpp"

namespace OneFifteen {
    // The few things the screens are made of. Sizes and places are canvas units from the top left corner, y down, as in design/NOTES.md.
    // Setting something to what it is already costs nothing, so a screen can be told everything it shows each time.
    // game/Parts.cpp makes them in the game, test/Paper.cpp on paper.

    /// What a part really is.
    struct Thing;

    class Piece {
    public:
        Piece(const Piece&) = delete;
        ~Piece();
        void On(bool on);

    protected:
        explicit Piece(std::unique_ptr<Thing> it);
        void Put(float x, float y, float w, float h);
        std::unique_ptr<Thing> it;
        friend struct Thing;
    };

    /// Things that are moved and switched on and off together.
    class Group : public Piece {
    public:
        /// On a screen of the game's: a RectTransform. On paper there is none.
        Group(void* screen, float x, float y, float scale = 1);
        explicit Group(Group& parent, float x = 0, float y = 0);
        void At(float x, float y) { Put(x, y, 0, 0); }
    };

    enum class Corners { Top = 1, Bottom = 2, Left = 4, Right = 8, All = 15, Lower = 14, AtLeft = 7 };
    inline bool Has(Corners all, Corners one) { return static_cast<int>(all) & static_cast<int>(one); }

    /// A rectangle of one colour, or with a picture, its corners rounded.
    class Box : public Piece {
    public:
        Box(Group& g, float x, float y, float w, float h, Color c, float round = 0, Corners corners = Corners::All);
        explicit Box(Group& g, Corners corners = Corners::All) : Box(g, 0, 0, 0, 0, Look::White, 0, corners) {}
        void At(float x, float y, float w, float h) { Put(x, y, w, h); }
        void Color(OneFifteen::Color c);
        void Round(float round);
    };

    /// One of our own drawings: logo, wordmark, arrow, cross, tick.
    class Art : public Box {
    public:
        Art(Group& g, const char* name, float x, float y, float w, float h, OneFifteen::Color c = Look::White, bool upsideDown = false);
    };

    /// A map's cover, cut to shape and never squeezed. A plain square until it is there.
    class Cover : public Box {
    public:
        explicit Cover(Group& g, float x = 0, float y = 0, float w = 0, float h = 0) : Box(g, x, y, w, h, Look::Raised, 1) {}
        void Show(const Text& hash, bool dark = false);
    };

    /// A team's logo or a player's picture. Nothing until it is there.
    class Photo : public Box {
    public:
        explicit Photo(Group& g) : Box(g) {}
        /// Whether it is there.
        bool Show(const MaybeText& id);
    };

    enum class Align { Left, Center, Right };

    /// Text in the game's letters. Capitals stand in the middle of the height given. Too long: smaller down to `min`, then cut with dots.
    /// Never read as markup.
    class Label : public Piece {
    public:
        struct Place { float x = 0, y = 0, w = 1, h = 1, size = 4, min = 0; int lines = 1; };
        Label(Group& g, Place p, Align side = Align::Left, OneFifteen::Color c = Look::Ink);
        explicit Label(Group& g, Align side = Align::Left, OneFifteen::Color c = Look::Ink) : Label(g, Place{}, side, c) {}
        void At(float x, float y, float w, float h, float size, float min = 0, int lines = 1);
        void Text(const Core::Text& s);
        /// A line with a team's name in its colour. The one place where markup is on: the name gets a space after each "<", which no tag has.
        void Line(const OneFifteen::Line& l);
        /// For what changes in a song: makes nothing new. The letters are known to be there (see Clean), and nobody else writes to this one.
        void Quick(std::u16string_view s);
        /// Without what the game's letters lack.
        static Core::Text Clean(const Core::Text& s);
        void Color(OneFifteen::Color c);
        void Space(float space);
        static Core::Text Initial(const Core::Text& name);
        /// How wide something is at a size, near enough to place things beside it.
        static float Width(const Core::Text& s, float size);
    };

    /// The game's own button, slanted and in capitals. Words too long for it are made smaller.
    class Push : public Piece {
    public:
        Push(Group& g, const Core::Text& words, float x, float y, float w, float h, bool main, std::function<void()> pressed);
        void At(float x, float y, float w, float h);
        void Text(const Core::Text& s);
        void Enabled(bool on);
        static float Size(const Core::Text& words, float w) { return std::clamp((w - 5) / std::max(0.1f, Label::Width(Words::Upper(words), 1)), 3.5f, 5.2f); }
    };

    /// Lies over a tile or a row that can be pressed, and is seen only while it is pointed at.
    class Touch : public Piece {
    public:
        Touch(Group& g, float round, std::function<void()> pressed);
        void At(float x, float y, float w, float h) { Put(x, y, w, h); }
    };
}
