#pragma once
#include <functional>
#include <memory>

#include "../core/Around.hpp"
#include "../core/Watch.hpp"

namespace OneFifteen {
    // What the screens say and in which colour, worked out from the state alone, the same as pc/Game/Look.cs. Nothing of the game in here:
    // test/Paper.cpp draws the screens without it, and compares them with the PC mod's.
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
    Sides SidesOf(const std::vector<Core::Team>& two);
    inline Sides SidesOf(const Core::Match& m) { return SidesOf(m.teams); }
    /// Null when it is neither of them.
    const Side* Of(const Sides& sides, const MaybeText& team);

    /// One line of words, which may begin with a team's name in its own colour.
    struct Line {
        const Side* who = nullptr;
        Text text;
        Text Whole() const { return who ? who->team.name + " " + text : text; }
    };

    /// What the centre screen shows. From Out on it is a match, the player's own or the one that is open.
    enum class Scene { Code, Asked, Connecting, TooOld, Other, NoMatch, Typing, Trust, Opening, Gone, Home, Tournament, Watching, Out, Run, Pool, Between, Over };

    /// Everything the screens show. Made from the session, or by a test.
    struct View {
        bool linked = false, connected = false, steppedOut = false;
        MaybeText tooOld, code, askedBy;
        /// The map whose result has just come in, for as long as it is worth showing.
        MaybeText news;
        std::shared_ptr<const Core::State> state;

        // ---- since 3
        /// The site in use, what it says of itself (none: an older server), and all there are.
        Text host = Core::Sites::Ours;
        std::optional<Core::Site> site;
        std::vector<Text> sites;
        /// The site that is being forgotten. Empty: none.
        Text removing;
        /// A run of ours is on: nothing else opens.
        bool busy = false;
        Core::Open open;
        std::shared_ptr<const Core::Page> page;
        /// The watcher's own. It goes on changing, so it is good for one showing and no longer.
        const Core::WatchNow* watch = nullptr;
        bool sound = false, acting = false;
        MaybeText actError;
        /// Whether logs are sent: "ask" (never answered), "off" or "on". None: the site takes none.
        MaybeText logs;
        /// Whether the others are shown beside the player while they play: "off", "scores" or "lanes". None: this site cannot.
        MaybeText beside;
        /// The game's own player options are on the left.
        bool setup = false;
        /// Whether this mod updates itself: "ask" (never answered), "off" or "on". None: it cannot.
        MaybeText updates;
        /// This one, a newer one there is, and the one the next start will have.
        Text version;
        MaybeText newest, ready;
        /// "now": the newer one is being fetched. "failed": it was asked for and did not come.
        MaybeText updating;
        bool CanUpdate() const { return updates && newest && !ready && updating != "now" && !busy; }

        /// Whether it would all look the same. Never while something is watched.
        bool Same(const View& v) const;
        bool Has(std::string_view what) const { return site && site->Can(what); }
        /// Older servers get the screens they know: nothing about sites, unless there is more than ours.
        bool HasSites() const { return site || host != Core::Sites::Ours || sites.size() > 1; }
        /// The question whether logs are sent: when it was opened, and once by itself.
        bool AsksLogs() const { return logs && (open.log || (logs == "ask" && linked && !tooOld && state && !busy && !open.sites)); }
        /// The same for updates. One question at a time: after that about the logs.
        bool AsksUpdates() const { return updates && !AsksLogs() && (open.update || (updates == "ask" && linked && !tooOld && state && !busy && !open.sites)); }
        /// Something else than the player's own match is open.
        bool Away() const { return !open.path.empty(); }
        /// What an organiser may press in the match that is open, or a captain in their own when it is their turn.
        const Core::Manage* Manage() const;
        /// What a map has to be chosen for to be chosen still: see Open::mapFor.
        Text ChosenFor() const;
        bool Offers(const Text& map) const;
        /// The map an organiser's buttons go for: the one chosen, for as long as it has any and nothing else has happened, else the one that is
        /// waited for or next. While a map is on, only that one, for no other is on screen, and only when chosen: the players come first then.
        const Core::MatchMap* Chosen() const;
        /// The press that is asked about, as the page has it now: who is late, for one, may have changed since. Null when it is not there any more.
        const Core::Can* Asked() const;
        bool CanLook() const { return linked && !tooOld && Has("look") && !busy && !Away(); }
        /// The game's player options can be changed: in the player's own match, or with none, and for as long as no song has begun.
        bool CanSetup() const;
        /// The player in the run that waits for its players, with the map there: Ready can be pressed, or taken back. Null: it cannot.
        const Core::RunPlayer* Readying() const;
        bool CanWatch() const { return Away() && page && page->match && Has("watch") && !busy && page->run && page->run->phase == "playing"; }

