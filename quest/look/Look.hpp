#pragma once
#include <functional>
#include <memory>

#include "../core/Messages.hpp"

namespace OneFifteen {
    // What the screens say and in which colour, worked out from the state alone, the same as pc/Game/Look.cs. Nothing of the game in here:
    // test/paper.sh draws the screens without it, and compares them with the PC mod's.
    using Core::MaybeText, Core::Text;

    struct Color {
        float r = 1, g = 1, b = 1, a = 1;
        /// "#rrggbb"; grey when it is not that.
        static Color Hex(const Text& s);
        Text Hex() const;
        float Light() const { return 0.299f * r + 0.587f * g + 0.114f * b; }
        Color To(Color c, float t) const { return {r + (c.r - r) * t, g + (c.g - g) * t, b + (c.b - b) * t, a + (c.a - a) * t}; }
        bool operator==(const Color&) const = default;
    };

    namespace Look {
        inline const Color White{}, Black{0, 0, 0}, Ink = Color::Hex("#f4f4f4"), Muted = Color::Hex("#c4c4c4"), Out = Color::Hex("#9a9a9a"), OutWord = Color::Hex("#a8a8a8"),
            Panel = Color::Hex("#151515"), Card = Color::Hex("#242424"), Raised = Color::Hex("#303030"), Edge = Color::Hex("#4a4a4a"), Track = Color::Hex("#3c3c3c"),
            Good = Color::Hex("#5fd787"), Warn = Color::Hex("#ffa06b"), WarnGround = Color::Hex("#3a2418"), Bad = Color::Hex("#ff8088"), Dark = Color::Hex("#141414");
        /// Whether two teams could be taken for each other: the distance in CIELAB, as the site has it.
        bool Alike(Color a, Color b);
    }

    /// One team as it is drawn. The first one's note points down, the second one's up.
    struct Side {
        Core::Team team;
        bool first = true;
        /// The team's colour, its thin pale edge, its dark foot, what is written on it, its name on black, and a thin line of it.
        Color fill, edge, foot, on, name, line;
        Side(Core::Team team, Color c, bool first);
        /// Your own team, with no match to be in.
        static Side Alone(const Core::You& y);
    };
    using Sides = std::vector<Side>;
    Sides SidesOf(const Core::Match& m);
    /// Null when it is neither of them.
    const Side* Of(const Sides& sides, const MaybeText& team);

    /// One line of words, which may begin with a team's name in its own colour.
    struct Line {
        const Side* who = nullptr;
        Text text;
        Text Whole() const { return who ? who->team.name + " " + text : text; }
    };

    enum class Scene { Code, Asked, Connecting, TooOld, Other, NoMatch, Out, Run, Pool, Between, Over };

    /// Everything the screens show. Made from the session, or by a test.
    struct View {
        bool linked = false, connected = false, steppedOut = false;
        MaybeText tooOld, code, askedBy;
        /// The map whose result has just come in, for as long as it is worth showing.
        MaybeText news;
        std::shared_ptr<const Core::State> state;

        bool operator==(const View&) const = default;
        const Core::Match* Match() const { return state && state->match ? &*state->match : nullptr; }
        OneFifteen::Scene Scene() const;
        const Core::MatchMap* Map(const MaybeText& id) const { return Match() ? Match()->MapOf(id) : nullptr; }
        /// The map of the run that is on.
        const Core::MatchMap* Now() const { return state && state->run ? Map(state->run->mapId) : nullptr; }
        const Core::MatchMap* Last() const;
        const Core::MatchMap* Next() const;
    };
    inline bool Done(const Core::MatchMap& m) { return m.winnerId || m.played; }

    /// Notices a map's result when it comes in. What was known before the first state is no news.
    class News {
        Text match;
        std::map<Text, MaybeText> known;
        std::shared_ptr<const Core::State> seen;

    public:
        /// The map that has just been won or drawn, if any.
        MaybeText Hear(const std::shared_ptr<const Core::State>& s);
    };

    namespace Words {
        /// The plain difficulty: the mapper's own name for it is too long here, and has signs the game's letters lack.
        Text Difficulty(const Core::MatchMap& m);
        Text Length(double seconds);
        Text Facts(const Core::MatchMap& m);
        Text Percent(double accuracy, const char* sign = "%");
        Line Status(const View& v, const Sides& sides, int64_t now);
        inline Text Step(const Core::Turn& t) { return t.action == "BAN" ? "to ban" : "to pick"; }
        Text Waiting(const Core::Run& run, const Text& you);
        Text Player(const Core::RunPlayer& p, Color& c);
        /// What became of a map: "Maroon won". `alone`: "Won", where the name does not fit.
        Line Map(const Core::MatchMap& m, const Sides& sides, MaybeText& alone);
        /// Other people's words made fit to show: what the game has no letter for is left out, so that no empty box stands there. Fancy
        /// letters made of mathematical signs, which names are fond of, become the plain ones they stand for.
        Text Clean(const Text& s, const std::function<bool(char16_t)>& has);
        /// What stands for someone without a picture: the first letter or number of their name. Nothing when it has none.
        Text Initial(const Text& name, const std::function<bool(char16_t)>& has);
        /// The letters of UTF-8, one after the other. Whatever is not UTF-8 comes as U+FFFD.
        std::u32string Letters(std::string_view s);
    }
}
