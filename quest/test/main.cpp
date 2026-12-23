// The core on its own, on any PC: build.sh core. It checks the clock, every example of the protocol (byte for byte where there are
// bytes), unpacking, and what is on the disk. test/net.py checks the network.
#include <arpa/inet.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>

// their insides are tested too
#include "../core/Play.cpp"
#define NO_MAIN
#include "../sim/main.cpp"

#include "../core/Files.hpp"

namespace fs = std::filesystem;

static void Is(const char* what, double got, double want, double within = 0.001) {
    if (std::abs(got - want) <= within) return;
    std::printf("FAILED %s: %f, not %f\n", what, got, want);
    std::exit(1);
}
static void Yes(const string& what, bool ok) {
    if (ok) return;
    std::printf("FAILED %s\n", what.c_str());
    std::exit(1);
}
static string ReadFile(const fs::path& p) {
    std::ifstream f(p, std::ios::binary);
    Yes("reading " + p.string(), f.good());
    return {std::istreambuf_iterator<char>(f), {}};
}
static rapidjson::Document Json(const string& s) {
    rapidjson::Document d;
    Yes("JSON: " + s.substr(0, 80), Parse(d, s));
    return d;
}

// ------------------------------------------------------------ the clock

static void TestClock() {
    const int64_t T = 1'800'000'000'000;
    {
        Clock c;
        c.Welcome(T, 1000);
        Is("welcome", c.Server(1500), T + 500);
        c.Welcome(T + 9999, 1000);
        Is("only the first welcome counts", c.Server(1500), T + 500);
        c.Pong(2000, T + 1100, 2200);  // 200 ms there and back
        Is("a pong is half its trip old", c.Server(2200), T + 1200);
        Is("to local", c.ToLocal(T + 1200, 2200), 2200);
        c.Pong(3000, T + 5000, 4000);
        Is("a slower pong changes nothing", c.Server(2200), T + 1200);
        c.Pong(5000, T + 4020, 5010);
        Is("a quicker one does", c.Server(5010), T + 4025);
        c.Pong(5000, T, 4000);
        c.Pong(5000, T, 20000);
        Is("impossible trips are left out", c.Server(5010), T + 4025);
        for (int i = 0; i < 12; i++) c.Pong(6000, T + 6000, 6100);
        Is("old samples go", c.Server(6100), T + 6050);
    }
    {
        Clock c;
        auto a = Clock::Local();
        Is("no server yet", c.ToLocal(c.Server(a), a), a, 5);
    }
}

// ------------------------------------------------------------ what the server says

static void TestServerExamples(const fs::path& dir) {
    auto count = 0;
    for (auto& f : fs::directory_iterator(dir)) {
        auto name = f.path().filename().string();
        if (name.rfind("server.", 0) || f.path().extension() != ".json") continue;
        count++;
        auto text = ReadFile(f.path());
        auto want = Json(text);
        auto m = ServerMessage::From(text);
        Yes(name + " is read", m.has_value());
        auto got = Json(Seen(*m));
        if (m->type == "state") {
            // all of it, nulls and all
            want.RemoveMember("type");
            // no picture and nothing said about one are the same
            auto tidy = [](rapidjson::Value& v) { if (auto p = v.FindMember("picture"); p != v.MemberEnd() && p->value.IsNull()) v.RemoveMember(p); };
            if (want["match"].IsObject()) for (auto& t : want["match"]["teams"].GetArray()) {
                tidy(t);
                for (auto& p : t["players"].GetArray()) tidy(p);
            }
            Yes(name + " is understood whole", got["state"] == want);
        } else for (auto& field : want.GetObject()) {
            auto i = got["message"].FindMember(field.name);
            if (string(field.name.GetString()) == "protocol") continue;
            if (field.value.IsNull() && i == got["message"].MemberEnd()) continue;
            Yes(name + ": " + field.name.GetString(), i != got["message"].MemberEnd() && i->value == field.value);
        }
    }
    Yes("there are examples", count > 15);
    // none of these may do harm
    for (auto s : {"", "{", "[]", "3", "{}", R"({"type":3})", "\xff\xfe"}) Yes(string("not a message: ") + s, !ServerMessage::From(s));
    for (auto s : {R"({"type":"state"})", R"({"type":"state","match":{"teams":[]},"run":7,"you":[]})", R"({"type":"new one","time":1e300})", R"({"type":"live.send","runId":4,"next":"x"})"}) Yes(s, ServerMessage::From(s).has_value());
    Yes("a match without two teams is none", !ServerMessage::From(R"({"type":"state","match":{"teams":[]}})")->state->match);
    ServerMessage::From("{\"type\":" + string(200000, '['));
}

