#include "Session.hpp"

#include <cstdio>
#include <random>

#include "Log.hpp"

namespace OneFifteen::Core {
    Text NewId() {
        std::random_device r;
        uint32_t n[4] = {r(), r(), r(), r()};
        n[1] = (n[1] & 0xffff0fff) | 0x4000;
        n[2] = (n[2] & 0x3fffffff) | 0x80000000;
        char id[37];
        std::snprintf(id, sizeof id, "%08x-%04x-%04x-%04x-%04x%08x", n[0], n[1] >> 16, n[1] & 0xffff, n[2] >> 16, n[2] & 0xffff, n[3]);
        return id;
    }

    Session::Session(IGame& game, const Setup& s)
        : game(game), mod(s.mod), store(s.dir, worker),
          connection(s.server, [this] { return store.Key(); }, [this] { return HelloNow(); }, clock, picture, s.waits),
          replays(s.dir, s.server, store, s.replayWaits),
          recorder(worker, picture, clock, [this] { connection.Wake(); }, [this](const Text& run, Net::Bytes file) { replays.Save(run, file); }),
          heldAloneMs(s.heldAloneMs) {}

    // the worker may still be writing for the others: it has to be done before they go
    Session::~Session() { Stop(); }
    void Session::Stop() {
        connection.Stop();
        worker.Finish(3000);
    }

    void Session::SetAccount(Account a) { std::lock_guard lock(gate); account = std::move(a); }
    std::optional<Account> Session::GameAccount() const { std::lock_guard lock(gate); return account; }
    void Session::SetForHello(const Text& runId) { std::lock_guard lock(gate); runForHello = runId; }
    void Session::SetLeft(const Text& runId) { std::lock_guard lock(gate); leftRun = runId; }

    // on the connection's thread
    Text Session::HelloNow() {
        std::vector<Text> unsent;
        for (auto& r : store.Unsent()) if (unsent.size() < 50) unsent.push_back(r.runId);
        std::lock_guard lock(gate);
        auto first = fresh;
        fresh = false;
        return Hello(mod, account, first, runForHello == leftRun ? Text() : runForHello, unsent);
    }

    // ------------------------------------------------------------ every frame

    void Session::Tick() {
        auto changed = false;
        Connection::Heard h;
        while (connection.TryHear(h)) {
            changed = true;
            if (h.opened) Opened();
            else if (!h.closed) {
                Hear(h.message);
                if (Heard) Heard(h.message);
            }
        }
        // waiting for the menu to come free, or for another try at a map
        auto now = Clock::Local();
        if (changed || (state && state->run && !InSong() && now >= lookAgain)) {
            lookAgain = now + 100;
            Act();
        }
        if (changed) Changed();

        if (song != Song::Held || Connected()) heldAlone = now;
        else if (now - heldAlone > heldAloneMs) Out();
        replays.Quiet(InSong() || !loading.empty() || !loaded.empty() || game.InOtherSong());
    }

    void Session::Out() {
        if (stopping) return;
        stopping = true;
        // said now: the way back to the menu takes a while, and nobody may be started without them meanwhile
        if (song != Song::Playing) {
            SetLeft(songRun.id);
            Tell(songRun.id, "left");
        }
        game.Leave();
    }

    void Session::StepOut() {
        if (song != Song::Held) return;
        steppedOut = songRun.id;
        Out();
    }

    void Session::NoSound() {
        if (song != Song::Entering) return;
        steppedOut = songRun.id;
        Out();
    }

    void Session::StepIn() {
        steppedOut.clear();
        Act();
        Changed();
    }

    void Session::Opened() {
        said.clear();
        for (auto& r : store.Unsent()) connection.Say(r.Json());
        replays.Poke();
    }

    void Session::Hear(const ServerMessage& m) {
        if (m.type == "state") {
            state = m.state;
            if (!leftRun.empty() && state->run && state->run->id == leftRun)
                for (auto& p : state->run->players)
                    if (p.id == state->you.id && p.state != "entering" && p.state != "ready") { SetLeft(""); break; }
        } else if (m.type == "welcome") {
            if (!m.linked && !Linked()) AskForCode();
            // the key works: only now is the code done with. A key the server made anew meanwhile is asked for again
            if (m.linked) linkId.clear();
        } else if (m.type == "update") {
            tooOld = m.message.value_or("One Fifteen is too old for this tournament.");
            connection.Stop();
        } else if (m.type == "link.code") {
            linkId = m.linkId.value_or("");
            linkSecret = m.secret.value_or("");
            code = m.code.value_or("");
            askedBy.reset();
        } else if (m.type == "link.asked") askedBy = m.by;
        else if (m.type == "link.expired") {
            linkId.clear();
            AskForCode();
        } else if (m.type == "linked") {
            code.clear();
            askedBy.reset();
            store.SaveKey(m.key.value_or(""));
            connection.Again();
        } else if (m.type == "unlinked") {
            // a song that is on is left alone; its result waits on disk for the next key
            store.SaveKey("");
            state = nullptr;
            AskForCode();
        } else if (m.type == "ack") {
            store.Confirmed(m.id.value_or(""));
            if (!m.counted) Log::Info("A result was not counted: " + m.reason.value_or(""));
            replays.Poke();
        } else if (m.type == "error") Log::Warn("The server said: " + m.message.value_or(""));
    }

