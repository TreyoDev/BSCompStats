#pragma once
#include <algorithm>
#include <cmath>
#include <span>

#include "Watch.hpp"

namespace OneFifteen::Core {
    /// What a map is decided on, as in PROTOCOL.md, "Who leads": scores added up, or match points, where every player's accuracy goes through a curve before a
    /// team's are averaged. The team with more score can then be the one behind. As it is made: for an older server, which does not say.
    class Deciding {
        double padding = 1, slope = 0, none = 0, scale = 0;
        double Curve(double accuracy) const { return 1 / (1 + padding - accuracy) + slope * accuracy; }

    public:
        bool points = false;
        /// A failed run counts in full.
        bool doubleFails = false;
        Deciding() = default;
        Deciding(const Match& match, const Text& mapId);
        /// Match points for an accuracy from 0 to 1.
        double Worth(double accuracy) const { return scale * (Curve(std::clamp(accuracy, 0.0, 1.0)) - none); }
    };

    /// Who is where, and which team leads: always of one moment of the song, the same for everybody. As in pc/Core/Beside.cs.
    namespace Standing {
        /// What counts: No Fail halves the whole score once it was needed, unless the match counts it in full.
        inline int Score(const WatchPlayer& p, const Deciding& by) { return p.failed && !by.doubleFails ? p.score / 2 : p.score; }
        /// 1 is the best, and the same score is the same place. 0: nothing of theirs yet, nobody to be compared with, or nobody has hit anything.
        int Rank(std::span<const WatchPlayer> all, size_t i, const Deciding& by);
        /// "1st". Nothing for 0.
        Text Place(int rank);
        /// By how much the first team is ahead (less than 0: the second): score, or hundredths of a match point, and then never 0 unless they are level.
        /// None while somebody of either is not known.
        std::optional<int> Lead(std::span<const WatchPlayer> all, const Text& first, const Text& second, const Deciding& by);
        /// "1,234,567"
        Text Points(int n);
        /// A lead in words, whoever has it: "12,345", or "0.60 pts".
        Text Ahead(int lead, const Deciding& by);
    }

    /// Lets go of the others when the headset does not keep up: for two seconds in a row less than 85 of 100 frames came. Not in the first seconds, where
    /// the game itself is uneven.
    class Guard {
        static constexpr double Begins = 6000, Window = 1000, Least = 0.85;
        double rate, all = 0, now = 0, got = 0;
        int frames = 0, slow = 0;

    public:
        /// `rate`: of the headset, in a second. 0: not known, and then nothing is ever let go of.
        explicit Guard(double rate = 0) : rate(rate) {}
        /// Every frame, how long it took. True: enough.
        bool Slow(double ms);
        double Rate() const { return rate; }
        /// Frames a second in the last window.
        double Got() const { return got; }
    };

    /// What draws the others. The lanes are those of Beside::Spots, in that order.
    struct IBeside {
        virtual ~IBeside() = default;
        /// All of it, but so small and far away that nobody sees it; or as it is.
        virtual void Small(bool on) = 0;
        /// A new picture: every lane but the player's own comes after this. Then Drawn.
        virtual void Fresh() = 0;
        /// Null: nothing of theirs to be seen. Only good for this call.
        virtual void Lane(size_t i, const Timeline* line, double t) = 0;
        /// The picture as it is now, or once more the last one.
        virtual void Drawn() = 0;
        /// How one stands. `rank` 0: not known.
        virtual void Say(size_t i, int rank, const WatchPlayer& p) = 0;
        virtual void Lead(std::optional<int> by) = 0;
        /// Nothing of it any more until the song is over. What can wait until then does.
        virtual void Hide() = 0;
    };

    /// Which moment to show when only the scores are: the newest that everybody's are known of. Every game tells its own at the same moments of the song, ten in
    /// a second, so nobody's are ever set against another moment of somebody else's. Who is further behind than Patience is not waited for, and comes back once
    /// they have caught up. It never goes back.
    class Together {
        int at = -1;