// ------------------------------------------------------------ what we say

static void TestGameExamples(const fs::path& dir) {
    auto same = [&](const char* name, const string& ours) {
        auto want = Json(ReadFile(dir / (string("game.") + name + ".json"))), got = Json(ours);
        // what is null in an example we leave out
        for (auto i = want.MemberBegin(); i != want.MemberEnd();) i = i->value.IsNull() ? want.RemoveMember(i) : i + 1;
        if (!(got == want)) std::printf("ours: %s\n", ours.c_str());
        Yes(string("game.") + name, got == want);
    };
    const string R = "run_0000000000000000000001";
    same("hello", Hello({"0.1.0", "pc", "1.40.8"}, Account{"76561190000000001", "Example"}, true, "", {}));
    same("hello.again", Hello({"0.1.0", "quest", "1.40.8_7379"}, {}, false, R, {"run_0000000000000000000000"}));
    same("progress.downloading", Progress(R, "downloading", {}, 42));
    same("progress.loaded", Progress(R, "loaded"));
    same("progress.failed", Progress(R, "failed", "The map could not be downloaded."));
    same("live", Live{61.25, 402113, 431250, 118, 2, 0.93f, false, false}.Json(R));
    auto text = ReadFile(dir / "game.result.json");
    auto r = Result::From(text);
    Yes("a result is read back from the disk", r.has_value());
    same("result", r->Json());
}

// ------------------------------------------------------------ the live picture

static Place ReadPlace(Read r) {
    float v[7];
    auto n = 0;
    r["position"].Each([&](Read x) { v[n++] = static_cast<float>(x.Number()); });
    r["rotation"].Each([&](Read x) { v[n++] = static_cast<float>(x.Number()); });
    return {v[0], v[1], v[2], v[3], v[4], v[5], v[6]};
}
static float F(Read r) { return static_cast<float>(r.Number()); }

static Recorder::Chunk ReadChunk(Read r) {
    Recorder::Chunk c;
    c.at = r["at"].Number();
    c.from = F(r["from"]);
    c.to = F(r["to"]);
    c.lasted = 1000;
    c.drawn = r["fps"].Int();
    r["poses"].Each([&](Read p) { c.frames.push_back({F(p["time"]), 90, true, {ReadPlace(p["head"]), ReadPlace(p["left"]), ReadPlace(p["right"])}}); });
    r["notes"].Each([&](Read n) {
        Note o{.time = F(n["time"]), .noteTime = F(n["noteTime"]), .color = static_cast<int8_t>(n["colorType"].Int()), .lane = static_cast<int16_t>(n["lineIndex"].Int()),
               .layer = static_cast<int16_t>(n["lineLayer"].Int()), .direction = static_cast<int16_t>(n["cutDirection"].Int()), .scoring = static_cast<int8_t>(n["scoringType"].Int()),
               .gameplay = static_cast<uint8_t>(n["gameplayType"].Int())};
        auto end = n["end"].Text();
        o.end = end == "good" ? Note::Good : end == "bad" ? Note::Bad : end == "miss" ? Note::Miss : Note::Bomb;
        if (auto k = n["cut"]) {
            o.saber = static_cast<uint8_t>(k["saberType"].Int());
            o.speedOk = k["speedOk"].Yes(); o.directionOk = k["directionOk"].Yes(); o.saberOk = k["saberTypeOk"].Yes(); o.tooSoon = k["tooSoon"].Yes();
            auto i = 0;
            auto one = [&](const char* name) { o.cut[i++] = F(k[name]); };
            auto three = [&](const char* name) { k[name].Each([&](Read x) { o.cut[i++] = F(x); }); };
            one("saberSpeed"); three("saberDirection"); one("timeDeviation"); one("directionDeviation"); three("point"); three("normal");
            one("distanceToCenter"); one("angle"); one("before"); one("after");
            Yes("16 numbers to a cut", i == 16);
        }
        c.notes.push_back(o);
    });
    r["numbers"].Each([&](Read n) {
        c.numbers.push_back({F(n["time"]), static_cast<uint32_t>(n["score"].Whole()), static_cast<uint32_t>(n["maxSoFar"].Whole()), static_cast<uint16_t>(n["combo"].Int()),
                             static_cast<uint16_t>(n["misses"].Int()), F(n["energy"]), F(n["progress"]), static_cast<uint8_t>(n["multiplier"].Int()), n["failed"].Yes()});
    });
    r["walls"].Each([&](Read w) {
        c.walls.push_back({F(w["time"]), F(w["wallTime"]), F(w["duration"]), static_cast<int16_t>(w["lineIndex"].Int()), static_cast<int16_t>(w["lineLayer"].Int()),
                           static_cast<int16_t>(w["width"].Int()), static_cast<int16_t>(w["height"].Int()), F(w["energy"])});
    });
    r["heights"].Each([&](Read h) { c.heights.push_back({F(h["time"]), F(h["height"])}); });
    r["pauses"].Each([&](Read p) { c.pauses.push_back({p["at"].Number(), F(p["time"]), p["paused"].Yes()}); });
    return c;
}

