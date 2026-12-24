#pragma once
#include "Sites.hpp"
#include "Updates.hpp"

namespace OneFifteen::Core {
    /// One page on the way from the player's own match to where they are, and how far down its list.
    struct Step {
        Core::At at;
        int first = 0;
        bool operator==(const Step&) const = default;
    };

    /// What is open in the room besides the player's own match.
    struct Open {
        std::vector<Step> path;
        bool watching = false;
        /// The pool map an organiser or captain has chosen.
        MaybeText map;
        /// What was on when it was chosen: another pick, ban or start, and it is chosen no more.
        Text mapFor;
        /// The press that is asked about first, and how many picks and bans there were then.
        std::optional<Can> sure;
        int after = 0;

        /// The list of sites, on the left.
        bool sites = false;
        int firstSite = 0;
        /// The site that is to be removed: asked about first.
        MaybeText remove;
        /// What has been typed for another site. None: no keyboard.
        MaybeText typed;
        /// The site that is to be added: asked about first.
        MaybeText trust;
        /// What was wrong with it.
        MaybeText note;
        /// The question whether logs are sent.
        bool log = false;
        /// The question whether this mod updates itself.
        bool update = false;

        /// For mapFor.
        static Text For(const std::optional<Manage>& m, const std::optional<Run>& r) { return m ? std::to_string(m->after) + " " + (r ? r->id : Text()) : Text(); }
        static Text For(const Page* p) { return p ? For(p->manage, p->run) : Text(); }
        static Text For(const State* s) { return s ? For(s->manage, s->run) : Text(); }

        const Step* Last() const { return path.empty() ? nullptr : &path.back(); }
        bool operator==(const Open&) const = default;
    };

    /// Going around in the room: what each button does. The screens show `Now`; what a page holds is the session's. It all closes at once when
    /// a run of the player's own comes, and it has no say in that. It takes the Moved and Removed of `sites`, and Closing of each session.
    class Around {
    public:
        /// `watch` begins watching a match, or a map of it that is over (else null), `unwatch` ends it at once, with everything it had.
        Around(Sites& sites, std::function<void(const Text& matchId, const MatchMap* past)> watch, std::function<void()> unwatch);

        const Open& Now() const { return now; }
        std::function<void()> Changed = [] {};
        /// There is another session.
        std::function<void()> Moved = [] {};

        /// Back to the player's own match, whatever was open. Also when the room is left.
        void Close();

        // ---- pages
        void Home() { To({"home", ""}); }
        void Tournament(const Text& id) { To({"tournament", id}); }
        void Match(const Text& id) { To({"match", id}); }
        /// One step back. False when nothing was open: then the room itself is left.
        bool Back();
        /// To another part of the list: `first` is what stands at the top.
        void Scroll(int first);
        bool CanWatch() const;
        /// Whether there is anything to see of a map that is over.
        bool CanPlay(const Text& map) const;
        /// `past`: a map of this match that is over, watched in the map itself. None: what goes on now.
        void Watch(const MaybeText& past = {});
        /// It came to its end, or was left: what was open before it is open again. Only for what is watched, whatever has been opened over it.
        void Watched();
        /// Called when a page has come. What is watched may be gone, or not for this player any more: its stage does not stay either.
        void Tidy();

        // ---- organisers, and captains in their own match
        /// A map's tile: pressed again it is let go of. In a captain's own match it asks at once whether that one is picked or banned.
        void Choose(const Text& map);
        void Press(const Can& what);
        void Yes();
        void No();

        // ---- sites
        void ShowSites(bool on);
        void ScrollSites(int first);
        void Use(const Text& host);
        void AskRemove(const Text& host);
        void Remove();
        void StartTyping();
        void Type(std::string_view what);
        void Erase();
        void Typed();
        void Trust();

        // ---- the log
        /// The button among the sites: off at once, on only after the question.
        void AskLogs();
        /// The answer to it.
        void Logs(bool on);

        // ---- whether this mod updates itself: the same way
        /// None: it cannot. Set once.
        Core::Updates* Updates = nullptr;
        void AskUpdates();
        /// The newest version, this once, without being asked about always.
        void UpdateNow();
        void Update(bool on);

    private:
        void Take();
        void To(const At& at);
        /// What can be pressed now: on the page that is open, else in the player's own match. Null: nothing.
        std::shared_ptr<const Manage> Offered() const;

        Sites& sites;
        std::function<void(const Text&, const MatchMap*)> watch;
        std::function<void()> unwatch;
        Open now;
    };
}
