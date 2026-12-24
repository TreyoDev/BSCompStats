#include "Session.hpp"

#include <algorithm>
#include <cctype>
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
        : game(game), mod(s.mod), server(s.server), store(s.dir, worker),
          connection(s.server, [this] { return store.Key(); }, [this] { return HelloNow(); }, clock, picture, s.waits),
          replays(s.dir, s.server, store, s.replayWaits),
          logs(s.dir, s.server, [this] { return store.Key(); }, s.mod, s.log, s.folder, s.logTimes),
          recorder(worker, picture, clock, [this] { connection.Wake(); }, [this](const Text& run, Net::Bytes file) { replays.Save(run, file); }),
          heldAloneMs(s.heldAloneMs), actMs(s.actMs) {}

    // the worker may still be writing for the others: it has to be done before they go
    Session::~Session() { Stop(); }
    static bool Fit(const Run& r) {
        auto of = [](const Text& s, auto good) { return !s.empty() && std::all_of(s.begin(), s.end(), [&](unsigned char c) { return c < 128 && good(c); }); };
        return r.id.size() <= 64 && of(r.id, [](int c) { return std::isalnum(c) || c == '_' || c == '-'; }) && r.hash.size() == 40 && of(r.hash, [](int c) { return std::isxdigit(c); });
    }

    void Session::Leave() {
        Close();
        alive = nullptr;
        connection.Stop();
        replays.Quiet(true);
        logs.Quiet(true);
    }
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

    void Session::Take() { Log::Info("Pressed: use this game"); connection.Say(Write("take").Done()); }
    void Session::Unlink() { Log::Info("Pressed: unlink"); connection.Say(Write("unlink").Done()); }
    bool Session::ReadyUp(bool on) {
        if (!OwnRun() || state->run->phase != "loading" || loaded != state->run->id || !state->active || !Can("ready")) return false;
        Log::Info(on ? "Pressed: ready" : "Pressed: not ready");
        connection.Say(Core::ReadyUp(state->run->id, on));
        return true;
    }

    MaybeText Session::Logs() const {
        if (!MayLog()) return {};
        auto said = logs.Said();
        return said == Core::Logs::Answer::On ? "on" : said == Core::Logs::Answer::Off ? "off" : "ask";
    }
    void Session::SendLogs(bool on) {
        if (!MayLog()) return;
        Log::Info(on ? "Logs are sent to this site from now on" : "Logs are not sent to this site");
        logs.Say(on);
    }

    // ------------------------------------------------------------ every frame

    void Session::Tick() {
        if (!alive) return;
        auto changed = false;
        if (auto other = game.InOtherSong(); other != inOther) {
            inOther = other;
            if (other) { Close(); changed = true; }
        }
        if (Acting() && Clock::Local() - actedAt > (acted ? PageComesMs : actMs)) {
            acting.clear();
            if (!acted) actError = "No answer";
            changed = true;
        }
        Connection::Heard h;
        while (connection.TryHear(h)) {
            changed = true;
            if (h.opened) Opened();
            else if (h.closed) { if (Acting()) { acting.clear(); if (!acted) actError = "Connection lost"; } }
            else {
                Hear(h.message);
                if (Heard) Heard(h.message);
            }
        }
        // waiting for the menu to come free, or for another try at a map
        auto now = Clock::Local();
        if (changed || (state && state->run && !InSong() && now >= lookAgain)) {
            lookAgain = now + 100;
            Decide();
        }
        if (changed) Changed();

        if (song != Song::Held || Connected()) heldAlone = now;
        else if (now - heldAlone > heldAloneMs && !stopping) { Log::Warn("Held without a connection for too long"); Out(); }
        auto song = InSong() || !loading.empty() || !loaded.empty() || game.InOtherSong();
        replays.Quiet(song);
        // (nor when it is not quite there yet: what is on its way would only be broken off)
        logs.Quiet(song || OwnRun());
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
        Log::Info("The player left the held song");
        steppedOut = songRun.id;
        Out();
    }

    void Session::NoSound() {
        if (song != Song::Entering) return;
        Log::Warn("The song has no sound: out again");
        steppedOut = songRun.id;
        Out();
    }

    void Session::StepIn() {
        Log::Info("Pressed: go in");
        steppedOut.clear();
        Decide();
        Changed();
    }

    void Session::Opened() {
        said.clear();
        for (auto& r : store.Unsent()) connection.Say(r.Json());
        replays.Poke();
    }

    void Session::Hear(const ServerMessage& m) {
        if (m.type == "state") {
            // a captain's press shows in their own match. And what was wrong with one is no longer so once the step is another
            if (!at) {
                auto after = [](auto& s) { return s && s->manage ? std::optional(s->manage->after) : std::nullopt; };
                if (acted) acting.clear();
                if (after(m.state) != after(state)) actError.reset();
            }
            state = m.state;
            // both become names of files, and not every site is ours
            if (state->run && !Fit(*state->run)) {
                Log::Warn("A run without a proper id or map is left alone");
                auto without = std::make_shared<Core::State>(*state);
                without->run.reset();
                state = without;
            }
            if (state->you.id != sender) logs.Who(sender = state->you.id);
            // (a song that is on has no use for it)
            if (song != Song::Beginning && song != Song::Playing) Note();
            // once, when it comes: then nothing can be opened until it is over
            auto own = OwnRun() ? state->run->id : Text();
            if (own.empty() || !game.InOtherSong()) {
                if (!own.empty() && own != closedFor) Close();
                closedFor = own;
            }
            if (!leftRun.empty() && state->run && state->run->id == leftRun)
                for (auto& p : state->run->players)
                    if (p.id == state->you.id && p.state != "entering" && p.state != "ready") { SetLeft(""); break; }
        } else if (m.type == "welcome") {
            Text can;
            if (m.site) for (auto& c : m.site->can) can += (can.empty() ? "" : " ") + c;
            Log::Info(Text("Welcome: ") + (m.linked ? "linked" : "not linked") + (m.site ? ", site " + m.site->name + " [" + can + "]" : ", an older site"));
            if (!m.linked && !Linked()) AskForCode();
            // the key works: only now is the code done with. A key the server made anew meanwhile is asked for again
            if (m.linked) linkId.clear();
            site = m.site;
            logs.Takes(MayLog());
            // the server has forgotten what was open
            if (at && !(m.linked && Can("look"))) Close();
            else if (at) connection.Say(Core::Look(at));
        } else if (m.type == "update") {
            tooOld = m.message.value_or("One Fifteen is too old for this tournament.");
            Log::Warn("This mod is too old: " + *tooOld);
            // else Back would first go through pages that nobody sees
            Close();
            connection.Stop();
        } else if (m.type == "link.code") {
            Log::Info("A code to link with is shown");
            linkId = m.linkId.value_or("");
            linkSecret = m.secret.value_or("");
            code = m.code.value_or("");
            askedBy.reset();
        } else if (m.type == "link.asked") {
            Log::Info("The code was typed; an organiser has to say who it is");
            askedBy = m.by;
        } else if (m.type == "link.expired") {
            Log::Info("The code ran out");
            linkId.clear();
            AskForCode();
        } else if (m.type == "linked") {
            Log::Info("Linked");
            code.clear();
            askedBy.reset();
            store.SaveKey(m.key.value_or(""));
            connection.Again();
        } else if (m.type == "unlinked") {
            Log::Warn("Unlinked");
            // a song that is on is left alone; its result waits on disk for the next key
            store.SaveKey("");
            logs.Forget();
            sender.clear();
            state = nullptr;
            Close();
            AskForCode();
        } else if (m.type == "ack") {
            store.Confirmed(m.id.value_or(""));
            Log::Info(m.counted ? "The result " + m.id.value_or("") + " arrived and counts" : "The result " + m.id.value_or("") + " was not counted: " + m.reason.value_or(""));
            replays.Poke();
            logs.Poke();
        } else if (m.type == "page") {
            // one for what was open before is of no use to anyone
            if (at && m.page && m.page->at == *at) {
                page = m.page;
                if (acted) acting.clear();
            }
        } else if (m.type == "done") {
            if (!Acting() || acted || m.id != acting) return;
            if (m.ok) { acted = true; actedAt = Clock::Local(); }
            else { acting.clear(); actError = m.error.value_or("Not done"); }
            Log::Info(m.ok ? "Done" : "Not done: " + actError.value_or(""));
            if (Done) Done(m.ok, actError);
        } else if (m.type == "error") Log::Warn("The server said: " + m.message.value_or(""));
    }

    /// For the log: whose game this is and what the run is at, when it has changed. The first line is read again: by LogFile::Whose, and on the
    /// server for the matches.
    void Session::Note() {
        auto& s = *state;
        auto who = "This is " + s.you.name + " (" + s.you.id + "), match" + (s.match ? " " + s.match->id : Text()) + (s.active ? "" : ", another game is in use");
        if (who != noted) Log::Info(noted = who);
        Text what = "No run";
        if (auto& r = s.run) {
            what = "Run " + r->id + ": " + r->phase + (r->enter ? ", go in" : "") + (r->mine ? "" : ", not ours") + ", map " + r->hash + " " + r->mode + " " + r->difficulty;
            for (auto& p : r->players) what += ", " + p.id + " " + p.state;
            if (r->startAt) what += ", begins at " + std::to_string(*r->startAt);
        }
        if (what != notedRun) Log::Info(notedRun = what);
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

    // ------------------------------------------------------------ looking around

    bool Session::Look(const std::optional<At>& what) {
        if (what && (!alive || !Linked() || !Can("look") || Busy() || game.InOtherSong())) return false;
        if (at == what) return true;
        at = what;
        page = nullptr;
        acting.clear();
        actError.reset();
        connection.Looking = at.has_value();
        Log::Info(at ? "Page: " + at->page + (at->id.empty() ? "" : " " + at->id) : "Pages closed");
        connection.Say(Core::Look(at));
        return true;
    }

    bool Session::Act(const Core::Manage& on, const Core::Can& what) {
        const Core::Match* match = nullptr;
        const std::optional<Core::Manage>* offered = nullptr;
        if (!at) { if (state && state->match) { match = &*state->match; offered = &state->manage; } }
        else if (page && page->match && *at == At{"match", page->match->id}) { match = &*page->match; offered = &page->manage; }
        if (Acting() || !match || *offered != on || std::find(on.can.begin(), on.can.end(), what) == on.can.end() || !Can("manage")) return false;
        auto id = NewId();
        actError.reset();
        Log::Info("Pressed: " + what.action + " " + what.mapId.value_or(what.runId.value_or("")) + " in match " + match->id);
        if (connection.Say(Core::Act(id, match->id, what, on.after))) {
            acting = id;
            actedAt = Clock::Local();
            acted = false;
        } else actError = "No connection";
        Changed();
        return Acting();
    }

    /// Everything that is open besides the player's own match goes, and does not come back by itself.
    void Session::Close() {
        // nothing is open in a song of ours, and letting go of pictures is not for a moment in it
        if (InSong()) return;
        // a fault there must not reach what we do about a run
        try {
            Look({});
            if (Closing) Closing();
        } catch (const std::exception& e) { Log::Warn("Not everything was closed: " + Text(e.what())); }
    }

    // ------------------------------------------------------------ what the game does

    void Session::Decide() {
        auto run = state && state->run ? &*state->run : nullptr;

        if (InSong()) {
            if (song == Song::Over || (song == Song::Entering && !stopping)) return;
            if (state && state->Stopped(songRun.id)) {
                if (!stoppedByOrganiser) Log::Info("An organiser stopped the map");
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
            if (song == Song::Held && !ours) {
                Log::Info("What it is held for is gone");
                return Out();
            }
            if (!ours) return;
            if (song == Song::Playing) Tell(run->id, "playing");
            else if (song == Song::Held) {
                Tell(run->id, "ready");
                if (run->startAt) {
                    song = Song::Beginning;
                    // taken over once: whatever the clocks learn later does not move it
                    beginsAt = clock.ToLocal(*run->startAt);
                    Log::Info("Begins in " + Log::Ms(beginsAt - Clock::Local()));
                    game.BeginAt(beginsAt);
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
        Log::Info("Going into the song, run " + run->id);
        Tell(run->id, "entering");
        game.Enter(songRun);
    }

    void Session::StartLoading(const Run& run) {
        // (done when the run came, unless that was in a song of the player's own)
        if (closedFor != run.id || at) { closedFor = run.id; Close(); }
        Log::Info("Loading the map, run " + run.id + ", map " + run.hash);
        auto from = Clock::Local();
        auto id = loading = run.id;
        loaded.clear();
        failedRun.clear();
        SetForHello("");
        Tell(id, "loading");
        game.Load(run,
            [this, id, a = std::weak_ptr(alive)](int percent) { if (!a.expired() && loading == id) Tell(id, "downloading", {}, percent); },
            [this, id, from, a = std::weak_ptr(alive)](MaybeText error) {
                if (a.expired() || loading != id) return;
                loading.clear();
                if (!error) {
                    Log::Info("Loaded in " + Log::Ms(Clock::Local() - from));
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
                Decide();
                Changed();
            });
    }

    void Session::Ready() {
        if (song != Song::Entering) return;
        song = Song::Held;
        Log::Info("Held before the first note. The clock: " + clock.Tell());
        SetLeft("");
        Decide();
        Changed();
    }

    void Session::Began(Begin begin) {
        if (!InSong()) return;
        song = Song::Playing;
        startedAt = clock.Server();
        Log::Info("Began, " + Log::Ms(Clock::Local() - beginsAt) + " after the moment agreed");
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
        Log::Info("Over: " + r.end + ", " + std::to_string(r.score) + " of " + std::to_string(r.maxScore) + (r.failed ? ", No Fail was needed" : "") + ", " + std::to_string(r.misses) + " misses, " + std::to_string(r.badCuts) +
                  " bad cuts, at " + std::to_string(static_cast<int>(r.songTime)) + " s" + (r.pauses > 0 ? ", PAUSED " + std::to_string(r.pauses) + " times" : ""));
        store.Add(r, [this, id = r.id, json = r.Json()] {
            auto sent = connection.Say(json);
            Log::Info("The result " + id + (sent ? " was sent" : " waits for a connection"));
        });
        recorder.Stop({.end = r.end, .shownScore = r.shownScore, .failed = r.failed, .songTime = static_cast<float>(r.songTime)});
    }

    void Session::Ended() {
        if (!InSong()) return;
        auto run = songRun.id;
        Log::Info("Back in the menu");
        if (song != Song::Over) {
            Log::Info(Text("The song ") + (song == Song::Playing ? "ended without a result" : "never began") + (stoppedByOrganiser ? ": an organiser stopped it" : ""));
            // still wanted, unless it was stopped. The map is loaded afresh.
            if (stoppedByOrganiser || song == Song::Playing) over.insert(run);
            Tell(run, "left");
        }
        recorder.Drop();
        song = Song::None;
        stopping = stoppedByOrganiser = false;
        loaded.clear();
        SetForHello("");
        Decide();
        Changed();
    }
}
