#pragma once
#include <filesystem>
#include <functional>
#include <set>

#include "Connection.hpp"
#include "Replays.hpp"
#include "Store.hpp"

namespace OneFifteen::Core {
    /// What the session needs of the game. Everything here happens on the game's own thread.
    struct IGame {
        virtual ~IGame() = default;
        /// In the menu, nothing else going on: a song can be started.
        virtual bool CanEnter() = 0;
        /// In a song that is not ours: nothing is to be loaded or sent meanwhile.
        virtual bool InOtherSong() = 0;
        /// Gets the map if it is missing, checks it is the right one and loads it. `done` without words when it is in memory, else why not.
        virtual void Load(const Run& run, std::function<void(int)> percent, std::function<void(MaybeText)> done) = 0;
        /// Goes into the song and holds it before the first note, then calls Session::Ready.
        virtual void Enter(const Run& run) = 0;
        /// The held song begins at this moment (Clock::Local). Said once per song.
        virtual void BeginAt(double local) = 0;
        /// Back to the menu: an organiser stopped it, or it was still held and there is nothing to wait for.
        virtual void Leave() = 0;
    };

    /// Decides what the game does. Every decision follows from the newest state the server sent and from what the game is doing; no
    /// earlier message matters. Once a song has begun the only thing that ends it is its run being stopped by an organiser.
    /// Call it from the game's thread only.
    class Session {
    public:
        struct Setup {
            std::filesystem::path dir;
            std::string server;
            Mod mod;
            std::vector<int> waits = {1000, 2000, 4000, 5000}, replayWaits = {5000, 15000, 60000, 300000};
            /// Held without a connection for this long: back to the room.
            double heldAloneMs = 60000;
        };
        Session(IGame& game, const Setup& setup);
        ~Session();

        /// The game's own account, for organisers to see. Never used to tell who someone is.
        void SetAccount(Account a);
        std::optional<Account> GameAccount() const;
        void Start() { connection.Start(); }
        void Stop();
        /// Every frame.
        void Tick();

        // ---- from the screens
        void Take() { connection.Say(Write("take").Done()); }
        void Unlink() { connection.Say(Write("unlink").Done()); }
        /// The player wants out of the held song. Once it has begun there is no way out but the end, or an organiser.
        void StepOut();
        /// The game is in place but has no sound to play: out again, and not in by itself.
        void NoSound();
        void StepIn();

        // ---- for the screens
        const std::shared_ptr<const Core::State>& State() const { return state; }
        bool Connected() const { return connection.Open(); }
        bool Linked() const { return !store.Key().empty(); }
        /// Shown while this game is not linked. Empty: none yet.
        const Text& Code() const { return code; }
        /// Someone typed the code, and an organiser has to say who they are.
        const MaybeText& AskedBy() const { return askedBy; }
        /// Set when this mod is too old: nothing else works then.
        const MaybeText& TooOld() const { return tooOld; }
        /// In a song of ours, from going in to coming out.
        bool InSong() const { return song != Song::None; }
        bool Held() const { return song == Song::Held; }
        /// The player left the held song by themselves: the room offers the way back in.
        bool SteppedOut() const { return !steppedOut.empty() && state && state->run && state->run->id == steppedOut; }
        std::function<void()> Changed = [] {};
        /// For tests: every message as it is acted on.
        std::function<void(const ServerMessage&)> Heard;

        // ---- from the song
        /// The game stands before the first note.
        void Ready();
        /// The song has begun. Everything of `begin` but the run and the time is the game's to say.
        void Began(Begin begin);
        void Say(const Live& live);
        /// The song that had begun is over, however it ended. The way back to the menu may still take a while.
        void Finished(Result r);
        /// Back in the menu. Without Finished before it the song never began.
        void Ended();
        Recorder& Record() { return recorder; }

        Core::Clock clock;
        Store& Disk() { return store; }
        Connection& Line() { return connection; }
        const Mod& Us() const { return mod; }

    private:
        enum class Song { None, Entering, Held, Beginning, Playing, Over };
        Text HelloNow();
        void Opened();
        void Hear(const ServerMessage& m);
        void AskForCode();
        void Tell(const Text& runId, const char* what, const MaybeText& error = {}, std::optional<int> percent = {});
        void Act();
        void StartLoading(const Run& run);
        void SetForHello(const Text& runId);
        void SetLeft(const Text& runId);
        void Out();

        IGame& game;
        Mod mod;
        Worker worker;
        Store store;
        Picture picture;
        Connection connection;
        Replays replays;
        Recorder recorder;

        // the connection's thread reads these
        mutable std::mutex gate;
        std::optional<Account> account;
        Text runForHello;
        /// The run whose held song was left, until the server is known to have heard it. It may still count this game as ready there.
        Text leftRun;
        bool fresh = true;

        std::shared_ptr<const Core::State> state;
        Song song = Song::None;
        Run songRun;
        Text loading, loaded, failedRun, failedWhy, said, linkId, linkSecret, code;
        MaybeText askedBy, tooOld;
        Text steppedOut;
        bool stopping = false, stoppedByOrganiser = false;
        double retryAt = 0, lookAgain = 0, heldAlone = 0, heldAloneMs;
        int64_t startedAt = 0;
        std::set<Text> over;
    };

    /// A random id, as a result needs one.
    Text NewId();
}
