// The mod without the game: the real session, connection and disk, with a pretend game under it. The server's own tests
// (site/scripts/test-mod.sh with SIM set) run it as a separate program, like pc/sim. A line on stdin is a command; a line on
// stdout is news.
//   core-sim ws://host/mod/ws folder
#include <unistd.h>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <map>
#include <thread>

#include "../core/Log.hpp"
#include "../core/Around.hpp"
#include "../core/Beside.hpp"
#include "../core/Files.hpp"
#include "../core/LogFile.hpp"
#include "../core/Watch.hpp"

using namespace OneFifteen::Core;
using std::string;

static std::map<string, string> settings = {{"songMs", "400"}, {"loadMs", "10"}, {"enterMs", "10"}, {"leaveMs", "0"}, {"stuck", "false"}, {"silent", "false"}, {"score", "800000"}, {"maxScore", "900000"}, {"failNoFail", "false"}, {"hz", "90"}, {"frameMs", "11"}};
static int Int(const char* k) { return std::atoi(settings[k].c_str()); }

/// How often something was made on this thread: beside a song nothing may be.
static thread_local int64_t made = 0;
#ifndef NO_MAIN
void* operator new(size_t n) {
    made++;
    if (auto p = std::malloc(n ? n : 1)) return p;
    throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, size_t) noexcept { std::free(p); }
#endif

struct Timer { double at; std::function<void()> what; };
static std::vector<Timer> timers;
static void After(double ms, std::function<void()> what) { timers.push_back({Clock::Local() + ms, std::move(what)}); }

static void Out(const string& json) {
    std::cout << "\n@@" + json + "\n" << std::flush;
}
static double Now() { return std::floor(std::chrono::duration<double, std::milli>(std::chrono::system_clock::now().time_since_epoch()).count()); }

// ---- what was read, put back together with its nulls, so it can be compared with what was sent

template <class T> static void OrNull(Write& w, const char* k, const std::optional<T>& v) { if (v) w.Put(k, *v); else w.Put(k, nullptr); }

static void Put(Write& w, const std::optional<Match>& m) {
    if (!m) { w.Put("match", nullptr); return; }
    w.Open("match").Put("id", m->id).Put("name", m->name).Put("state", m->state);
    OrNull(w, "scheduledAt", m->scheduledAt);
    w.OpenList("teams");
    for (auto& t : m->teams) {
        w.Open(nullptr).Put("id", t.id).Put("name", t.name).Put("color", t.color).Put("color2", t.color2);
        OrNull(w, "logo", t.logo);
        w.Put("picture", t.picture);
        w.Put("wins", t.wins).OpenList("players");
        for (auto& p : t.players) { w.Open(nullptr).Put("id", p.id).Put("name", p.name); OrNull(w, "avatar", p.avatar); w.Put("picture", p.picture); w.Close(); }
        w.CloseList().Close();
    }
    w.CloseList();
    OrNull(w, "winnerId", m->winnerId);
    if (m->turn) { w.Open("turn").Put("teamId", m->turn->teamId).Put("action", m->turn->action); OrNull(w, "waitingForMapId", m->turn->waitingForMapId); w.Close(); }
    else w.Put("turn", nullptr);
    w.OpenList("maps");
    for (auto& x : m->maps) {
        w.Open(nullptr).Put("id", x.id).Put("hash", x.hash).Put("difficulty", x.difficulty).Put("mode", x.mode).Put("name", x.name);
        OrNull(w, "artist", x.artist); OrNull(w, "mapper", x.mapper);
        w.Put("label", x.label);
        OrNull(w, "category", x.category);
        w.Put("bpm", x.bpm).Put("duration", x.duration).Put("status", x.status);
        OrNull(w, "teamId", x.teamId); OrNull(w, "order", x.order);
        w.Put("played", x.played);
        OrNull(w, "winnerId", x.winnerId);
        w.Open("lineups");
        for (auto& [team, players] : x.lineups) w.Put(team.c_str(), players);
        w.Close().OpenList("scores");
        for (auto& c : x.scores) w.Open(nullptr).Put("playerId", c.playerId).Put("teamId", c.teamId).Put("accuracy", c.accuracy).Close();
        w.CloseList();
        // (left out when they are nobody's)
        if (!x.plays.empty()) w.Put("plays", x.plays);
        w.Put("matchMapId", x.matchMapId);
        if (x.perfectAcc) w.Put("perfectAcc", *x.perfectAcc);
        w.Close();
    }
    w.CloseList();
    if (auto& s = m->scoring) w.Open("scoring").Put("mode", s->mode).Put("doubleFails", s->doubleFails).Put("padding", s->padding).Put("slope", s->slope).Put("perfectPoints", s->perfectPoints).Close();
    w.Close();
}