    public:
        static constexpr int PerSecond = 10;
        static constexpr double Patience = 1.5;
        /// The moment a song time belongs to.
        static int Slot(double time) { return static_cast<int>(std::floor(time * PerSecond + 1e-6)); }
        /// The end of a moment: what was told last before this is of it.
        static double End(int slot) { return (slot + 1 - 1e-5) / PerSecond; }
        /// -1: none yet.
        int At() const { return at; }
        /// With the player's own newest and that of each other who still plays (NaN: nothing yet, or they do not play). True: it has gone on.
        bool Step(double own, std::span<const double> others);
        /// Whether theirs of this moment are known. Who does not play any more stands where they ended.
        bool Has(double newest, bool playing) const { return !std::isnan(newest) && (!playing || Slot(newest) >= at); }
    };

    /// For the log: how long after the player's own game knew a moment everybody's scores of it were shown.
    class Late {
        std::array<double, 64> known{};
        std::array<int, 64> of;
        std::array<int, 200> tens{};
        int n = 0;

    public:
        Late() { of.fill(-1); }
        void Known(int slot, double ms);
        void Showed(int slot, double ms);
        Text Tell() const;
    };

    /// The others of the player's own run beside them while they play. Their scores unless the player wants more or nothing. The song knows nothing of it: it is made before
    /// the first moment, everything that comes is read on another thread, which is never waited for, and when it is lost the song is as without it.
    /// For the game's thread. Nothing is made in its frames once it is rehearsed.
    class Beside {
    public:
        /// Cuts are known once the swing is over, and blocks have to be known while they still come.
        static constexpr double Behind = 2;
        static constexpr int Rehearsed = 60;

        /// What a player has asked for. Scores: only how everybody stands, over the player's own lane, and nothing else is drawn.
        enum class Shown { Off, Lanes, Scores };
        /// What the button does: from the least to the most, and around.
        static Shown Next(Shown s);
        static Text Word(Shown s);
        /// The scores until something else is asked for.
        static Shown Of(const Text& word);

        /// One lane: whose, and how many lanes from the player's own. Left is less than 0.
        struct Spot { RunPlayer who; int at = 0; };
        /// The player's own team on their left and the other on their right, so nobody is further away than needed. The player themselves is at 0.
        static std::vector<Spot> Spots(const std::vector<RunPlayer>& run, const Text& you);

        /// Two seconds of nobody, with everything in them that a song can have. Shown once before the player is ready: whatever is slow the first time
        /// (the game's shaders, letters, code that runs for the first time) has then been slow before the song and not in it.
        static Timeline Rehearsal();

        /// Connects at once. `what`: not Off. `run`: whose others they are. `teams`: the two of the match, for who leads. `by`: in what.
        Beside(Shown what, std::vector<Spot> spots, Text run, std::pair<Text, Text> teams, const Deciding& by, const Text& server, const Text& key, const Text& matchId, std::vector<int> waits = {1000, 2000, 4000, 5000});
        /// Nothing is waited for here either.
        ~Beside();

        bool Rehearsing() const { return drawn < Rehearsed; }
        /// Time is up: the rest of it is left out.
        void EnoughRehearsed() { if (Rehearsing()) drawn = Rehearsed - 1; }
        /// The song begins: from here the frames are looked at. `hz`: the headset's rate, 0 when it does not say: then it is what came while the song was held.
        void Began(double hz);
        /// At every moment of Together, from the song.
        void Mine(double time, int score, int most, int misses, bool failed);
        /// Every frame. `now`: Clock::Local. `ms`: how long the last one took.
        void Frame(double now, double ms, IBeside& to);
        /// It was too much for this headset, and is over for this song.
        bool LetGo() const { return !watch; }

    private:
        void Rehearse(IBeside& to);
        void Scores(double now, IBeside& to);
        /// All numbers of one moment. Those of who is not known then are waited for.
        void Take(const std::optional<double>& t, const std::function<const Timeline*(size_t)>& line);
        void Say(size_t i, IBeside& to);

        const bool scores;
        std::vector<Spot> spots;
        Text run;
        std::pair<Text, Text> teams;
        const Deciding by;
        std::vector<WatchPlayer> then;
        size_t me = 0;
        std::unique_ptr<Watch> watch;
        Timeline rehearsal;
        Past past;
        Together together;
        Late late;
        std::vector<double> newest;
        std::vector<char> playing;
        Guard guard;
        /// How long the last frames before the song took, when there was little to draw.
        std::array<float, 64> held{};
        size_t heldCount = 0;
        bool begun = false;
        int drawn = 0;
        // with lanes one sign at a time: writing all of them anew in one frame is long enough to be felt
        size_t turn = 0;
        double sayAt = 0;
    };
}