static void SameBytes(const string& name, const Net::Bytes& got, const string& want) {
    for (size_t i = 0; i < std::max(got.size(), want.size()); i++)
        if (i >= got.size() || i >= want.size() || got[i] != static_cast<uint8_t>(want[i])) {
            std::printf("FAILED %s: %zu bytes, not %zu; the first difference is at %zu\n", name.c_str(), got.size(), want.size(), i);
            std::exit(1);
        }
}

static void TestPicture(const fs::path& dir) {
    Picture none;
    for (string name : {"first", "middle", "paused", "last"}) {
        auto d = Json(ReadFile(dir / ("play." + name + ".json")));
        Read r(&d);
        Recorder::Made made(none, [] {}, [](auto&, auto) {});
        if (auto b = r["begin"]) {
            auto& g = made.begin;
            g.mod = {b["mod"]["version"].Text(), b["mod"]["platform"].Text(), b["mod"]["gameVersion"].Text()};
            g.hash = b["hash"].Text(); g.difficulty = b["difficulty"].Text(); g.mode = b["mode"].Text(); g.modifiers = b["modifiers"].Texts();
            g.startedAt = b["startedAt"].Whole(); g.leftHanded = b["leftHanded"].Yes(); g.height = F(b["height"]); g.jumpDistance = F(b["jumpDistance"]);
            g.environment = b["environment"].Text(); g.colors = {b["colors"]["left"].Text(), b["colors"]["right"].Text()};
        }
        made.begin.runId = r["runId"].Text();
        made.seq = static_cast<uint32_t>(r["seq"].Int());
        SameBytes("play." + name, made.Batch(ReadChunk(r), r["end"]["end"].Text()), ReadFile(dir / ("play." + name + ".bin")));
    }
}

static void TestReplay(const fs::path& dir) {
    // the same small song as in make-examples.py
    Picture none;
    Recorder::Made made(none, [] {}, [](auto&, auto) {});
    made.begin = {.runId = "run", .mod = {"0.2.0", "pc", "1.40.8"}, .hash = "a1b2c3d4e5f60718293a4b5c6d7e8f9001122334", .difficulty = "ExpertPlus", .mode = "Standard", .modifiers = {"NF"},
                  .startedAt = 1767999600000, .height = 1.75f, .jumpDistance = 18.5f, .environment = "DefaultEnvironment", .playerId = "76561190000000001", .playerName = "Erin", .platform = "steam",
                  .tracking = "OpenXR", .headset = "Example Headset", .controller = "Example Controller", .songName = "Second \"Song\"", .mapper = "Mapper"};
    Recorder::Chunk c;
    for (auto t : {0.f, .5f, 1.f}) c.frames.push_back({t, 90, true, {{0, 1.75f, 0, 0, 0, 0, 1}, {-.25f, 1, .5f, 0, 0, 0, 1}, {.25f, 1, .5f, .5f, .5f, .5f, .5f}}});
    c.notes.push_back({.time = .5f, .noteTime = .515625f, .end = Note::Good, .color = 1, .lane = 2, .direction = 1, .scoring = 1, .saber = 1, .speedOk = true, .directionOk = true, .saberOk = true,
                       .cut = {32, 0, -1, 0, .015625f, -2.5f, .5f, 1, .75f, 1, 0, 0, .125f, .125f, 1, 1}});
    c.notes.push_back({.time = .75f, .noteTime = .625f, .end = Note::Miss, .color = 0, .lane = 1, .direction = 1, .scoring = 1});
    c.notes.push_back({.time = .875f, .noteTime = .875f, .end = Note::Bomb, .color = -1, .direction = 0, .scoring = 0});
    c.walls.push_back({.time = .9375f, .wallTime = .875f, .lane = 3, .width = 1, .energy = .25f});
    c.heights.push_back({.time = .25f, .height = 1.7265625f});
    c.pauses = {{1000, .625f, true}, {5000, .625f, false}};
    made.Keep(c);
    SameBytes("replay.bsor", made.Replay({.end = "clear", .shownScore = 57, .failed = true}), ReadFile(dir / "replay.bsor"));
    auto file = ReadFile(dir / "replay.bsor");
    Yes("its sum", Net::Sha256({reinterpret_cast<const uint8_t*>(file.data()), file.size()}) == Read(new auto(Json(ReadFile(dir / "replay.kept.json"))))["sha256"].Text());
}