static void Put(Write& w, const std::optional<Run>& r) {
    if (!r) { w.Put("run", nullptr); return; }
    w.Open("run").Put("id", r->id).Put("mapId", r->mapId).Put("hash", r->hash).Put("difficulty", r->difficulty).Put("mode", r->mode).Put("attempt", r->attempt);
    w.Put("phase", r->phase).Put("mine", r->mine).Put("enter", r->enter);
    OrNull(w, "startAt", r->startAt);
    w.Put("noFail", r->noFail).OpenList("players");
    for (auto& p : r->players) {
        w.Open(nullptr).Put("id", p.id).Put("name", p.name).Put("teamId", p.teamId).Put("state", p.state).Put("online", p.online);
        OrNull(w, "percent", p.percent); OrNull(w, "error", p.error);
        w.Put("waived", p.waived).Put("readied", p.readied);
        w.Close();
    }
    w.CloseList();
    OrNull(w, "waitingFor", r->waitingFor);
    w.Put("autoStart", r->autoStart);
    w.Close();
}

static void Put(Write& w, const char* list, const std::vector<Card>& cards) {
    w.OpenList(list);
    for (auto& c : cards) {
        w.Open(nullptr).Put("id", c.id).Put("name", c.name).Put("state", c.state);
        OrNull(w, "scheduledAt", c.scheduledAt);
        w.OpenList("teams");
        for (auto& t : c.teams) { w.Open(nullptr).Put("id", t.id).Put("name", t.name).Put("color", t.color).Put("color2", t.color2).Put("wins", t.wins); OrNull(w, "picture", t.picture); w.Close(); }
        w.CloseList();
        OrNull(w, "winnerId", c.winnerId);
        w.Put("live", c.live).Put("mine", c.mine).Close();
    }
    w.CloseList();
}

static void Put(Write& w, const char* key, const Tournament& t) {
    w.Open(key).Put("id", t.id).Put("name", t.name);
    OrNull(w, "picture", t.picture);
    w.Put("live", t.live).Put("matches", t.matches).Put("mine", t.mine).Put("manage", t.manage).Put("playable", t.playable).Close();
}

static void Put(Write& w, const At& at) {
    w.Open("at").Put("page", at.page);
    if (!at.id.empty()) w.Put("id", at.id);
    w.Close();
}

static void Put(Write& w, const Manage& m) {
    w.Open("manage").Put("after", m.after).OpenList("can");
    for (auto& c : m.can) {
        w.Open(nullptr).Put("action", c.action).Put("label", c.label);
        OrNull(w, "mapId", c.mapId); OrNull(w, "runId", c.runId); OrNull(w, "sure", c.sure);
        w.Close();
    }
    w.CloseList().Close();
}

static void Put(Write& w, const Page& p) {
    Put(w, p.at);
    w.Open("page").Put("page", p.page);
    if (p.page == "home") {
        w.OpenList("tournaments");
        for (auto& t : p.tournaments) Put(w, nullptr, t);
        w.CloseList();
        Put(w, "live", p.live);
    } else if (p.page == "tournament") {
        Put(w, "tournament", *p.tournament);
        Put(w, "matches", p.matches);
    } else if (p.page == "match") {
        w.Open("tournament").Put("id", p.tournament->id).Put("name", p.tournament->name).Close();
        Put(w, p.match);
        Put(w, p.run);
        if (p.manage) {
            Put(w, *p.manage);
        } else w.Put("manage", nullptr);
    }
    w.Close();
}

static void Put(Write& w, const State& s) {
    w.Open("state").Put("rev", s.rev);
    w.Open("you").Put("id", s.you.id).Put("name", s.you.name);
    OrNull(w, "avatar", s.you.avatar); OrNull(w, "teamId", s.you.teamId); OrNull(w, "teamName", s.you.teamName); OrNull(w, "teamColor", s.you.teamColor);
    w.Close().Put("active", s.active);
    if (s.event) w.Open("event").Put("id", s.event->id).Put("name", s.event->name).Close();
    else w.Put("event", nullptr);
    Put(w, s.match);
    Put(w, s.run);
    if (s.manage) Put(w, *s.manage);
    w.Put("stopped", s.stopped).Close();
}

