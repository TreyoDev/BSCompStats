#pragma once
#include "Watch.hpp"

namespace OneFifteen::Core {
    /// Who is where, and which team leads: always of one moment of the song, the same for everybody. As in pc/Core/Beside.cs.
    namespace Standing {
        /// What counts: No Fail halves the whole score once it was needed.
        inline int Score(const WatchPlayer& p) { return p.failed ? p.score / 2 : p.score; }
        /// 1 is the best, and the same score is the same place. 0: nothing of theirs yet, nobody to be compared with, or nobody has hit anything.
        int Rank(std::span<const WatchPlayer> all, size_t i);
        /// "1st". Nothing for 0.
        Text Place(int rank);
        /// By how much the first team is ahead (less than 0: the second). None while somebody of either is not known.
        std::optional<int> Lead(std::span<const WatchPlayer> all, const Text& first, const Text& second);
        /// "1,234,567"
        Text Points(int n);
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

    /// The others of the player's own run beside them while they play. Off until the player turns it on. The song knows nothing of it: it is made before
    /// the first moment, everything that comes is read on another thread, which is never waited for, and when it is lost the song is as without it.
    /// For the game's thread. Nothing is made in its frames once it is rehearsed.
    class Beside {
    public:
        /// Cuts are known once the swing is over, and blocks have to be known while they still come.
        static constexpr double Behind = 2;
        static constexpr int Rehearsed = 60;

        /// One lane: whose, and how many lanes from the player's own. Left is less than 0.
        struct Spot { RunPlayer who; int at = 0; };
        /// The player's own team on their left and the other on their right, so nobody is further away than needed. The player themselves is at 0.
        static std::vector<Spot> Spots(const std::vector<RunPlayer>& run, const Text& you);

        /// The player's own numbers so far, for the moment the others are at. Room for them is made before the song.
        class Past {
            struct One { double time = 0; int score = 0, most = 0, misses = 0; bool failed = false; };
            std::vector<One> all = std::vector<One>(4096);
            size_t n = 0;

        public:
            void Add(double time, int score, int most, int misses, bool failed) { all[n++ % all.size()] = {time, score, most, misses, failed}; }
            void Clear() { n = 0; }
            /// The last known at that moment. False: it is before all of them.
            bool At(double time, WatchPlayer& to) const;
        };

        /// Two seconds of nobody, with everything in them that a song can have. Shown once before the player is ready: whatever is slow the first time
        /// (the game's shaders, letters, code that runs for the first time) has then been slow before the song and not in it.
        static Timeline Rehearsal();

        /// Connects at once. `run`: whose others they are. `teams`: the two of the match, for who leads.
        Beside(std::vector<Spot> spots, Text run, std::pair<Text, Text> teams, const Text& server, const Text& key, const Text& matchId, std::vector<int> waits = {1000, 2000, 4000, 5000});
        /// Nothing is waited for here either.
        ~Beside() = default;

        bool Rehearsing() const { return shown < Rehearsed; }
        /// Time is up: the rest of it is left out.
        void EnoughRehearsed() { if (Rehearsing()) shown = Rehearsed - 1; }
        /// The song begins: from here the frames are looked at. `hz`: the headset's rate, 0 when it does not say: then it is what came while the song was held.
        void Began(double hz);
        /// Four times a second, from the song.
        void Mine(double time, int score, int most, int misses, bool failed) { past.Add(time, score, most, misses, failed); }
        /// Every frame. `now`: Clock::Local. `ms`: how long the last one took.
        void Frame(double now, double ms, IBeside& to);
        /// It was too much for this headset, and is over for this song.
        bool LetGo() const { return !watch; }

    private:
        void Rehearse(IBeside& to);
        /// All numbers of one moment. Those of who is not known then are waited for.
        void Take(const std::optional<double>& t, const std::function<const Timeline*(size_t)>& line);
        void Say(size_t i, IBeside& to);

        std::vector<Spot> spots;
        Text run;
        std::pair<Text, Text> teams;
        std::vector<WatchPlayer> then;
        size_t me = 0;
        std::unique_ptr<Watch> watch;
        Timeline rehearsal;
        Past past;
        Guard guard;
        /// How long the last frames before the song took, when there was little to draw.
        std::array<float, 64> held{};
        size_t heldCount = 0;
        bool begun = false;
        int shown = 0;
        // one sign at a time: writing all of them anew in one frame is long enough to be felt
        size_t turn = 0;
        double sayAt = 0;
    };
}