/// A whole song through the recorder: nothing lost, in order, no batch too large, and it stops at the limit.
static void TestRecorder() {
    Worker worker;
    Picture picture;
    Clock clock;
    std::atomic<int> batches = 0;
    Net::Bytes replay;
    Recorder rec(worker, picture, clock, [&] { batches++; }, [&](const string&, Net::Bytes b) { replay = std::move(b); });
    auto song = [&](const char* id, int frames, int notesAtOnce) {
        batches = 0;
        rec.Start({.runId = id, .hash = string(40, 'a')});
        auto notes = 0;
        for (int i = 0; i < frames; i++) {
            Places p;
            rec.Drawn(i / 120.f, 120, &p, 1000 + i * 1000 / 120.0);
            if (i % 240 == 100) for (int k = 0; k < notesAtOnce; k++, notes++) rec.Add(Note{.time = i / 120.f, .noteTime = i / 120.f});
            rec.Add(Numbers{.time = i / 120.f, .score = static_cast<uint32_t>(i)});
        }
        rec.Stop({.end = "clear"});
        worker.Finish(20000);
        return notes;
    };
    auto look = [&](const char* id) {
        size_t all = 0, poses = 0, notes = 0;
        for (int i = 0; i < batches; i++) {
            auto b = picture.At(id, i);
            Yes("every batch is there", b != nullptr);
            Yes("no batch is over 16 KB", b->size() <= 16384);
            uint32_t seq;
            std::memcpy(&seq, b->data() + 4, 4);
            Yes("numbered in order", static_cast<int>(seq) == i);
            Yes("only the last is the last", ((*b)[1] & 1) == (i == batches - 1));
            for (size_t at = 28 + (*b)[2]; at < b->size();) {
                uint16_t n;
                std::memcpy(&n, b->data() + at + 1, 2);
                if ((*b)[at] == 2) poses += n / 44;
                if ((*b)[at] == 3) notes += n / 84;
                at += 3 + n;
            }
            all += b->size();
        }
        Yes("no batch beyond the last", !picture.At(id, batches));
        return std::array{all, poses, notes};
    };
    auto frames = 120 * 60;
    auto notes = song("one", frames, 400);
    auto got = look("one");
    Is("a pose for each 1/60 s", got[1], frames / 2, 2);
    Is("every note", got[2], notes, 0);
    int32_t kept;
    // after the empty texts of `begin`: count the frames that are in the file from its end instead
    std::memcpy(&kept, replay.data() + replay.size() - 5 - 5 - 5 - (5 + notes * 16) - frames * 92 - 4, 4);
    Is("every frame is in the replay", kept, frames, 0);
    Yes("an old run's picture is gone", (song("two", 200, 1), !picture.At("one", 0)));
    picture.Have("two", batches - 1);
    Yes("kept until all has arrived", picture.At("two", 0) != nullptr);
    picture.Have("two", batches);
    Yes("then let go", !picture.At("two", 0));
    song("long", 120 * 60 * 60, 3000);
    got = look("long");
    Yes("a song without end stops at 8 MB", got[0] <= 8 << 20 && got[0] > 7 << 20);
    auto last = picture.At("long", batches - 1);
    Yes("and says so", string(last->end() - 14, last->end()) == R"({"end":"full"})");
    Yes("the replay goes on", replay.size() > 120 * 60 * 60 * 92u);
}

// ------------------------------------------------------------ the disk

static void TestDisk(const fs::path& temp) {
    fs::create_directories(temp);
    Result r{.id = NewId(), .runId = "run1", .end = "clear", .hash = "h", .score = 5};
    Yes("ids look like ids", r.id.size() == 36 && r.id[14] == '4' && string("89ab").find(r.id[19]) != string::npos && NewId() != NewId());
    {
        Worker w;
        Store s(temp, w);
        Yes("nothing yet", s.Key().empty() && s.Unsent().empty());
        s.SaveKey("of15_abc");
        auto done = false;
        s.Add(r, [&] { done = true; });
        w.Finish(3000);
        Yes("told when it is written", done);
    }
    std::ofstream(temp / "results" / "broken.json") << "{\"id\":";
    {
        Worker w;
        Store s(temp, w);
        Yes("the key is still there", s.Key() == "of15_abc");
        Yes("and the result", s.Unsent().size() == 1 && s.Unsent()[0].score == 5 && s.Waiting("run1") && !s.Waiting("run2"));
        s.Confirmed(r.id);
        s.SaveKey("");
        w.Finish(3000);
    }
    Worker w;
    Store s(temp, w);
    Yes("confirmed is gone for good", s.Unsent().empty() && s.Key().empty());
}