string Seen(const ServerMessage& m) {
    Write w;
    if (m.page) {
        w.Put("ev", "page");
        Put(w, *m.page);
        return w.Done();
    }
    w.Put("ev", "seen").Open("message").Put("type", m.type).Put("linked", m.linked).Put("time", m.time).Put("message", m.message).Put("linkId", m.linkId)
        .Put("secret", m.secret).Put("code", m.code).Put("by", m.by).Put("key", m.key).Put("player", m.player).Put("expiresAt", m.expiresAt)
        .Put("t", m.t).Put("id", m.id).Put("reason", m.reason).Put("counted", m.counted).Put("runId", m.runId);
    OrNull(w, "next", m.next);
    if (m.type == "done") { w.Put("ok", m.ok); OrNull(w, "error", m.error); }
    if (m.site) w.Open("site").Put("name", m.site->name).Put("can", m.site->can).Close();
    w.Close();
    if (m.state) Put(w, *m.state);
    else w.Put("state", nullptr);
    return w.Done();
}

// ---- the pretend game

/// The others beside the player, without anything to draw them with: what would be seen is news when it changes.
struct Others : IBeside {
    struct One { string id, place, numbers; bool here = false; double t = 0; };
    std::vector<One> lanes;
    Beside beside;
    string lead = "?", shown;
    bool small = false, hidden = false;
    int pictures = 0;
    int64_t news = 0;

    Others(Beside::Shown what, std::vector<Beside::Spot> spots, const Run& run, const Match& m, const Text& server, const Text& key)
        : beside(what, spots, run.id, m.teams.size() == 2 ? std::pair(m.teams[0].id, m.teams[1].id) : std::pair<Text, Text>(), Deciding(m, run.mapId), server, key, m.id, {50, 50, 100, 200}) {
        for (auto& s : spots) lanes.push_back({s.who.id + (s.at > 0 ? "+" : "") + std::to_string(s.at), "?", "?"});
    }
    void Small(bool on) override { small = on; for (auto& l : lanes) { l.here = false; l.t = 0; } }
    void Fresh() override { pictures++; }
    void Lane(size_t i, const Timeline* line, double t) override { lanes[i].here = line; lanes[i].t = t; }
    void Drawn() override {}
    void Say(size_t i, int rank, const WatchPlayer& p) override {
        lanes[i].place = Standing::Place(rank);
        lanes[i].numbers = p.waiting ? "waiting" : std::to_string(p.score);
    }
    void Lead(std::optional<int> by) override { lead = by ? std::to_string(*by) : ""; }
    void Hide() override { hidden = true; }

    void Tell() {
        Write w;
        w.Put("ev", "beside").Put("small", small).Put("hidden", hidden).Put("lead", lead).OpenList("lanes");
        for (auto& l : lanes) w.Open(nullptr).Put("id", l.id).Put("place", l.place).Put("numbers", l.numbers).Put("here", l.here).Close();
        w.CloseList();
        auto text = w.Done();
        if (small || text == shown) return;
        shown = text;
        double t = 0;
        for (auto& l : lanes) t = std::max(t, l.t);
        Out(text.substr(0, text.size() - 1) + ",\"time\":" + std::to_string(t) + ",\"at\":" + std::to_string(Now()) + "}");
    }
};

struct Pretend : IGame {
    std::unique_ptr<Others> others;
    Choice* beside = nullptr;
    Session* session = nullptr;
    int number = 0;
    double began = 0, songStart = 0, nextNote = 0;
    bool playing = false, asked = false;
    int cuts = 0, liveSlot = -1;
    string runId;

    bool CanEnter() override { return true; }
    bool InOtherSong() override { return settings["other"] == "true"; }
    /// Whatever else is open is to be gone by now.
    std::function<bool()> watching = [] { return false; };
    void Load(const Run& run, std::function<void(int)>, std::function<void(MaybeText)> done) override {
        Out(Write().Put("ev", "load").Put("runId", run.id).Put("looking", session->LookingAt().has_value()).Put("watching", watching()).Done());
        After(Int("loadMs"), [done] { done({}); });
    }