    void Session::AskForCode() {
        code.clear();
        askedBy.reset();
        connection.Say(linkId.empty() ? Write("link.new").Done() : Write("link.resume").Put("linkId", linkId).Put("secret", linkSecret).Done());
    }

    void Session::Tell(const Text& runId, const char* what, const MaybeText& error, std::optional<int> percent) {
        auto now = runId + what + error.value_or("") + (percent ? std::to_string(*percent) : "");
        if (said == now) return;
        if (connection.Say(Progress(runId, what, error, percent))) said = now;
    }

    // ------------------------------------------------------------ what the game does

    void Session::Act() {
        auto run = state && state->run ? &*state->run : nullptr;

        if (InSong()) {
            if (song == Song::Over || (song == Song::Entering && !stopping)) return;
            if (state && state->Stopped(songRun.id)) {
                stoppedByOrganiser = true;
                return Out();
            }
            if (stopping) {
                // on the way out: a start that comes now is not taken up
                if (song != Song::Playing) Tell(songRun.id, "left");
                return;
            }
            // in a song nothing else the server says matters, except when it begins
            auto ours = run && run->id == songRun.id && run->mine;
            // held for something that is gone: unlinked, over, or another map's turn
            if (song == Song::Held && !ours) return Out();
            if (!ours) return;
            if (song == Song::Playing) Tell(run->id, "playing");
            else if (song == Song::Held) {
                Tell(run->id, "ready");
                if (run->startAt) {
                    song = Song::Beginning;
                    // taken over once: whatever the clocks learn later does not move it
                    game.BeginAt(clock.ToLocal(*run->startAt));
                }
            }
            return;
        }
        if (!state) return;

        if (!run || !run->mine || !state->active || over.count(run->id)) {
            // a map nobody plays now is let go of; one that is still wanted elsewhere stays
            if (!loaded.empty() && (!run || loaded != run->id)) { loaded.clear(); SetForHello(""); }
            return;
        }

        if (loaded != run->id) {
            if (loading == run->id) return;
            if (game.InOtherSong()) return Tell(run->id, "failed", "In another song.");
            if (!game.CanEnter()) return;
            if (failedRun == run->id) {
                Tell(run->id, "failed", failedWhy);
                if (Clock::Local() < retryAt) return;
            }
            return StartLoading(*run);
        }
        if (!run->enter || SteppedOut()) return Tell(run->id, "loaded");
        // without a connection nobody could tell the song to begin
        if (!game.CanEnter() || !Connected()) return;
        songRun = *run;
        song = Song::Entering;
        stopping = stoppedByOrganiser = false;
        Tell(run->id, "entering");
        game.Enter(songRun);
    }

    void Session::StartLoading(const Run& run) {
        auto id = loading = run.id;
        loaded.clear();
        failedRun.clear();
        SetForHello("");
        Tell(id, "loading");
        game.Load(run,
            [this, id](int percent) { if (loading == id) Tell(id, "downloading", {}, percent); },
            [this, id](MaybeText error) {
                if (loading != id) return;
                loading.clear();
                if (!error) {
                    loaded = id;
                    SetForHello(id);
                    Tell(id, "loaded");
                } else {
                    Log::Warn("The map did not load: " + *error);
                    failedRun = id;
                    failedWhy = *error;
                    retryAt = Clock::Local() + 5000;
                    Tell(id, "failed", error);
                }
                Act();
                Changed();
            });
    }

    void Session::Ready() {
        if (song != Song::Entering) return;
        song = Song::Held;
        SetLeft("");
        Act();
        Changed();
    }

    void Session::Began(Begin begin) {
        if (!InSong()) return;
        song = Song::Playing;
        startedAt = clock.Server();
        begin.runId = songRun.id;
        begin.mod = mod;
        begin.hash = songRun.hash;
        begin.difficulty = songRun.difficulty;
        begin.mode = songRun.mode;
        begin.startedAt = startedAt;
        // before "playing" goes out: the server answers that by asking for the picture
        recorder.Start(std::move(begin));
        Tell(songRun.id, "playing");
    }

    void Session::Say(const Live& live) { if (song == Song::Playing) connection.Say(songRun.id, live); }

    void Session::Finished(Result r) {
        if (song != Song::Playing) return;
        song = Song::Over;
        over.insert(songRun.id);
        r.id = NewId();
        r.runId = songRun.id;
        if (r.hash.empty()) r.hash = songRun.hash;
        if (stoppedByOrganiser) r.end = "stopped";
        r.startedAt = startedAt;
        r.endedAt = clock.Server();
        SetForHello("");
        // the result is on the disk first: a replay is only sent once its result was confirmed
        store.Add(r, [this, json = r.Json()] { connection.Say(json); });
        recorder.Stop({.end = r.end, .shownScore = r.shownScore, .failed = r.failed, .songTime = static_cast<float>(r.songTime)});
    }

    void Session::Ended() {
        if (!InSong()) return;
        auto run = songRun.id;
        if (song != Song::Over) {
            // still wanted, unless it was stopped. The map is loaded afresh.
            if (stoppedByOrganiser || song == Song::Playing) over.insert(run);
            Tell(run, "left");
        }
        recorder.Drop();
        song = Song::None;
        stopping = stoppedByOrganiser = false;
        loaded.clear();
        SetForHello("");
        Act();
        Changed();
    }
}