        /// The match that is open as if it were the player's own, so that the same screens show it.
        const Core::Match* Match() const;
        const Core::Run* Run() const;
        Text Event() const;
        /// The player and their team, in their own match only.
        Text You() const { return !Away() && state ? state->you.id : Text(); }
        MaybeText Mine() const { return !Away() && state ? state->you.teamId : MaybeText(); }

        OneFifteen::Scene Scene() const;
        /// What is going on.
        OneFifteen::Scene Story() const;
        const Core::MatchMap* Map(const MaybeText& id) const { return Match() ? Match()->MapOf(id) : nullptr; }
        /// The map of `news`, in the player's own match only. Matches of one tournament have the same maps.
        const Core::MatchMap* New() const { return Away() ? nullptr : Map(news); }
        /// The map of the run that is on.
        const Core::MatchMap* Now() const { return Run() ? Map(Run()->mapId) : nullptr; }
        const Core::MatchMap* Last() const;
        const Core::MatchMap* Next() const;
        /// The map that is over and would be watched: the one pointed out, else the last one. An organiser's buttons are for the next, so for them
        /// only one pointed out.
        const Core::MatchMap* Play() const;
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
        /// What stands before a match in a list.
        Text When(const Core::Card& c, int64_t now, Color& tint);
        Text Matches(const Core::Tournament& t, Color& tint);
        /// How many of those who are waited for are ready.
        Text Ready(const Core::Run& run);
        Text Waiting(const Core::Run& run, const Text& you);
        Text Player(const Core::RunPlayer& p, Color& c);
        /// What became of a map: "Maroon won". `alone`: "Won", where the name does not fit.
        Line Map(const Core::MatchMap& m, const Sides& sides, MaybeText& alone);
        /// Other people's words made fit to show: what the game has no letter for is left out, so that no empty box stands there. Fancy
        /// letters made of mathematical signs, which names are fond of, become the plain ones they stand for.
        Text Clean(const Text& s, const std::function<bool(char16_t)>& has);
        /// What stands for someone without a picture: the first letter or number of their name. Nothing when it has none.
        Text Initial(const Text& name, const std::function<bool(char16_t)>& has);
        /// In capitals, as the game's buttons show it.
        Text Upper(const Text& s);
        /// The letters of UTF-8, one after the other. Whatever is not UTF-8 comes as U+FFFD.
        std::u32string Letters(std::string_view s);
    }

    /// Everything that can be pressed in the room.
    struct IRoom {
        virtual ~IRoom() = default;
        // texts and the like are copies: a press changes what the screens hold
        virtual void Back() = 0;
        virtual void GoIn() = 0; virtual void Take() = 0; virtual void Unlink() = 0;
        virtual void ReadyUp(bool on) = 0;
        /// The game's own player options, on the left in place of ours, or ours again.
        virtual void Setup() = 0;
        virtual void Home() = 0; virtual void Tournament(Text id) = 0; virtual void Match(Text id) = 0; virtual void Scroll(int first) = 0;
        virtual void Watch() = 0; virtual void Sound() = 0; virtual void Inside() = 0;
        virtual void Choose(Text map) = 0; virtual void Press(Core::Can what) = 0; virtual void Yes() = 0; virtual void No() = 0;
        virtual void ShowSites(bool on) = 0; virtual void ScrollSites(int first) = 0; virtual void Use(Text host) = 0; virtual void AskRemove(Text host) = 0; virtual void Remove() = 0;
        virtual void StartTyping() = 0; virtual void Type(Text what) = 0; virtual void Erase() = 0; virtual void Typed() = 0; virtual void Trust() = 0;
        virtual void AskLogs() = 0; virtual void Logs(bool on) = 0;
        virtual void AskUpdates() = 0; virtual void Updates(bool on) = 0; virtual void UpdateNow() = 0;
        /// The others beside the player while they play: the next of off, scores and lanes.
        virtual void Beside() = 0;
    };
}