    void Enter(const Run& run) override {
        runId = run.id;
        began = 0;
        asked = false;
        Out(Write().Put("ev", "entered").Put("runId", run.id).Put("at", Now()).Done());
        Arrive(++number, Int("enterMs"));
    }
    void Arrive(int mine, double ms) {
        After(ms, [=, this] {
            if (mine != number) return;
            if (settings["stuck"] == "true") return Arrive(mine, 20);
            if (settings["silent"] == "true") return session->NoSound();
            if (!others && !asked) {
                asked = true;
                auto& s = session->State();
                if (Beside::Of(beside->Word()) != Beside::Shown::Off && session->Can("beside") && s && s->run && s->match)
                    if (auto spots = Beside::Spots(s->run->players, s->you.id); spots.size() > 1) others = std::make_unique<Others>(Beside::Of(beside->Word()), spots, *s->run, *s->match, session->Server(), session->KeyFor(session->Server()));
            }
            if (others && others->beside.Rehearsing()) return Arrive(mine, 5);
            session->Ready();
        });
    }

    void BeginAt(double local) override {
        auto mine = number;
        timers.push_back({local, [=, this] {
            if (mine != number) return;
            began = Clock::Local();
            Out(Write().Put("ev", "began").Put("runId", runId).Put("at", Now()).Done());
            Begin b;
            b.modifiers = {"NF"};
            b.height = 1.75f;
            b.jumpDistance = 18.5f;
            b.environment = "DefaultEnvironment";
            b.playerId = "1";
            b.playerName = "x";
            b.platform = "oculus";
            b.songName = "Song";
            session->Began(b);
            if (others) others->beside.Began(Int("hz"));
            playing = true;
            nextNote = 0;
            liveSlot = -1;
            cuts = 0;
            After(Int("songMs"), [=, this] { if (mine == number) End("clear"); });
        }});
    }
    void Leave() override { After(Int("leaveMs"), [this, mine = number] { if (mine == number) End("quit"); }); }

    /// A frame of the song: a player who waves, and hits a note five times a second.
    void Frame() {
        if (others) {
            auto ms = Int("frameMs");
            auto real = !others->beside.Rehearsing();
            auto before = made;
            others->beside.Frame(Clock::Local(), ms, *others);
            if (real) others->news += made - before;
            others->Tell();
        }
        if (!playing) return;
        auto t = static_cast<float>((Clock::Local() - began) / 1000);
        auto& r = session->Record();
        auto s = std::sin(t * 6.0f), c = std::cos(t * 6.0f);
        Places p{{s * .1f, 1.7f, 0, 0, 0, 0, 1}, {-.3f, 1 + s * .3f, .5f, s, 0, 0, c}, {.3f, 1 - s * .3f, .5f, 0, s, 0, c}};
        r.Drawn(t, 90, &p);
        if (t > nextNote) {
            nextNote += .2;
            cuts++;
            Note n{.time = t, .noteTime = t, .end = Note::Good, .color = static_cast<int8_t>(cuts & 1), .lane = 1, .direction = 1, .scoring = 1, .saber = static_cast<uint8_t>(cuts & 1),
                   .speedOk = true, .directionOk = true, .saberOk = true, .cut = {30, 0, -1, 0, 0, 0, 0, 1, .5f, 1, 0, 0, .1f, 0, 1, 1}};
            r.Add(n);
        }
        r.Add(Numbers{.time = t, .score = cuts * 115u, .maxSoFar = cuts * 115u, .combo = static_cast<uint16_t>(cuts), .energy = .5f});
        if (auto slot = Together::Slot(t); slot != liveSlot) {
            liveSlot = slot;
            if (others) others->beside.Mine(t, cuts * 115, cuts * 115, 0, false);
            session->Say(Live{.songTime = t, .score = cuts * 115, .maxSoFar = cuts * 115, .combo = cuts, .health = .5f});
        }
    }