/// A server that takes the call and then says nothing: breaking the map off has to work at once, and is told like any other failure.
static void TestStopMap(const fs::path& temp) {
    auto s = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t size = sizeof a;
    Yes("listening", !bind(s, reinterpret_cast<sockaddr*>(&a), size) && !listen(s, 4) && !getsockname(s, reinterpret_cast<sockaddr*>(&a), &size));
    std::atomic<int> done = 0;
    {
        Files files("ws://127.0.0.1:" + std::to_string(ntohs(a.sin_port)) + "/mod/ws", [] { return string("of15_test"); }, temp / "temp");
        for (auto i = 1; i <= 2; i++) {
            files.Map(string(40, 'a'), temp / "map", [](int) {}, [&](string e) { if (!e.empty()) done++; });
            usleep(50000);
            auto from = Clock::Local();
            files.StopMap();
            while (done < i && Clock::Local() - from < 3000) usleep(1000);
            Yes("a map broken off", done == i && Clock::Local() - from < 1000);
        }
        // the one on its way and the one that waits for it
        for (auto i = 0; i < 2; i++) files.Picture("pictures/" + string(32, 'a'), [&](string b) { if (b.empty()) done++; });
        usleep(50000);
        auto from = Clock::Local();
        files.StopPictures();
        while (done < 4 && Clock::Local() - from < 3000) usleep(1000);
        Yes("pictures broken off", done == 4 && Clock::Local() - from < 1000);
    }
    close(s);
    Yes("nothing of it is left", !fs::exists(temp / "map"));
    fs::remove_all(temp);
}

int main(int argc, char** argv) {
    if (argc > 2 && string(argv[1]) == "unzip") {
        try { Unzip(argv[2], argv[3]); } catch (const std::exception& e) { std::puts(e.what()); return 1; }
        return 0;
    }
    // for net.py: certificates to trust, address, and for a map a folder
    if (argc > 3 && string(argv[1]) == "fetch") {
        if (*argv[2]) Net::Trust({argv[2]});
        Net::Stop stop;
        try {
            uint64_t bytes = 0;
            Net::Request r{.url = argv[3], .sink = [&](auto b) { bytes += b.size(); }, .idleMs = 2000};
            auto a = Net::Fetch(r, stop);
            std::printf("%d %llu %s\n", a.status, static_cast<unsigned long long>(bytes), a.body.c_str());
        } catch (const std::exception& e) { std::printf("error %s\n", e.what()); }
        return 0;
    }
    if (argc > 5 && string(argv[1]) == "map") {
        if (*argv[2]) Net::Trust({argv[2]});
        Log::Warn = [](std::string_view s) { std::printf("%s\n", string(s).c_str()); };
        Net::Signal signal;
        Files files(argv[3], [] { return string("of15_test"); }, fs::path(argv[5]) / "temp");
        std::atomic<bool> over = false;
        files.Map(argv[4], fs::path(argv[5]) / "map", [](int p) { std::printf("%d%%\n", p); }, [&](string e) { std::printf("done:%s\n", e.c_str()); over = true; });
        while (!over) usleep(1000);
        over = false;
        files.Picture(string("covers/") + argv[4], [&](string b) { std::printf("cover:%zu\n", b.size()); over = true; });
        while (!over) usleep(1000);
        return 0;
    }
    fs::path examples = argc > 1 ? argv[1] : "../../bscompstats/packages/mod/protocol/examples";
    TestClock();
    if (!fs::exists(examples)) { std::puts("core: ok, but the protocol's examples are not here"); return 0; }
    TestServerExamples(examples);
    TestGameExamples(examples);
    TestPicture(examples);
    TestReplay(examples);
    TestRecorder();
    TestDisk(fs::temp_directory_path() / ("onefifteen-test-" + std::to_string(getpid())));
    TestStopMap(fs::temp_directory_path() / ("onefifteen-stop-" + std::to_string(getpid())));
    std::puts("core: ok");
}