    void End(const char* how) {
        number++;
        playing = false;
        if (others) Out(Write().Put("ev", "alone").Put("pictures", others->pictures).Put("letGo", others->beside.LetGo()).Put("made", others->news).Done());
        others.reset();
        // left while it was still held: a song that never began
        if (!began) Out(Write().Put("ev", "began").Put("runId", runId).Put("at", nullptr).Done());
        Out(Write().Put("ev", "ended").Put("runId", runId).Put("at", Now()).Done());
        if (began) {
            auto failed = settings["failNoFail"] == "true";
            Result r;
            r.end = how;
            r.score = Int("score");
            r.maxScore = Int("maxScore");
            r.shownScore = failed ? r.score / 2 : r.score;
            r.failed = failed;
            r.goodCuts = 700;
            r.badCuts = 1;
            r.misses = 2;
            r.maxCombo = 300;
            r.songTime = (Clock::Local() - began) / 1000;
            session->Finished(r);
        }
        began = 0;
        session->Ended();
    }
};

#ifndef NO_MAIN
int main(int argc, char** argv) {
    if (argc < 3) { std::cerr << "core-sim address folder\n"; return 2; }
    // as in the game: never taken apart
    static auto& log = *new LogFile();
    auto env = [](const char* k, const char* or_) { auto v = getenv(k); return string(v ? v : or_); };
    auto version = env("SIM_VERSION", "0.1.1");
    auto installed = std::filesystem::path(argv[2]) / "loader" / "libonefifteen.so";
    // the loader's own look into its folder: what this start of the game runs
    auto begins = Updates::Begins(argv[2], installed, version);
    if (begins.off) { std::cerr << begins.said << "\n"; return 3; }
    try { Logs::Begins(Sites::FolderAtStart(argv[2]), log.Id()); } catch (const std::exception& e) { std::cerr << e.what() << "\n"; }
    log.Open(std::filesystem::path(argv[2]) / "logs");
    Log::Info = [](std::string_view s) { std::cerr << string(s) + "\n"; log.Add(LogFile::Info, s); };
    Log::Warn = [](std::string_view s) { std::cerr << "WARN " + string(s) + "\n"; log.Add(LogFile::Warn, s); };
    if (!begins.said.empty()) Log::Warn(begins.said);
    if (auto ca = env("SIM_CA", ""); !ca.empty()) Net::Trust({ca});

    Pretend game;
    Sites sites(argv[2], [&](const std::filesystem::path& dir, const string& server) {
        return std::make_unique<Session>(game, Session::Setup{.dir = dir, .server = server, .mod = {version, "quest", "1.40.8_7379"}, .waits = {50, 50, 100, 200}, .replayWaits = {200, 500, 1000}, .actMs = std::atof(env("SIM_ACT_MS", "8000").c_str()),
            .log = &log, .folder = "com.beatgames.beatsaber", .logTimes = {std::atof(env("SIM_LOG_EVERY", "120000").c_str()), std::atof(env("SIM_LOG_GAP", "10000").c_str()), {300, 600, 900}}});
    }, argv[1]);
    Choice beside(std::filesystem::path(argv[2]) / "beside.txt");
    game.beside = &beside;
    std::unique_ptr<Watch> watch;
    // a map that is over: the plays of it that are on their way
    std::unique_ptr<Files> plays;
    auto temp = std::filesystem::path(argv[2]) / "temp";
    game.watching = [&] { return watch || plays; };
    auto take = [&] {
        auto& s = sites.Session();
        game.session = &s;
        s.SetAccount({env("SIM_ID", "1"), env("SIM_NAME", "x")});
        s.Heard = [](const ServerMessage& m) { Out(Seen(m)); };
        s.Start();
        Out(Write().Put("ev", "site").Put("host", sites.Host()).Done());
    };
    auto see = [&](const string& id) {
        auto& s = sites.Session();
        if (s.Can("watch") && !s.Busy()) watch = std::make_unique<Watch>(s.Server(), s.KeyFor(s.Server()), id, std::vector{50, 50, 100, 200}, static_cast<size_t>(std::atof(env("SIM_ROOM", "41943040").c_str())));
        return watch != nullptr;
    };
    auto begin = [&](const string& id, const MatchMap* past) {
        Out(Write().Put("ev", "watching").Put("match", id).Put("what", past ? *past->matchMapId : "live").Done());
        if (!past) { see(id); return; }
        auto& s = sites.Session();
        plays = std::make_unique<Files>(s.Server(), [key = s.KeyFor(s.Server())] { return key; }, temp);
        for (auto& p : past->plays) plays->Play(*past->matchMapId, p, [p](auto all) { Out(Write().Put("ev", "play").Put("player", p).Put("batches", static_cast<int>(all.size())).Done()); });
    };
    Around around(sites, begin, [&] { watch.reset(); plays.reset(); Out(Write().Put("ev", "closing").Done()); });
    around.Moved = take;
    std::unique_ptr<Updates> updates;
    if (auto home = env("SIM_RELEASES", ""); !home.empty()) {
        updates = std::make_unique<Updates>(Updates::Setup{.dir = argv[2], .installed = env("SIM_FIXED", "").empty() ? installed : std::filesystem::path(), .version = version, .platform = "quest 1.40.8", .home = home, .key = env("SIM_RELEASE_KEY", Updates::Ours),
            .waits = {100}, .every = std::atof(env("SIM_EVERY", "200").c_str()), .settle = std::atof(env("SIM_SETTLE", "50").c_str()), .fresh = 0});
        around.Updates = updates.get();
        updates->Go();
    }
    auto open = [&] {
        auto& o = around.Now();
        Write w;
        w.Put("ev", "open").OpenList("path");
        for (auto& p : o.path) { w.Open(nullptr).Put("page", p.at.page).Put("id", p.at.id).Put("first", p.first).Close(); }
        w.CloseList().Put("watching", o.watching).Put("sites", o.sites);
        OrNull(w, "map", o.map); OrNull(w, "sure", o.sure ? o.sure->sure : MaybeText()); OrNull(w, "remove", o.remove); OrNull(w, "typed", o.typed); OrNull(w, "trust", o.trust); OrNull(w, "note", o.note); w.Put("log", o.log); OrNull(w, "logs", sites.Session().Logs()); w.Put("update", o.update); if (updates) { OrNull(w, "updates", updates->Choice()); OrNull(w, "newest", updates->Newest()); OrNull(w, "ready", updates->Ready()); OrNull(w, "updating", updates->Doing()); } OrNull(w, "beside", sites.Session().Can("beside") ? MaybeText(Beside::Word(Beside::Of(beside.Word()))) : MaybeText());
        return w.Done();
    };
    // of the page that is open, else of the player's own match
    auto offered = [&]() -> std::optional<Manage> {
        auto& s = sites.Session();
        if (s.LookingAt()) return s.Page() ? s.Page()->manage : std::nullopt;
        return s.State() ? s.State()->manage : std::nullopt;
    };
    /// The room's buttons, by their names.
    auto press = [&](const string& what, const string& on) {
        if (what == "home") around.Home();
        else if (what == "tournament") around.Tournament(on);
        else if (what == "match") around.Match(on);
        else if (what == "back") around.Back();
        else if (what == "scroll") around.Scroll(std::atoi(on.c_str()));
        else if (what == "watch") around.Watch(on.empty() ? MaybeText() : on);
        else if (what == "watched") around.Watched();
        else if (what == "choose") around.Choose(on);
        else if (what == "press") { if (auto m = offered()) for (auto& x : m->can) if (x.action == on) { around.Press(Can(x)); break; } }
        else if (what == "yes") around.Yes();
        else if (what == "no") around.No();
        else if (what == "sites") around.ShowSites(on != "off");
        else if (what == "use") around.Use(on);
        else if (what == "askremove") around.AskRemove(on);
        else if (what == "remove") around.Remove();
        else if (what == "starttyping") around.StartTyping();
        else if (what == "type") around.Type(on);
        else if (what == "erase") around.Erase();
        else if (what == "typed") around.Typed();
        else if (what == "trust") around.Trust();
        else if (what == "asklogs") around.AskLogs();
        else if (what == "logs") around.Logs(on == "on");
        else if (what == "askupdates") around.AskUpdates();
        else if (what == "updatenow") around.UpdateNow();
        else if (what == "update") around.Update(on == "on");
        else if (what == "beside") beside.Set(Beside::Word(Beside::Next(Beside::Of(beside.Word()))));
        Out(open());
    };
    sites.Removed = [was = sites.Removed](const MaybeText& why) { was(why); Out(Write().Put("ev", "removed").Put("why", why).Done()); };

    std::mutex gate;
    std::deque<string> commands;
    std::thread([&] {
        for (string l; std::getline(std::cin, l);) { std::lock_guard lock(gate); commands.push_back(l); }
        log.Close();
        _exit(0);
    }).detach();

    take();
    string unsent, key = "?", shown, act;
    while (true) {
        std::deque<string> now;
        { std::lock_guard lock(gate); now.swap(commands); }
        for (auto& c : now) {
            auto& session = sites.Session();
            auto a = c.find(' '), b = a == string::npos ? a : c.find(' ', a + 1);
            auto word = c.substr(0, a), one = a == string::npos ? "" : c.substr(a + 1, b == string::npos ? b : b - a - 1), two = b == string::npos ? "" : c.substr(b + 1);
            if (word == "set" && b != string::npos) settings[one] = two;
            else if (word == "drop") session.Line().Again();
            else if (word == "away") session.Line().Stop();
            else if (word == "back") session.Start();
            else if (word == "stepout") session.StepOut();
            else if (word == "stepin") session.StepIn();
            else if (word == "unlink") session.Unlink();
            else if (word == "ready") Out(Write().Put("ev", "readied").Put("ok", session.ReadyUp(one == "on")).Done());
            else if (word == "raw" && a != string::npos) session.Line().Say(c.substr(a + 1));
            // look home, look tournament <id>, look match <id>, look nothing
            else if (word == "look") Out(Write().Put("ev", "look").Put("ok", session.Look(one == "nothing" ? std::nullopt : std::optional(At{one, two}))).Done());
            // act <action> [mapId or runId]: what the page offers, or with none open the own match
            else if (word == "act") {
                auto ok = false;
                if (auto m = offered())
                    for (auto& x : m->can) if (x.action == one && (two.empty() || x.mapId == two || x.runId == two)) { ok = session.Act(*m, x); break; }
                Out(Write().Put("ev", "pressed").Put("ok", ok).Done());
            } else if (word == "add") Out(Write().Put("ev", "added").Put("ok", sites.Add(one)).Done());
            else if (word == "use") Out(Write().Put("ev", "used").Put("ok", sites.Use(one)).Done());
            else if (word == "remove") Out(Write().Put("ev", "removing").Put("ok", sites.Remove(one)).Done());
            else if (word == "watch") Out(Write().Put("ev", "watches").Put("ok", see(one)).Done());
            else if (word == "room") press(one, two);
            else if (word == "unwatch") watch.reset();
            else if (word == "log") Log::Info(c.substr(std::min(c.size(), size_t(4))));
        }
        auto& session = sites.Session();
        sites.Tick();
        game.Frame();
        if (updates) updates->Allow(!session.Busy() && !around.Now().watching);
        std::vector<Timer> due;
        std::erase_if(timers, [&, at = Clock::Local()](Timer& t) { if (t.at > at) return false; due.push_back(t); return true; });
        std::sort(due.begin(), due.end(), [](auto& a, auto& b) { return a.at < b.at; });
        for (auto& t : due) t.what();
        if (&session != &sites.Session()) continue;

        if (watch) {
            watch->Frame(Clock::Local());
            auto& n = watch->Now();
            Write w;
            w.Put("ev", "watch").Put("status", n.status).Put("runId", n.runId).Put("held", static_cast<int64_t>(watch->Held())).OpenList("players");
            for (size_t i = 0; i < n.players.size(); i++) {
                auto& p = n.players[i];
                w.Open(nullptr).Put("id", p.id).Put("playing", p.playing).Put("waiting", p.waiting).Put("failed", p.failed).Put("accuracy", p.accuracy).Put("score", p.score).Put("combo", p.combo).Put("misses", p.misses)
                    .Put("any", watch->Shown()[i].any).Close();
            }
            w.CloseList();
            // the time is news only together with something else
            auto text = w.Done();
            if (text != shown) { shown = text; Out(text.substr(0, text.size() - 1) + ",\"time\":" + (watch->Time() ? std::to_string(*watch->Time()) : "null") + ",\"at\":" + std::to_string(Now()) + "}"); }
        }
        auto acting = Write().Put("ev", "acting").Put("on", session.Acting()).Put("error", session.ActError()).Done();
        if (acting != act) Out(act = acting);
        auto list = session.Disk().Unsent();
        string ids, all;
        for (auto& r : list) { ids += r.id + ","; all += (all.empty() ? "" : ",") + r.Json(); }
        if (ids != unsent) { unsent = ids; Out("{\"ev\":\"unsent\",\"results\":[" + all + "]}"); }
        if (auto k = session.Disk().Key(); k != key) { key = k; Out(Write().Put("ev", "key").Put("key", k).Done()); }
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
}
#endif
