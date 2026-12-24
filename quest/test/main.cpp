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
#include <random>
#include <set>

// their insides are tested too
#include "../core/Updates.hpp"
#include "../core/Play.cpp"
#define NO_MAIN
#include "../sim/main.cpp"

#include "../core/Files.hpp"
#include "../core/Frames.hpp"
#include "../game/StageShapes.hpp"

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
        // no picture and nothing said about one are the same
        std::function<void(rapidjson::Value&)> tidy = [&](rapidjson::Value& v) {
            if (v.IsArray()) for (auto& x : v.GetArray()) tidy(x);
            if (!v.IsObject()) return;
            if (auto p = v.FindMember("picture"); p != v.MemberEnd() && p->value.IsNull()) v.RemoveMember(p);
            for (auto& x : v.GetObject()) tidy(x.value);
        };
        if (m->type == "state" || m->type == "page") {
            // all of it, nulls and all
            want.RemoveMember("type");
            got.RemoveMember("ev");
            tidy(want);
            tidy(got);
            Yes(name + " is understood whole", m->type == "page" ? got == want : got["state"] == want);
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
    for (auto s : {R"({"type":"page"})", R"({"type":"page","at":null,"page":{"page":"home","live":[{"teams":[]},3],"tournaments":[null]}})", R"({"type":"page","at":{"page":"match"},"page":{"page":"match","match":{}}})",
                   R"({"type":"page","page":{"page":"tournament"}})", R"({"type":"welcome","site":[]})", R"({"type":"done"})"}) Seen(*ServerMessage::From(s));
    Yes("a page that makes no sense is gone", ServerMessage::From(R"({"type":"page","page":{"page":"match","match":{"teams":[]}}})")->page->page == "gone");
    Yes("a server says no more than it may", ServerMessage::From("{\"type\":\"page\",\"page\":{\"page\":\"home\",\"tournaments\":[" + [] { string s; for (int i = 0; i < 5000; i++) s += "{},"; return s; }() + "{}]}}")->page->tournaments.size() == 100);
    Yes("nothing to press without a match", !ServerMessage::From(R"({"type":"state","manage":{"after":1,"can":[{"action":"ban"}]}})")->state->manage);
    Yes("a match without two teams is none", !ServerMessage::From(R"({"type":"state","match":{"teams":[]}})")->state->match);
    ServerMessage::From("{\"type\":" + string(200000, '['));
}

// ------------------------------------------------------------ what we say

static void TestGameExamples(const fs::path& dir) {
    // made where they are said: net.py hears them. hello.old is what an earlier mod said
    std::set<string> seen{"game.hello.old", "game.link.new", "game.link.resume", "game.ping", "game.take", "game.unlink", "viewer.ping"};
    auto compare = [&](const string& name, const string& ours, bool older = false) {
        seen.insert(name);
        auto want = Json(ReadFile(dir / (name + ".json"))), got = Json(ours);
        // the same words from a mod that spoke 2
        if (older) want["protocol"] = Protocol;
        if (name == "game.look.nothing") { Yes(name, got == want); return; }
        // what is null in an example we leave out
        for (auto i = want.MemberBegin(); i != want.MemberEnd();) i = i->value.IsNull() ? want.RemoveMember(i) : i + 1;
        if (!(got == want)) std::printf("ours: %s\n", ours.c_str());
        Yes(name, got == want);
    };
    auto same = [&](const char* name, const string& ours, bool older = false) { compare(string("game.") + name, ours, older); };
    const string R = "run_0000000000000000000001";
    same("hello", Hello({"0.1.0", "pc", "1.40.8"}, Account{"76561190000000001", "Example"}, true, "", {}), true);
    same("hello.3", Hello({"0.3.0", "pc", "1.40.8"}, {}, true, "", {}));
    same("hello.again", Hello({"0.1.0", "quest", "1.40.8_7379"}, {}, false, R, {"run_0000000000000000000000"}), true);
    same("progress.downloading", Progress(R, "downloading", {}, 42));
    same("progress.loaded", Progress(R, "loaded"));
    same("progress.failed", Progress(R, "failed", "The map could not be downloaded."));
    same("live", Live{61.25, 402113, 431250, 118, 2, 0.93f, false, false}.Json(R));
    same("ready", ReadyUp(R, true));
    auto text = ReadFile(dir / "game.result.json");
    auto r = Result::From(text);
    Yes("a result is read back from the disk", r.has_value());
    same("result", r->Json());

    same("look.nothing", Look({}));
    same("look.home", Look(At{"home", ""}));
    same("look.tournament", Look(At{"tournament", "t1"}));
    same("look.match", Look(At{"match", "m1"}));
    const string U = "3f2b8c1e-5d47-4a0c-9b1e-6a7f0c2d9e11";
    auto act = [&](const char* action, MaybeText map, MaybeText run, int after) { same((string("act.") + action).c_str(), Act(U, "m1", Can{action, "", map, run, {}}, after)); };
    for (auto a : {"load", "restart", "close", "reopen"}) act(a, "pm2", {}, 7);
    for (auto a : {"start", "anyway", "stop"}) act(a, {}, R, 7);
    act("pick", "pm2", {}, 1);
    act("ban", "pm3", {}, 2);
    act("undo", {}, {}, 3);
    compare("viewer.watch", WatchMatch("m1", {}));
    compare("viewer.watch.again", WatchMatch("m1", {{R, "p1", 412}, {R, "p3", 0}}));
    compare("viewer.watch.numbers", WatchMatch("m1", {}, false));
    for (auto& f : fs::directory_iterator(dir)) {
        auto name = f.path().stem().string();
        if (f.path().extension() == ".json" && (!name.rfind("game.", 0) || !name.rfind("viewer.", 0))) Yes(name + " is said by nobody", seen.count(name));
    }
}

static void TestFeedExamples(const fs::path& dir) {
    auto count = 0;
    for (auto& f : fs::directory_iterator(dir)) {
        auto name = f.path().filename().string();
        if (name.rfind("feed.", 0)) continue;
        count++;
        auto text = ReadFile(f.path());
        auto want = Json(text);
        auto m = FeedMessage::From(text);
        Yes(name + " is read", m && m->type == want["type"].GetString());
        Write w(m->type.c_str());
        if (m->type == "watching") {
            w.Put("matchId", m->matchId);
            if (auto& r = m->run) {
                w.Open("run").Put("id", r->id).Put("mapId", r->mapId).Put("hash", r->hash).Put("difficulty", r->difficulty).Put("mode", r->mode).Put("attempt", r->attempt).Put("phase", r->phase);
                OrNull(w, "startAt", r->startAt);
                w.OpenList("players");
                for (auto& p : r->players) w.Open(nullptr).Put("id", p.id).Put("name", p.name).Put("teamId", p.teamId).Put("state", p.state).Put("online", p.online).Close();
                w.CloseList().Close();
            } else w.Put("run", nullptr);
        } else if (m->type == "numbers") {
            w.Put("at", m->time).Put("runId", m->runId).OpenList("players");
            for (auto& p : m->players)
                w.Open(nullptr).Put("playerId", p.playerId).Put("songTime", p.songTime).Put("score", p.score).Put("maxSoFar", p.maxSoFar).Put("combo", p.combo).Put("misses", p.misses)
                    .Put("health", std::round(p.health * 1000.0) / 1000).Put("failed", p.failed).Put("paused", p.paused).Close();
            w.CloseList();
        } else if (m->type == "pong") w.Put("t", m->t).Put("time", m->time);
        else w.Put("message", m->message);
        Yes(name + " is understood whole", Json(w.Done()) == want);
    }
    Yes("all kinds of them", count >= 5);
    for (auto s : {"", "[]", "{}", R"({"type":7})"}) Yes("no feed message", !FeedMessage::From(s));
    for (auto s : {R"({"type":"watching","run":[]})", R"({"type":"numbers","players":[1,{"score":1e99}]})", R"({"type":"watching","run":{"players":7}})"}) FeedMessage::From(s);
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

static Net::Bytes BytesOf(const string& s) { return {s.begin(), s.end()}; }

/// What was read, written again by the writer of the mod.
static Net::Bytes Again(const Piece& p) {
    static Picture none;
    Recorder::Made made(none, [] {}, [](auto&, auto) {});
    if (p.begin) made.begin = *p.begin;
    made.begin.runId = p.runId;
    made.seq = p.seq;
    Recorder::Chunk c;
    c.at = p.at;
    c.from = static_cast<float>(p.from);
    c.to = static_cast<float>(p.to);
    c.lasted = 1000;
    c.drawn = p.fps;
    for (auto& x : p.poses) c.frames.push_back({x.time, 90, true, x.places});
    c.notes = p.notes; c.numbers = p.numbers; c.walls = p.walls; c.heights = p.heights; c.pauses = p.pauses;
    return made.Batch(c, p.end.value_or(""));
}

static void TestReading(const fs::path& dir) {
    auto good = 0, bad = 0;
    for (auto& f : fs::directory_iterator(dir)) {
        auto name = f.path().filename().string();
        if (name.rfind("play.", 0) || f.path().extension() != ".bin") continue;
        auto file = ReadFile(f.path());
        auto p = Piece::Read(BytesOf(file));
        if (!name.rfind("play.bad.", 0)) {
            bad++;
            Yes(name + " is refused", !p);
            continue;
        }
        good++;
        Yes(name + " is read", p != nullptr);
        auto want = file;
        // the one with a section nobody knows: written again it is without
        if (name == "play.new-section.bin") {
            auto j = Json(ReadFile(dir / "play.new-section.json"));
            Picture none;
            Recorder::Made made(none, [] {}, [](auto&, auto) {});
            made.begin.runId = Read(&j)["runId"].Text();
            made.seq = static_cast<uint32_t>(Read(&j)["seq"].Int());
            auto b = made.Batch(ReadChunk(Read(&j)), Read(&j)["end"]["end"].Text());
            want = {b.begin(), b.end()};
            Yes("something is skipped", want.size() < file.size());
        }
        SameBytes(name + ", read and written again", Again(*p), want);
    }
    Yes("five of each", good >= 5 && bad >= 5);

    auto wrapped = BytesOf(ReadFile(dir / "viewer.batch.bin"));
    auto u = Unwrap(wrapped);
    Yes("a viewer's batch", u && u->first == "p1" && Piece::Read(u->second) != nullptr);
    Yes("not one", !Unwrap(Net::Bytes{2}) && !Unwrap(Net::Bytes{2, 9, 'a'}) && !Unwrap(Net::Bytes{2, 0, 1}) && !Unwrap(Net::Bytes{1, 1, 'a'}) && !Unwrap(Net::Bytes{2, 1, ' '}));

    // by hand: each of these spoils a good one
    auto first = BytesOf(ReadFile(dir / "play.first.bin")), middle = BytesOf(ReadFile(dir / "play.middle.bin"));
    auto spoilt = [&](const char* what, Net::Bytes b, auto how) { how(b); Yes(what, !Piece::Read(b)); };
    size_t at = 28 + middle[2];
    spoilt("ends before it begins", middle, [](auto& b) { b[20] = b[21] = b[22] = 0; b[23] = 0x80; });
    spoilt("closed at no time", middle, [](auto& b) { b[14] = 0xf0; b[15] = 0x7f; });
    spoilt("a run without a name", middle, [](auto& b) { b[2] = 0; });
    spoilt("a name with a space", middle, [](auto& b) { b[30] = ' '; });
    spoilt("too large", middle, [](auto& b) { b.resize(16385); });
    spoilt("last without an end", middle, [](auto& b) { b[1] = 1; });
    spoilt("the first, again and again", first, [](auto& b) { b[4] = 1; });
    spoilt("the same section twice", middle, [&](auto& b) { auto n = 3 + (b[at + 1] | b[at + 2] << 8); Net::Bytes one(b.begin() + at, b.begin() + at + n); b.insert(b.end(), one.begin(), one.end()); });
    auto text = string(first.begin(), first.end());
    for (auto [from, to] : {std::pair{"\"height\"", "\"heighx\""}, {"\"#a82020\"", "\"#a8202z\""}, {"\"hash\"", "\"hasx\""}, {"\"leftHanded\": false", "\"leftHanded\": fals3"}, {"\"leftHanded\":false", "\"leftHanded\":fals3"}}) {
        auto t = text;
        auto i = t.find(from);
        if (i == string::npos) continue;
        t.replace(i, string(from).size(), to);
        Yes(string("a beginning without ") + from, !Piece::Read(BytesOf(t)));
    }
}

/// A whole play of a map that is over, as the site makes it from a replay.
static void TestPlays(const fs::path& dir) {
    auto file = BytesOf(ReadFile(dir / "plays.bin"));
    auto text = ReadFile(dir / "plays.json");
    rapidjson::Document list;
    list.Parse(text.data(), text.size());
    auto all = Piece::All(file);
    Yes("a whole play is read", !all.empty() && list.IsArray() && all.size() == list.Size() && all.front()->begin && all.back()->last && all.back()->end);
    Net::Bytes again;
    Timeline line;
    for (size_t i = 0; i < all.size(); i++) {
        Read want(&list[static_cast<rapidjson::SizeType>(i)]);
        auto what = "plays: batch " + std::to_string(i) + ": ";
        auto n = [&](const char* k) { return static_cast<double>(list[static_cast<rapidjson::SizeType>(i)][k].Size()); };
        Yes(what + "whose", all[i]->runId == want["runId"].Text() && all[i]->seq == static_cast<uint32_t>(want["seq"].Int()));
        Is((what + "from").c_str(), all[i]->from, want["from"].Number());
        Is((what + "to").c_str(), all[i]->to, want["to"].Number());
        Is((what + "poses").c_str(), static_cast<double>(all[i]->poses.size()), n("poses"));
        Is((what + "notes").c_str(), static_cast<double>(all[i]->notes.size()), n("notes"));
        line.Add(std::move(all[i]), 0);
    }
    Yes("and shown from beginning to end", line.Ended() && line.From() <= 0 && line.Start() && !line.NumbersAt(-10) && line.NumbersAt(line.To()));
    auto refused = [](const string& what, const Net::Bytes& b) {
        // exactly as large as it is: one byte too far is seen
        auto exact = std::make_unique<uint8_t[]>(b.size());
        std::copy(b.begin(), b.end(), exact.get());
        Yes(what + ": refused", Piece::All({exact.get(), b.size()}).empty());
    };
    // (between two batches nothing is wrong with what is there: that all has come is the connection's to say)
    std::set<size_t> ends;
    for (size_t at = 0; at < file.size(); ends.insert(at)) at += 4 + (file[at] | file[at + 1] << 8 | file[at + 2] << 16);
    for (size_t n = 0; n < file.size(); n++) if (!ends.contains(n)) refused("cut off at " + std::to_string(n), {file.begin(), file.begin() + static_cast<long>(n)});
    for (auto n : {0x7f, 0x80, 0xff}) { auto b = file; b[3] = static_cast<uint8_t>(n); refused("an impossible length", b); }
    { auto b = file; b[0] = b[1] = b[2] = b[3] = 0; refused("a batch of nothing", b); }
    { auto b = file; b.insert(b.end(), file.begin(), file.end()); refused("twice", b); }
    size_t one = 4 + (file[0] | file[1] << 8 | file[2] << 16);
    refused("without its beginning", {file.begin() + static_cast<long>(one), file.end()});
    std::minstd_rand random(3);
    for (int i = 0; i < 20000; i++) {
        auto b = file;
        for (auto n = 1 + random() % 4; n--;) b[random() % b.size()] = static_cast<uint8_t>(random() >> 7);
        for (auto& p : Piece::All(b)) Yes("nothing half", p != nullptr);
    }
}

/// Any damage at all: an answer, never a crash, nothing read that is not there (run with the address sanitizer), and what is taken can be shown.
static void TestDamage(const fs::path& dir, int times) {
    std::vector<Net::Bytes> files;
    std::vector<string> texts;
    for (auto& f : fs::directory_iterator(dir)) {
        auto name = f.path().filename().string();
        if ((!name.rfind("play.", 0) || !name.rfind("viewer.batch", 0)) && f.path().extension() == ".bin") files.push_back(BytesOf(ReadFile(f.path())));
        if ((!name.rfind("server.page", 0) || !name.rfind("feed.", 0)) && f.path().extension() == ".json") texts.push_back(ReadFile(f.path()));
    }
    // several at once, too, in one: large and strange
    std::minstd_rand random(115);
    auto upTo = [&](size_t n) { return static_cast<size_t>(random()) % std::max<size_t>(n, 1); };
    auto taken = 0;
    std::vector<Block> blocks;
    for (int i = 0; i < times; i++) {
        auto b = files[upTo(files.size())];
        for (auto n = upTo(6); n--;) {
            if (b.empty()) break;
            auto at = upTo(b.size());
            switch (upTo(7)) {
                case 0: b[at] = static_cast<uint8_t>(random() >> 7); break;
                case 1: b[at] ^= static_cast<uint8_t>(1 << upTo(8)); break;
                case 2: b.resize(at); break;
                case 3: b.insert(b.end(), upTo(200), static_cast<uint8_t>(random() >> 9)); break;
                case 4: b.erase(b.begin() + at, b.begin() + std::min(b.size(), at + upTo(50))); break;
                case 5: for (auto k = at; k < std::min(b.size(), at + 4); k++) b[k] = upTo(2) ? 0xff : 0x80; break;
                default: b.insert(b.begin() + at, files[0].begin(), files[0].begin() + upTo(files[0].size())); break;
            }
        }
        // exactly as large as it is: one byte too far is seen
        auto exact = std::make_unique<uint8_t[]>(b.size());
        std::copy(b.begin(), b.end(), exact.get());
        std::span<const uint8_t> s(exact.get(), b.size());
        if (auto u = Unwrap(s)) s = u->second;
        auto head = Piece::Head(s);
        auto p = Piece::Read(s);
        Yes("nothing is whole without a header", !p || head);
        if (!p) continue;
        taken++;
        Timeline line;
        auto to = p->to, from = p->from;
        line.Add(std::move(p), 0);
        Places places;
        for (auto t : {from, (from + to) / 2, to, to + 1e6}) {
            line.PoseAt(t, places);
            line.NumbersAt(t);
            Lane::All(line, t, line.Start() ? line.Start()->jumpDistance : 0, static_cast<float>(upTo(100)), blocks);
            line.Notes(t - 1, t + 1, [&](const Note& n) { if (auto b = Lane::Full(n, t, 18, 16, 0)) blocks.push_back(*b); });
            for (auto& x : blocks) Yes("blocks are somewhere", std::isfinite(x.x) && std::isfinite(x.y) && std::isfinite(x.z) && std::isfinite(x.turn) && std::isfinite(x.size));
        }
    }
    Yes("some are fine all the same", taken > times / 50);
    for (int i = 0; i < times / 10; i++) {
        auto t = texts[upTo(texts.size())];
        for (auto n = 1 + upTo(4); n--;) {
            auto at = upTo(t.size());
            if (upTo(3)) t[at] = static_cast<char>(random() >> 7);
            else t.erase(at, upTo(40));
        }
        if (auto m = ServerMessage::From(t)) Seen(*m);
        FeedMessage::From(t);
    }
}

// ------------------------------------------------------------ watching

static std::unique_ptr<const Piece> Make(int seq, double from, double to, double at, std::vector<Note> notes = {}, bool last = false) {
    auto p = std::make_unique<Piece>();
    p->runId = "r";
    p->seq = static_cast<uint32_t>(seq);
    p->from = from;
    p->to = to;
    p->at = at;
    p->last = last;
    if (last) p->end = "clear";
    if (!seq) p->begin = Begin{.height = 1.8f, .jumpDistance = 18};
    for (auto t = from; t < to - 1e-9; t += 1 / 60.0) p->poses.push_back({static_cast<float>(t), {{static_cast<float>(t)}, {}, {}}});
    p->numbers.push_back({.time = static_cast<float>(from), .score = static_cast<uint32_t>(seq)});
    p->notes = std::move(notes);
    return p;
}

/// The stage's shapes: every triangle clockwise as seen from outside, or the game does not draw it.
static void TestShapes() {
    using namespace OneFifteen::Shapes;
    auto outward = [](const string& what, const Shape& s, const std::vector<int>& list, bool flat) {
        for (size_t i = 0; i < list.size(); i += 3) {
            auto a = s.at[list[i]], b = s.at[list[i + 1]], c = s.at[list[i + 2]];
            Point u{b.x - a.x, b.y - a.y, b.z - a.z}, v{c.x - a.x, c.y - a.y, c.z - a.z}, n{u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x};
            // (at a ball's ends some have no size)
            if (std::hypot(n.x, n.y, n.z) < 1e-7) continue;
            Yes(what + " outward", flat ? n.z < 0 : n.x * (a.x + b.x + c.x) + n.y * (a.y + b.y + c.y) + n.z * (a.z + b.z + c.z) > 0);
        }
    };
    for (auto& s : {Box(.44f, .44f, .36f, .05f), Box(1, 1, 1, 0), Ball(.2f)}) { outward("front", s, s.front, false); outward("sides", s, s.sides, false); }
    for (auto& s : {Round(-.2f, .1f), Flat({{-.36f, .38f, 0}, {.36f, .38f, 0}, {0, .06f, 0}})}) outward("a sign", s, s.front, true);

    auto near = [](const string& what, Point p, double x, double y, double z) { Yes(what + ": " + std::to_string(p.x) + " " + std::to_string(p.y) + " " + std::to_string(p.z), std::hypot(p.x - x, p.y - y, p.z - z) < 1e-4); };
    // a quarter turn to the right: what was ahead is at the right
    near("turned", Mat::At(Place{.x = 1, .y = 2, .z = 3, .qy = static_cast<float>(M_SQRT1_2), .qw = static_cast<float>(M_SQRT1_2)}) * Point{0, 0, 1}, 2, 2, 3);
    // down: what was ahead is below
    near("downwards", Mat::At(Place{.qx = static_cast<float>(M_SQRT1_2), .qw = static_cast<float>(M_SQRT1_2)}) * Point{0, 0, 1}, 0, -1, 0);
    near("one after the other", Mat::At(Point{1, 0, 0}) * Mat::At(Point{0, 2, 0}, {3, 3, 3}) * Point{1, 1, 1}, 4, 5, 3);
    auto a = 90 * M_PI / 180;
    near("a block that is turned", Mat::At(Block{.x = 1, .turn = 90, .size = 2}) * Point{0, -1, 0}, 1 + 2 * std::sin(a), 0, 0);
    for (auto i = 0; i < 4; i++) {
        auto s = Lane::At(i, 4);
        auto m = Mat::At(s);
        near("a lane is where it stands", m * Point{}, s.x, s.y, s.z);
        auto far = m * Point{0, 0, Lane::Far};
        Yes("away from the viewer, and higher", std::abs(std::atan2(far.x, far.z) - std::atan2(s.x, s.z)) < 1e-4 && std::abs(far.y - s.y - .2 * Lane::Far * std::sin(8 * M_PI / 180)) < 1e-4);
        auto right = m * Point{1, 0, 0};
        Yes("its right is the viewer's", right.x > s.x && std::abs(right.y - s.y) < 1e-5);
    }
    std::array<Places, Lane::Trail> was{};
    for (int i = 0; i < Lane::Trail; i++) was[i].left = {.x = static_cast<float>(i)};
    TrailPoints t;
    Trail(was, false, t);
    near("the newest is the longest", t[0], 0, 0, .4);
    near("the oldest has no width", t[Lane::Trail * 2 - 2], Lane::Trail - 1, 0, 1);
    for (auto v : TrailTriangles()) Yes("a corner of it", v >= 0 && v < static_cast<int>(t.size()));
}

/// In the map itself: the same numbers as on PC.
static void TestFull() {
    Is("they stand around the middle", Lane::FullX(0, 4), -5.4); Is("one alone in it", Lane::FullX(0, 1), 0); Is("two", Lane::FullX(1, 2), 1.8);
    Is("nobody's height", Lane::Lift({.height = 0}), 0); Is("tall", Lane::Lift({.height = 2}), .1); Is("a child", Lane::Lift({.height = 1}), -.2); Is("a giant", Lane::Lift({.height = 9}), .6);
    Note n{.time = 10, .noteTime = 10, .end = Note::Good, .color = 1, .lane = 2, .layer = 1, .direction = 2};
    const float jump = 20, speed = 10;
    Yes("not before it comes", !Lane::Full(n, 8.99, jump, speed, 0));
    auto b = Lane::Full(n, 9.0, jump, speed, 0);
    Yes("from half the jump distance", b && b->what == Block::Arrow && b->side == 1 && !b->faded);
    Is("far", b->z, 10.65); Is("its line", b->x, .3); Is("its row", b->y, .85); Is("small at first", b->size, .05); Is("and upright", b->turn, 0);
    b = Lane::Full(n, 9.95, jump, speed, .1f);
    Is("near", b->z, 1.15); Is("turned", b->turn, -90); Is("whole", b->size, 1); Is("risen", b->y, 1.5 - .65 * .05 * .05);
    Yes("cut: gone at once", !Lane::Full(n, 10, jump, speed, 0));
    n.end = Note::Miss;
    b = Lane::Full(n, 10.5, jump, speed, 0);
    Yes("missed: on past them", b && b->z < -4); Yes("and gone", !Lane::Full(n, 10.7, jump, speed, 0));
    n.direction = 8; Yes("any direction", Lane::Full(n, 9.5, jump, speed, 0)->what == Block::Dot);
    n.lane = 1700; Is("far out in the map: at the edge of its own lane", Lane::Full(n, 9.5, jump, speed, 0)->x, .9); n.lane = -9; Is("and on the other side", Lane::Full(n, 9.5, jump, speed, 0)->x, -.9); n.lane = 2;
    n.gameplay = 3; Yes("a link", Lane::Full(n, 9.5, jump, speed, 0)->what == Block::Link);
    n.color = -1; Yes("a bomb", Lane::Full(n, 9.5, jump, speed, 0)->what == Block::Bomb);
}

static void TestFits() {
    auto png = [](uint32_t w, uint32_t h) {
        string s("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", 16);
        for (auto n : {w, h}) for (int i = 24; i >= 0; i -= 8) s += static_cast<char>(n >> i);
        return s + string(20, 0);
    };
    auto jpeg = [](int w, int h) { return string("\xff\xd8\xff\xe0\0\4\1\2\xff\xc4\0\3\x9\xff\xc2\0\x11\x8", 18) + static_cast<char>(h >> 8) + static_cast<char>(h) + static_cast<char>(w >> 8) + static_cast<char>(w) + string(20, 0); };
    Yes("proper pictures", Fits(png(128, 128)) && Fits(png(4096, 4096)) && Fits(jpeg(400, 400)) && Fits(jpeg(1500, 900)));
    Yes("a small file with a huge picture in it", !Fits(png(50000, 50000)) && !Fits(png(UINT32_MAX, 1)) && !Fits(png(UINT32_MAX, UINT32_MAX)) && !Fits(png(0, 5)) && !Fits(jpeg(65535, 65535)));
    Yes("no picture we know", !Fits("") && !Fits(string(100, 0)) && !Fits("\xff\xd8" + string(100, '\xff')) && !Fits("<svg xmlns='http://www.w3.org/2000/svg'/>"));
    for (int i = 0; i < 20000; i++) {
        auto p = jpeg(400, 400);
        for (auto n = 1 + random() % 5; n--;) p[2 + random() % (p.size() - 2)] = static_cast<char>(random() >> 7);
        // (from the heap, exactly as long as it is, so that a look beyond its end is found)
        std::vector<char> b(p.begin(), p.begin() + static_cast<long>(random() % (p.size() + 1)));
        Fits({b.data(), b.size()});
    }
}

static void TestTimeline() {
    Timeline line;
    Places p;
    Yes("nothing yet", !line.Any() && !line.PoseAt(0, p) && !line.NumbersAt(0) && !line.Drop());
    for (int i = 0; i < 40; i++) line.Add(Make(i, i * .25, (i + 1) * .25, i * 250, {Note{.time = i * .25f + .02f, .noteTime = i * .25f, .end = Note::Good}}), i);
    Yes("in order", line.Next() == 40 && !line.Ended() && line.From() == 0 && line.To() == 10);
    for (auto t : {0.0, .1234, 1.0, 3.7071, 9.98}) { Yes("a pose", line.PoseAt(t, p)); Is("between two", p.head.x, t, .001); }
    Is("before the first", (line.PoseAt(-5, p), p.head.x), 0);
    Is("after the last", (line.PoseAt(50, p), p.head.x), 9.983, .01);
    Is("numbers of then", line.NumbersAt(3.3)->score, 13);
    Yes("none before the first", !line.NumbersAt(-1));
    auto notes = 0;
    line.Notes(1, 2, [&](const Note& n) { notes++; Yes("only those", n.noteTime >= 1 && n.noteTime <= 2); });
    Is("notes of a second", notes, 5);
    // a game can send what no map has: the viewer's own must not come to a stop over it
    Timeline crowd;
    std::vector<Block> many;
    crowd.Add(Make(0, 0, .25, 0, std::vector<Note>(5000, Note{.time = .1f, .noteTime = .1f, .end = Note::Good})), 0);
    Lane::All(crowd, 0, 18, 16, many);
    Is("no more blocks than a lane has room for", static_cast<double>(many.size()), Lane::MostBlocks);
    auto size = line.Size();
    for (int i = 0; i < 10; i++) line.Drop();
    Yes("smaller", line.Size() < size && *line.Oldest() == 2.75);
    Is("what was so before stays", line.NumbersAt(1)->score, 9);
    while (line.Drop()) {}
    Yes("the newest stays", line.Any() && line.To() == 10 && !line.Oldest());
    line.Skip(40, false);
    line.Add(Make(41, 10.25, 10.5, 0), 0);
    Yes("a hole", line.Next() == 42 && line.PoseAt(10.1, p));
    Is("nothing is made up in it", p.head.x, 9.983, .01);
    line.Skip(42, true);
    Yes("the last one counts even unread", line.Ended());

    // the long way round is not taken
    Timeline turn;
    auto two = Make(0, 0, .01, 0);
    auto q = std::make_unique<Piece>(*two);
    q->poses = {{0, {{.qw = 1}, {}, {}}}, {.1f, {{.qw = -1}, {}, {}}}};
    turn.Add(std::move(q), 0);
    turn.PoseAt(.05, p);
    Is("the same turn by its other name", std::abs(p.head.qw), 1);

    for (auto i = 0; i < 4; i++) { auto s = Lane::At(i, 4); Is("all as far away", std::hypot(s.x, s.z), 2.85); Yes("above the board", s.y == 1.42f && s.tilt == 8 && std::abs(s.x) < 1.1); }
    Note n{.time = 5.02f, .noteTime = 5, .end = Note::Good, .color = 1, .lane = 2, .layer = 0, .direction = 1};
    Yes("not there yet", !Lane::At(n, 4.4, 18, 16, 0));
    auto b = Lane::At(n, 4.75, 18, 16, 0);
    Yes("on its way", b && b->what == Block::Arrow && b->side == 1 && !b->faded);
    Is("at the map's speed", b->z, .65 + .25 * 16);
    Is("in its lane", b->x, .3);
    b = Lane::At(n, 5, 18, 16, 0);
    Is("at its height", b->y, .85);
    Is("cut downwards", b->turn, 0);
    b = Lane::At(n, 5.1, 18, 16, 0);
    Yes("a flash where it was cut", b && b->what == Block::Flash && std::abs(b->z - (.65 - .02 * 16)) < .001 && b->size < .8f && b->size > 0);
    Yes("and gone", !Lane::At(n, 5.2, 18, 16, 0));
    n.end = Note::Miss;
    b = Lane::At(n, 5.2, 18, 16, 0);
    Yes("a missed one goes on, slower", b && b->faded && b->size < .5f && std::abs(b->z - (.65 - .02 * 16 - .18 * .3 * 16)) < .001);
    Yes("until it is gone", !Lane::At(n, 5.33, 18, 16, 0));
    n.end = Note::Good;
    Yes("the lane is shorter than its way", !Lane::At(n, 4.61, 18, 16, 0) && Lane::At(n, 4.62, 18, 16, 0)->size < .2f);
    Is("up is the other way round", *Lane::Turn(0), 180);
    Yes("a dot has no way", !Lane::Turn(8));
    // "down" turned by the angle is where the arrow points
    int ways[8][2] = {{0, 1}, {0, -1}, {-1, 0}, {1, 0}, {-1, 1}, {1, 1}, {-1, -1}, {1, -1}};
    for (int d = 0; d < 8; d++) {
        auto r = *Lane::Turn(d) * M_PI / 180;
        Yes("direction " + std::to_string(d), std::lround(std::sin(r) * 1.2) == ways[d][0] && std::lround(-std::cos(r) * 1.2) == ways[d][1]);
    }
    // no step that is not smooth, on the way in
    n = {.time = 10, .noteTime = 10, .end = Note::Good, .color = 0, .lane = 1, .layer = 2, .direction = 4};
    std::optional<Block> was;
    for (auto t = 9.4; t < 10; t += 1 / 90.0) if (auto x = Lane::At(n, t, 18, 16, 0)) { Yes("smooth", !was || (x->z < was->z && std::abs(x->turn - was->turn) < 40)); was = x; }
    n.end = Note::Bad;
    Yes("a bad cut", Lane::At(n, 10.05, 18, 16, 0)->what == Block::BadFlash);
    n.end = Note::Bomb; n.color = -1;
    Yes("a bomb", Lane::At(n, 9.9, 18, 16, 0)->what == Block::Bomb);
}

/// The song time that is shown, for a whole song and whatever may happen in it. `server` runs an hour ahead of `now`.
static void TestPictureClock() {
    constexpr double Hour = 3600000;
    struct Player { double to = 0, at = 0, came = 0; bool playing = true, any = false; };
    struct Show {
        PictureClock clock;
        std::vector<Player> players;
        double now = 1000, last = 0, fastest = 0, slowest = 9;
        int jumps = 0;
        explicit Show(int n) : players(n) {}
        /// A frame of 1/90 s. `sends`: whether a batch of a player's arrives now; the song began at 1000.
        void Run(double seconds, const std::function<double(int, double)>& closed) {
            for (auto until = now + seconds * 1000; now < until; now += 1000 / 90.0) {
                for (size_t i = 0; i < players.size(); i++) {
                    auto& p = players[i];
                    // the song time up to which their batches are here, in quarters
                    auto to = std::floor(closed(static_cast<int>(i), (now - 1000) / 1000) * 4) / 4;
                    if (to > p.to) { p.to = to; p.at = 1000 + to * 1000 + Hour; p.came = now; p.any = true; }
                }
                std::vector<Reach> r;
                for (auto& p : players) if (p.any) r.push_back({0, p.to, p.at, p.came, p.playing});
                auto before = clock.Time();
                clock.Frame(now, now + Hour, r);
                if (!before || !clock.Time()) continue;
                auto step = (*clock.Time() - *before) * 90;
                if (std::abs(step) > 1.5) jumps++;
                else { fastest = std::max(fastest, step); slowest = std::min(slowest, step); }
                Yes("never back", step > -.001);
                auto end = 0.0;
                for (auto& p : players) end = std::max(end, p.to);
                Yes("never beyond what is there", *clock.Time() <= end + 1e-9);
            }
        }
        double Behind() const { return (now - 1000) / 1000 - *clock.Time(); }
        void Fresh() { fastest = 0; slowest = 9; jumps = 0; }
    };
    auto live = [](int, double t) { return t - .1; };
    {
        Show s(2);
        s.Run(60, live);
        Is("ten seconds behind", s.Behind(), 10, .2);
        Yes("evenly", s.jumps == 0 && s.fastest <= 1.031 && s.slowest >= .969);
        // the line is gone for eight seconds: nobody sees it
        s.Fresh();
        s.Run(8, [](int, double) { return 59.9; });
        s.Run(20, live);
        Yes("a gap of 8 seconds is not seen", s.jumps == 0 && s.slowest >= .969 && s.fastest <= 1.031);
        // one of them is behind: the others go on
        s.Run(20, [](int i, double t) { return i ? 80 : t - .1; });
        Is("one who lags holds nobody up", s.Behind(), 10, .2);
        // one leaves, the other plays to the end at 120
        s.players[1].playing = false;
        s.Run(20, [](int i, double t) { return i ? 80 : std::min(120.0, t - .1); });
        s.players[0].playing = false;
        s.Run(1, [](int i, double) { return i ? 80 : 120; });
        Yes("not over before it is shown", !s.clock.Over());
        s.Run(10, [](int i, double) { return i ? 80 : 120; });
        Yes("then over, at its end", s.clock.Over() && *s.clock.Time() == 120);
    }
    {
        // gone for longer than there is to show: it stands, and then goes on where it stood
        Show s(1);
        s.Run(30, live);
        s.Run(18, [](int, double) { return 29.9; });
        Is("stands at the end", *s.clock.Time(), 29.75, .01);
        s.Run(20, live);
        Is("and comes to where it should be", s.Behind(), 10, .3);
    }
    {
        // someone who comes late, to a song that is 90 seconds old and comes at 30 seconds of it a second
        Show s(1);
        s.now += 90000;
        s.Run(3, [](int, double t) { return std::min(t, (t - 90) * 30); });
        Yes("not shown racing by", !s.clock.Time());
        s.Run(10, live);
        Yes("begins where it should", s.jumps == 0);
        Is("late, and ten seconds behind", s.Behind(), 10, .3);
    }
    {
        // somebody stands still for twenty seconds, and says so
        Show s(1);
        auto pause = [&](double at) { for (int i = 0; i < 90 * 20; i++) { s.now += 1000 / 90.0; s.players[0].at = s.now + Hour; s.players[0].came = s.now; std::vector<Reach> r{{0, at, s.now + Hour, s.now, true}}; auto was = *s.clock.Time(); s.clock.Frame(s.now, s.now + Hour, r); Yes("a pause shows nothing twice", *s.clock.Time() >= was - 1e-9 && *s.clock.Time() <= at); } };
        s.Run(30, live);
        pause(29.75);
        Yes("and room is kept", *s.clock.Time() < 29.75 - 5);
    }
    for (auto wrong : {-60000.0, 60000.0}) {
        // a game whose clock is wrong by a minute, either way
        PictureClock c;
        auto last = 0.0, off = 0.0;
        for (auto now = 0.0; now < 75000; now += 1000 / 90.0) {
            auto to = std::floor(now / 250) / 4;
            std::vector<Reach> r{{0, to, to * 1000 + wrong, to * 1000 + 60, true}};
            c.Frame(now, now, r);
            if (now > 50000) { off = std::max(off, std::abs((*c.Time() - last) * 90 - 1)); Is("still ten seconds behind", *c.Time(), now / 1000 - 10, .5); }
            last = c.Time().value_or(0);
        }
        Yes("and evenly", off < .031);
    }
    {
        // one came back half a minute late and plays from the beginning: the first counts, and after it the other, from where they are
        PictureClock c;
        for (auto now = 0.0; now < 60000; now += 1000 / 90.0) {
            auto a = std::clamp(std::floor(now / 250) / 4, 0.0, 40.0), b = std::clamp(std::floor((now - 30000) / 250) / 4, 0.0, 40.0);
            std::vector<Reach> r{{0, a, a * 1000, a * 1000, a < 40}};
            if (b > 0) r.push_back({0, b, 30000 + b * 1000, 30000 + b * 1000, true});
            c.Frame(now, now, r);
            if (std::abs(now - 39000) < 6) Is("the first counts", *c.Time(), 29, .3);
        }
        Is("then the other", *c.Time(), 20, .3);
    }
    PictureClock none;
    none.Frame(0, 0, {});
    Yes("nobody", !none.Time() && !none.Over());
    // everything was over before we came
    PictureClock late;
    std::vector<Reach> done{{0, 5, 0, 0, false}};
    for (int i = 0; i < 90 * 6; i++) late.Frame(i * 1000 / 90.0, 0, done);
    Yes("what is over is shown from its beginning", late.Over());
}

// ------------------------------------------------------------ other sites

static void TestHosts(const fs::path& temp) {
    for (auto [typed, want] : {std::pair{"example.org", "example.org"}, {" Example.ORG \n", "example.org"}, {"https://example.org", "example.org"}, {"https://example.org/", "example.org"}, {"example.org:8443", "example.org:8443"},
                               {"example.org:443", "example.org"}, {"example.org:0443", "example.org"}, {"a-b.example.org", "a-b.example.org"}, {"10.0.0.5:3000", "10.0.0.5:3000"}, {"localhost:3000", "localhost:3000"},
                               {"[::1]:3000", "[::1]:3000"}, {"[::1]", "[::1]"}, {"localhost:80", "localhost"}, {"BS.treyo.dev", "bs.treyo.dev"}, {"bs.treyo.dev:443", "bs.treyo.dev"}}) {
        auto got = Sites::Clean(typed);
        Yes(string("taken: ") + typed + " as " + got.value_or("nothing"), got == string(want));
        // whatever it is, the address is on that host and no other
        auto u = Net::Url::From(Sites::AddressOf(*got));
        Yes("its address", u.HostHeader() == want && u.path == "/mod/ws" && u.tls == !Net::IsHere(u.host));
    }
    for (string typed : {string(), string(" "), string("https://"), string("http://example.org"), string("ws://example.org"), string("wss://example.org"), string("https://https://example.org"), string("user@example.org"), string("user:pass@example.org"),
                         string("example.org/path"), string("example.org//"), string("example.org?x"), string("example.org#x"), string("example.org\\x"), string("example.org:"), string("example.org:0"), string("example.org:65536"), string("example.org:123456"),
                         string("example.org:80:80"), string("example.org:+80"), string("exa mple.org"), string("example.org\nevil.org"), string("example..org"), string(".example.org"), string("example.org."), string("-a.org"), string("a-.org"), string("a_b.org"),
                         string("žofie.org"), string("[::2]"), string("[::1"), string("::1"), string("%65xample.org"), string("../results"), string(".."), string("a\0b.org", 7), string(64, 'a') + ".org", [] { string s; for (int i = 0; i < 30; i++) s += "abcdefgh."; return s + "org"; }()})
        Yes("refused: " + typed, !Sites::Clean(typed));
    Yes("only this device goes without encryption", Sites::AddressOf("localhost.evil.org") == "wss://localhost.evil.org/mod/ws" && Sites::AddressOf("127.0.0.1.evil.org") == "wss://127.0.0.1.evil.org/mod/ws" && Sites::AddressOf("10.0.0.5") == "wss://10.0.0.5/mod/ws"
        && Sites::AddressOf("localhost:3000") == "ws://localhost:3000/mod/ws" && Sites::AddressOf("[::1]") == "ws://[::1]/mod/ws");
    for (auto bad : {"ws://example.org/mod/ws", "http://example.org/x", "ws://user@localhost/", "wss://localhost@example.org/mod/ws", "wss://exam ple.org/", "wss://a.org\\@b.org/", "ftp://a.org/", "wss://", "https://a.org/x\r\nX: y", "https://a.org/a b"}) {
        auto refused = false;
        try { Net::Url::From(bad); } catch (const Net::Error&) { refused = true; }
        Yes(string("no address of ours: ") + bad, refused);
    }

    fs::create_directories(temp);
    std::ofstream(temp / "sites.txt") << "example.org\nhttp://bad.org\n\nEXAMPLE.org\r\nlocalhost:3000\nuser@x.org\nbs.treyo.dev\n";
    std::ofstream(temp / "site.txt") << "nowhere.org";
    Pretend game;
    std::vector<string> made;
    auto make = [&](const fs::path& dir, const string& server) { made.push_back(dir.string() + " " + server); return std::make_unique<Session>(game, Session::Setup{.dir = dir, .server = server, .mod = {"0.1.0", "quest", "1"}}); };
    {
        Sites s(temp, make);
        Yes("the list as written by hand", s.All() == std::vector<string>{"bs.treyo.dev", "example.org", "localhost:3000"});
        Yes("a site that is not in the list is not gone to, and ours keeps its files", s.Host() == "bs.treyo.dev" && made.back() == temp.string() + " wss://bs.treyo.dev/mod/ws");
        std::set<fs::path> folders;
        for (auto h : {"bs.treyo.dev", "example.org", "example.org:3000", "[::1]", "[::1]:3000", "localhost", "localhost:3000"}) folders.insert(s.Folder(h));
        Yes("each has its own folder", folders.size() == 7 && s.Folder("example.org:8443") == temp / "sites" / "example.org_8443");
        Yes("no host", !s.Add("http://x.org") && s.All().size() == 3);
        Yes("not one that is not there", !s.Use("x.org") && !s.Remove("x.org") && !s.Remove("bs.treyo.dev"));
        s.Session().Disk().SaveKey("of15_ours");
        auto moved = 0;
        s.Moved = [&] { moved++; };
        Yes("gone to", s.Use("example.org") && !s.CanMove() && !s.Use("localhost:3000"));
        for (auto from = Clock::Local(); !moved && Clock::Local() - from < 3000; usleep(1000)) s.Tick();
        Yes("a session of its own", moved == 1 && s.Session().Disk().Key().empty() && s.Session().KeyFor("wss://bs.treyo.dev/mod/ws").empty());
        s.Session().Disk().SaveKey("of15_theirs");
        Yes("each key for its own site only", s.Session().KeyFor("wss://example.org/mod/ws") == "of15_theirs" && s.Session().KeyFor("wss://bs.treyo.dev/mod/ws").empty() && s.Session().KeyFor("wss://example.org:1/mod/ws").empty());
    }
    Yes("on the disk, each in its place", ReadFile(temp / "device.key") == "of15_ours" && ReadFile(temp / "sites/example.org/device.key") == "of15_theirs" && ReadFile(temp / "site.txt") == "example.org\n" && ReadFile(temp / "sites.txt") == "example.org\nlocalhost:3000\n");
    {
        Sites s(temp, make);
        Yes("still there after a new start", s.Host() == "example.org" && s.Session().Disk().Key() == "of15_theirs");
    }
    fs::remove_all(temp);

    // the sound of a map, for whoever watches
    Yes("a sound's name", Watch::SoundFile(R"({"_songFilename":"song.egg"})") == "song.egg" && Watch::SoundFile(R"({"version":"4.0.0","audio":{"songFilename":"a b.ogg"}})") == "a b.ogg");
    for (auto bad : {R"({"_songFilename":"../x"})", R"({"_songFilename":"a\\b"})", R"({"_songFilename":7})", "x", R"({"_songFilename":".."})"}) Yes("not a path", Watch::SoundFile(bad).empty());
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
    Yes("its sum", Net::Sha256({reinterpret_cast<const uint8_t*>(file.data()), file.size()}) == Json(ReadFile(dir / "replay.kept.json"))["sha256"].GetString());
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

static string Slurp(const fs::path& p) { std::ifstream f(p, std::ios::binary); return {std::istreambuf_iterator<char>(f), {}}; }
static void Spill(const fs::path& p, const string& s) { std::ofstream(p, std::ios::binary) << s; }
static bool Holds(const string& s, std::string_view what) { return s.find(what) != string::npos; }

static void TestLog(const fs::path& temp) {
    using L = LogFile;
    auto now = temp / "log.txt", before = temp / "log.1.txt";
    auto line = [](std::string_view s) { return L::Line(L::Info, 1798056000123, s); };
    Yes("a line", line("a\r\nb\n") == "2026-12-23T20:00:00.123Z INFO  a\n    b\n" && L::Line(L::Warn, 0, "x") == "1970-01-01T00:00:00.000Z WARN  x\n" && L::Line(L::Error, 0, "x") == "1970-01-01T00:00:00.000Z ERROR x\n");
    Yes("no longer than 4000, and whole letters", line(string(3999, 'a') + "\xc3\xa9" + "b") == line(string(3999, 'a')) && line(string(5000, 'a')) == line(string(4000, 'a')));
    Yes("what is no text", line("a\xff\x1b[1m\xc3") == line("a? [1m?") && line("\xc3\xa9 \xf0\x9f\x98\x80") == line("\xc3\xa9 ? ").substr(0, 31) + "\xc3\xa9 \xf0\x9f\x98\x80\n");

    auto clean = [](string s) { return L::Clean(std::move(s), "secret-key", "com.beatgames.beatsaber"); };
    Yes("the key", clean("a secret-key,secret-key b") == "a ...,... b");
    Yes("any key of ours", clean("k of15_abcdefgh-_1, of15_abc") == "k ..., of15_abc");
    Yes("a bearer", clean("Authorization: Bearer abc.def\nbEARER x Bearer ") == "Authorization: Bearer ...\nbEARER ... Bearer ...");
    Yes("what is above the game", clean("in \"/sdcard/ModData/com.beatgames.beatsaber/Mods/x\" (/storage/emulated/0\\ModData/com.beatgames.beatsaber)") == "in \".../com.beatgames.beatsaber/Mods/x\" (.../com.beatgames.beatsaber)");
    Yes("but no address, nor the name alone", clean("https://a.b/com.beatgames.beatsaber com.beatgames.beatsaber") == "https://a.b/com.beatgames.beatsaber com.beatgames.beatsaber");
    Yes("whose computer", clean("/home/anna/x.cpp:3 C:\\Users\\Ben\\y /Users/cleo") == "/home/.../x.cpp:3 C:\\Users\\...\\y /Users/...");

    {
        L log;
        log.Add(L::Info, "said before there is a file");
        log.Open(temp);
        log.Add(L::Warn, "a warning");
        for (auto i = 0; i < 3; i++) log.Add(L::Info, "again");
        log.Flush(1000);
        auto s = Slurp(now);
        Yes("written while it goes on", s.find("said before") < s.find("WARN  a warning") && Holds(s, "a warning"));
        log.Close();
    }
    auto s = Slurp(now);
    Yes("the same is counted", Holds(s, "(the same 2 more times)") && s.ends_with("INFO  closed\n") && !Holds(s, "Last time"));
    { L log; log.Open(temp); log.Add(L::Info, "second"); log.Sleeps(true); log.Add(L::Info, "from another thread"); log.Flush(1000); }
    Yes("closed well", !Holds(Slurp(now), "Last time") && Holds(Slurp(before), "said before"));
    { L log; log.Open(temp); log.Add(L::Info, "third"); log.Sleeps(true); log.Sleeps(false); log.Flush(1000); }
    Yes("ended while it slept", Holds(Slurp(now), "INFO  Last time the game was ended while it slept"));
    { L log; log.Open(temp); log.Add(L::Info, "fourth"); log.Flush(1000); }
    Yes("a crash", Slurp(now).find("WARN  Last time the game ended without closing") == 99 && Slurp(now).find("fourth") != string::npos);
    { L log; log.Open(temp); log.Add(L::Info, "fifth"); log.Close(); }
    Yes("those before it", Holds(Slurp(before), "fourth") && Holds(Slurp(temp / "log.2.txt"), "third") && Holds(Slurp(temp / "log.4.txt"), "said before") && !fs::exists(temp / "log.5.txt"));

    {
        L log(2000, 3000);
        log.Open(temp);
        for (auto i = 0; i < 100; i++) log.Add(L::Info, "line " + std::to_string(i));
        log.Add(L::Warn, "still said");
        for (auto i = 0; i < 100; i++) log.Add(L::Error, "wrong " + std::to_string(i));
        log.Close();
    }
    s = Slurp(now);
    Yes("full", s.size() > 3000 && s.size() < 3200 && Holds(s, "only warnings") && Holds(s, "still said") && !Holds(s, "line 99") && Holds(s, "wrong 1\n") && !Holds(s, "wrong 99") && s.ends_with("closed\n"));

    // many threads at once: every line, each in the order it was said by its own
    {
        L log;
        log.Open(temp);
        std::vector<std::thread> all;
        for (auto t = 0; t < 8; t++) all.emplace_back([&, t] { for (auto i = 0; i < 500; i++) log.Add(L::Info, "t" + std::to_string(t) + " " + std::to_string(i)); });
        for (auto& t : all) t.join();
        log.Close();
    }
    s = Slurp(now);
    std::array<int, 8> next{};
    auto order = true;
    for (size_t i = 0; (i = s.find("INFO  t", i)) != string::npos;) { i += 7; auto t = s[i] - '0'; order &= std::atoi(s.c_str() + i + 2) == next[t]++; }
    Yes("from eight threads", order && std::all_of(next.begin(), next.end(), [](int n) { return n == 500; }));

    // what is sent
    Yes("ids", L::IsId(NewId()) && !L::IsId("") && !L::IsId("../maps") && !L::IsId("00000000-0000-4000-8000-00000000000A") && !L::IsId("00000000-0000-4000-8000-0000000000000"));
    L log;
    log.Open(temp);
    log.Add(L::Info, "newest secret-key");
    log.Flush(1000);
    Yes("a start's first line", Slurp(now).find(" INFO  Start " + log.Id() + "\n") == 24);
    auto all = log.Starts();
    std::set<string> ids;
    for (auto& a : all) ids.insert(a.id);
    Yes("all of them, the newest last", log.Turned() && all.size() == 8 && all[7].id == log.Id() && all[7].file == now && all[7].size == Slurp(now).size() && all[6].file == before && ids.size() == 8);
    uint64_t size = 0;
    Yes("whole, without the key", L::Whole(now, "secret-key", "", size) == L::Clean(Slurp(now), "secret-key", "") && size == Slurp(now).size() && L::Whole(now, "secret-key", "", size).ends_with("newest ...\n"));
    string noise;
    std::minstd_rand r{5};
    for (auto i = 0; i < 700000; i++) noise += static_cast<char>(r());
    Spill(before, noise);
    fs::rename(temp / "log.2.txt", temp / "two");
    fs::create_directories(temp / "log.2.txt");
    Spill(temp / "log.3.txt", "2026-12-23T20:00:00.000Z INFO  Start ../../../../../../../../../../../../x\n");
    Yes("what is no log of ours is none", log.Starts().size() == 5);
    auto whose = [&](const string& s) { Spill(temp / "whose", s); return L::Whose(temp / "whose"); };
    auto is = [&](const string& s) { return line("This is " + s); };
    Yes("whose it is", whose(line("x") + is("Erin (x) (p1), match m1") + line("y")) == "p1" && whose(is("Erin (p1), match") + is("B (p2), match, another game is in use") + line("z")) == "p2" && whose(is("(p1), match (p3), match m1")) == "p3");
    Yes("nobody's", whose("").empty() && whose(line("x")).empty() && whose(line("a\nThis is Erin (p1), match")).empty() && whose(is("Erin (), match") + is("Erin (p 1), match") + is("Erin")).empty() && whose(noise).empty() && L::Whose(temp / "none").empty());
    auto a = L::Whole(before, "", "", size);
    Yes("noise becomes text", size == noise.size() && a.find('\0') == string::npos && a.find('\xff') == string::npos);
    Yes("nothing there", L::Whole(temp / "log.2.txt", "", "", size).empty() && L::Whole(temp / "none", "", "", size).empty());
    for (auto i = 0; i < 12; i++) { L l; l.Open(temp / "many"); l.Close(); }
    Yes("ten before it, and no more", fs::exists(temp / "many" / "log.10.txt") && !fs::exists(temp / "many" / "log.11.txt"));
    fs::remove_all(temp);
    fs::create_directories(temp.parent_path());
    Spill(temp, "no folder");
    { L log; log.Open(temp); log.Add(L::Info, "nowhere"); log.Close(); Yes("nowhere to write", log.Starts().empty()); }
    fs::remove(temp);
}

static void TestFrames() {
    Frames f(1000), none;
    Yes("no frames", none.Tell() == "none");
    for (auto i = 0; i < 1000; i++) f.Add(i == 500 ? 60 : i == 600 ? 25 : 10 + (i % 3) * .1f, i / 100.f);
    f.Add(100, 10);
    auto s = f.Tell();
    Yes("told: " + s, s == "1001, the middle 10.10 ms, the longest 100.0 ms, over twice the middle 2, over four times 1; the longest at 10.0 s (100.0 ms), 5.0 s (60.0 ms), 6.0 s (25.0 ms), 0.0 s (10.2 ms), 0.1 s (10.2 ms); the middle is of the first 1000");
}

/// The same cases as in pc/test/BesideTests.cs, and the guard.
static void TestBeside() {
    auto P = [](const char* team, int score, bool failed = false, bool waiting = false) { WatchPlayer p; p.teamId = team; p.score = score; p.failed = failed; p.waiting = waiting; return p; };
    using All = std::vector<WatchPlayer>;
    auto ranks = [](const All& all) { string s; for (size_t i = 0; i < all.size(); i++) s += (i ? " " : "") + std::to_string(Standing::Rank(all, i, {})); return s; };
    Yes("by score", ranks({P("a", 10), P("a", 30), P("b", 20), P("b", 5)}) == "3 1 2 4");
    Yes("the same score is the same place", ranks({P("a", 10), P("b", 10), P("b", 5)}) == "1 1 3");
    Yes("who is not known has none and takes none", ranks({P("a", 10), P("b", 90, false, true), P("b", 5)}) == "1 0 2");
    Yes("alone is not first", ranks({P("a", 10), P("b", 0, false, true)}) == "0 0");
    Yes("No Fail halves it", ranks({P("a", 100, true), P("b", 60)}) == "2 1");
    Yes("nobody is first before anybody has hit anything", ranks({P("a", 0), P("b", 0)}) == "0 0" && ranks({P("a", 0), P("b", 5)}) == "2 1");
    Yes("in words", Standing::Place(0).empty() && Standing::Place(1) == "1st" && Standing::Place(2) == "2nd" && Standing::Place(3) == "3rd" && Standing::Place(4) == "4th");
    auto lead = [](const All& all) { return Standing::Lead(all, "a", "b", {}); };
    Yes("ahead, and level", lead({P("a", 10), P("a", 30), P("b", 20), P("b", 5)}) == 15 && lead({P("a", 10), P("b", 10)}) == 0);
    Yes("behind, not known, nobody there", lead({P("a", 10), P("b", 25)}) == -15 && !lead({P("a", 10), P("b", 25, false, true)}) && !lead({P("a", 10)}));
    // the numbers of a real match, whose fails count in full: "Count down 321". By score with fails halved the first team would be 551,968 ahead, and it lost
    auto real = [](const char* mode, bool full, std::optional<double> perfect, double padding = 0.03) {
        Match m;
        m.scoring = Scoring{mode, full, padding, 80, 10};
        for (auto id : {"m", "other"}) { auto& x = m.maps.emplace_back(); x.id = id; x.perfectAcc = x.id == "m" ? perfect : 0.5; }
        return Deciding(m, "m");
    };
    auto R = [&](const char* team, int score, double accuracy, bool failed = false) { auto p = P(team, score, failed); p.accuracy = accuracy; return p; };
    auto leads = [](const All& all, const Deciding& by) { auto n = *Standing::Lead(all, "a", "b", by); return std::to_string(n) + " " + Standing::Ahead(n, by); };
    All map{R("a", 912784, 0.6522518, true), R("a", 1315894, 0.9403038), R("b", 1184460, 0.8463844, true), R("b", 1256176, 0.8976308, true)};
    Yes("an older server: scores, fails halved", leads(map, Deciding(Match(), "m")) == "551968 551,968");
    Yes("fails in full", leads(map, real("ACCURACY", true, {})) == "-211958 211,958");
    Yes("match points: " + leads(map, real("MATCH_POINTS", true, 0.9741418)), leads(map, real("MATCH_POINTS", true, 0.9741418)) == "-60 0.60 pts");
    Yes("without a perfect accuracy the same leads; with fails halved the other", *Standing::Lead(map, "a", "b", real("MATCH_POINTS", true, {})) < 0 && *Standing::Lead(map, "a", "b", real("MATCH_POINTS", false, 0.9741418)) > 0);
    string places;
    for (size_t i = 0; i < map.size(); i++) places += std::to_string(Standing::Rank(map, i, real("MATCH_POINTS", true, {})));
    Yes("places with fails in full", places == "4132");
    All top{R("a", 930, 0.93), R("a", 930, 0.93), R("b", 990, 0.99), R("b", 865, 0.865)};
    Yes("more score and still behind", leads(top, {}) == "5 5" && leads(top, real("MATCH_POINTS", true, 0.98)) == "-55 0.55 pts");
    Yes("level only when level", leads({R("a", 9, 0.9), R("b", 9, 0.9)}, real("MATCH_POINTS", true, 0.98)) == "0 0.00 pts" && leads({R("a", 9, 0.90001), R("b", 9, 0.9)}, real("MATCH_POINTS", true, 0.98)) == "1 0.01 pts");
    Yes("a curve that is none: by score", !real("MATCH_POINTS", true, 0.98, 0).points && !real("MATCH_POINTS", true, 0.98, NAN).points && !real("SOMETHING", true, 0.98).points);
    Yes("points", Standing::Points(1234567) == "1,234,567" && Standing::Points(0) == "0" && Standing::Points(999) == "999" && Standing::Points(1000) == "1,000" && Standing::Points(INT32_MAX) == "2,147,483,647");

    auto spots = [](const char* you, std::vector<const char*> run) {
        std::vector<RunPlayer> all;
        for (string id : run) { auto& p = all.emplace_back(); p.id = id; p.teamId = id.substr(0, 1); }
        string s;
        for (auto& x : Beside::Spots(all, you)) s += (s.empty() ? "" : " ") + x.who.id + std::to_string(x.at);
        return s;
    };
    Yes("own team on the left, the other on the right", spots("a1", {"a1", "a2", "b1", "b2"}) == "a2-1 a10 b11 b22");
    Yes("for the second team too", spots("b2", {"a1", "a2", "b1", "b2"}) == "b1-1 b20 a11 a22");
    Yes("one against one, alone, not in it", spots("a1", {"a1", "b1"}) == "a10 b11" && spots("a1", {"a1"}) == "a10" && spots("x", {"a1", "b1"}).empty());
    Yes("no more than there is room for", spots("a1", {"a1", "a2", "a3", "b1", "b2", "b3"}) == "a2-1 a10 b11 b22");

    Past past;
    WatchPlayer o;
    Yes("nothing yet", !past.At(5, o));
    for (int i = 0; i < 5000; i++) past.Add(i * 0.25, i * 100, i * 200, i / 10, i > 4990);
    Yes("the last known before that moment", past.At(1200.1, o) && o.score == 480000 && o.accuracy == 0.5 && o.misses == 480 && !o.failed);
    Yes("the newest", past.At(9999, o) && o.score == 499900 && o.failed);
    Yes("so long ago that it is not kept", !past.At(1, o));
    past.Clear();
    Yes("from the beginning again", !past.At(9999, o));
    // everybody's scores of one moment
    using S = Beside::Shown;
    Yes("the button goes off, scores, lanes, off", Beside::Next(S::Off) == S::Scores && Beside::Next(S::Scores) == S::Lanes && Beside::Next(S::Lanes) == S::Off);
    Yes("scores for who has not chosen", Beside::Of("") == S::Scores && Beside::Of("what") == S::Scores);
    for (auto x : {S::Off, S::Scores, S::Lanes}) Yes("kept as a word", Beside::Of(Beside::Word(x)) == x);
    auto none = std::nan("");
    using Steps = std::vector<std::pair<double, std::vector<double>>>;
    auto steps = [](const Steps& all) {
        Together g;
        string s;
        for (auto& [own, others] : all) { auto on = g.Step(own, others); s += (s.empty() ? "" : " ") + string(on ? "" : "=") + std::to_string(g.At()); }
        return s;
    };
    Yes("moments", Together::Slot(.3) == 3 && Together::Slot(1.1) == 11 && Together::Slot(.299) == 2 && Together::Slot(-.05) == -1);
    Yes("the newest that everybody's are known of", steps({{5, {4.9, 4.8}}, {5.1, {4.9, 4.9}}, {5.2, {5, 4.9}}}) == "48 49 =49");
    Yes("who is far behind is not waited for, and it never goes back", steps({{5, {4.8, 3.6}}, {5.2, {5, 3.6}}, {5.3, {5.1, 4.9}}, {5.4, {5.2, 5.2}}}) == "36 50 =50 52");
    Yes("nobody known", steps({{5, {none, none}}, {5.1, {none, 4.9}}, {none, {9}}}) == "50 =50 =50");
    Together tg;
    tg.Step(5, std::vector{4.9});
    Yes("whose are known, and who has ended", tg.Has(4.9, true) && !tg.Has(4.8, true) && tg.Has(3, false) && !tg.Has(none, false));
    Past fast;
    Yes("none told yet", std::isnan(fast.Newest()));
    for (int i = 0; i < 100; i++) fast.Add(i * .1 + .007, i, 100, 0, false);
    auto same = true;
    for (int i = 0; i < 100; i++) same = same && fast.At(Together::End(i), o) && o.score == i;
    Yes("each moment gives what was told in it", same && Together::Slot(fast.Newest()) == 99);
    Late late;
    Yes("nothing to tell of", late.Tell() == "never shown");
    for (int i = 0; i < 200; i++) {
        late.Known(i, i * 100);
        late.Known(i, i * 100 + 50);
        if (i >= 2) late.Showed(i - 1, (i - 1) * 100 + (i % 10 == 0 ? 155 : 95));
    }
    late.Showed(3, 99999);
    Yes("how late", late.Tell() == "shown 198 times, half within 100 ms, 95 of 100 within 160 ms");
    auto r = Beside::Rehearsal();
    std::set<int> ends;
    auto n = 0;
    r.Notes(0, 2, [&](const Note& x) { n++; ends.insert(x.end); });
    Yes("the rehearsal has all there is", r.Start() && n == 24 && ends.size() == 4 && r.To() == 2);

    // when a guard lets go, in seconds, of a song whose frames take `ms` from second 20 on for so many seconds. 0: never
    auto lets = [](double rate, double before, double ms, double seconds) {
        Guard g(rate);
        for (auto t = 0.0; t < 60000;) {
            auto f = t >= 20000 && t < 20000 + seconds * 1000 ? ms : before;
            t += f;
            if (g.Slow(f)) return t / 1000;
        }
        return 0.0;
    };
    Yes("a headset that keeps up, or nearly", !lets(90, 11.1, 11.1, 40) && !lets(90, 11.1, 12.5, 40) && !lets(72, 13.9, 15, 40));
    Is("half the frames: after two seconds", lets(90, 11.1, 22.2, 40), 22.75, 1.25);
    Yes("a hitch is not enough", !lets(90, 11.1, 22.2, .8) && !lets(90, 11.1, 60, .12) && !lets(72, 13.9, 30000, 1));
    Is("slow from the start: not in the first seconds", lets(90, 22.2, 22.2, 0), 8.05, 1.05);
    Yes("no headset, nothing to compare with", !lets(0, 40, 40, 40));
}

/// The picture's clock two seconds behind, and a song that is on is given everything without a wait.
static void TestBesideClock() {
    PictureClock c;
    for (auto t = 0.0; t < 20000; t += 11.1) {
        Reach r{0, std::floor(t / 250) / 4, std::floor(t / 250) * 250, std::floor(t / 250) * 250 + 40, true};
        if (t > 300) c.Frame(t, t, {&r, 1}, Beside::Behind);
    }
    Is("two seconds behind", 20 - c.Time().value_or(0), 2, .1);
}

static void TestChoice(const fs::path& temp) {
    fs::create_directories(temp);
    auto file = temp / "beside.txt";
    { Choice c(file); Yes("not chosen", c.Word().empty() && !fs::exists(file)); c.Set("lanes"); Yes("at once", c.Word() == "lanes"); }
    { Choice c(file); Yes("kept", c.Word() == "lanes"); c.Set("off"); }
    { Choice c(file); Yes("off is kept too", c.Word() == "off"); c.Set("scores"); c.Set("off"); c.Set("scores"); }
    { Choice c(file); Yes("the last one counts", c.Word() == "scores"); }
    Spill(file, "\x01nonsense");
    Yes("nonsense is no choice", Choice(file).Word().empty());
}

static void TestUpdates(const fs::path& temp) {
    string newer;
    for (auto v : {"0.1.1", "0.2.0", "1.0.0", "0.1.10", "0.1.0", "0.0.9", "0.1", "0.1.1-beta", "", "0.1.+2", "0.1. 2", "9999999.0.0", "0..1", ".1.1", "0.1.1.", "0.1.1.1"}) newer += Updates::Newer(v, "0.1.0") ? '1' : '0';
    Yes("what is newer", newer == "1111000000000000");
    Yes("by number, not by letter", Updates::Newer("0.1.10", "0.1.9") && !Updates::Newer("0.1.9", "0.1.10") && !Updates::Newer("0.1.1", "nonsense"));

    // the first starts of a new version
    auto dir = temp / "own", file = temp / "mods" / "libonefifteen.so";
    fs::create_directories(dir);
    fs::create_directories(file.parent_path());
    auto get = [](const fs::path& p) { std::ifstream f(p, std::ios::binary); return string(std::istreambuf_iterator<char>(f), {}); };
    auto put = [&](const char* trial) { Spill(file, "new"); Spill(dir / "update-before.bin", "old"); Spill(dir / "update-trial.txt", trial); };
    auto a = Updates::Begins(dir, file, "0.1.1");
    Yes("nothing new", !a.off && a.said.empty());
    put("0.1.1 0\n");
    Yes("twice it may try", !Updates::Begins(dir, file, "0.1.1").off && !Updates::Begins(dir, file, "0.1.1").off && get(file) == "new");
    Yes("then the one before is back", Updates::Begins(dir, file, "0.1.1").off && get(file) == "old" && get(dir / "update-refused.txt") == "0.1.1\n" && !fs::exists(dir / "update-trial.txt"));
    Yes("and is no trial", !Updates::Begins(dir, file, "0.1.0").off && get(file) == "old");
    put("0.1.1 2\n");
    Yes("another version was put there by hand", !Updates::Begins(dir, file, "0.1.0").off && get(file) == "new" && !fs::exists(dir / "update-trial.txt"));
    put("0.1.1 2\n");
    fs::remove(dir / "update-before.bin");
    Yes("nothing to go back to", !Updates::Begins(dir, file, "0.1.1").off && get(file) == "new");
    put("0.1.1 rubbish\n");
    Yes("a file that makes no sense", !Updates::Begins(dir, file, "0.1.1").off);
}

int main(int argc, char** argv) {
    // for net.py: key, what was signed, signature
    if (argc > 4 && string(argv[1]) == "signed") {
        auto get = [](const char* p) { std::ifstream f(p, std::ios::binary); return string(std::istreambuf_iterator<char>(f), {}); };
        try { std::printf("yes %s\n", Updates::Release::From(get(argv[3]), get(argv[4]), argv[2]).version.c_str()); } catch (const std::exception& e) { std::printf("no: %s\n", e.what()); }
        return 0;
    }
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
    // and a play: certificates, server, place in the match, player, folder
    if (argc > 6 && string(argv[1]) == "play") {
        if (*argv[2]) Net::Trust({argv[2]});
        Log::Warn = [](std::string_view s) { std::printf("%s\n", string(s).c_str()); };
        Files files(argv[3], [] { return string("of15_test"); }, fs::path(argv[6]) / "temp");
        std::atomic<int> open = 5;
        for (int i = 0; i < 5; i++) files.Play(argv[4], argv[5], [&](auto all) { std::printf("play:%zu\n", all.size()); open--; });
        while (open) usleep(1000);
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
    fs::path examples = argc > 1 ? argv[1] : "../site/packages/mod/protocol/examples";
    TestClock();
    if (!fs::exists(examples)) { std::puts("core: ok, but the protocol's examples are not here"); return 0; }
    TestServerExamples(examples);
    TestGameExamples(examples);
    TestFeedExamples(examples);
    TestPicture(examples);
    TestReading(examples);
    TestPlays(examples);
    auto times = getenv("DAMAGE");
    TestDamage(examples, times ? std::atoi(times) : 20000);
    TestFits();
    TestTimeline();
    TestFull();
    TestShapes();
    TestPictureClock();
    TestBeside();
    TestBesideClock();
    TestUpdates(fs::temp_directory_path() / ("onefifteen-updates-" + std::to_string(getpid())));
    TestChoice(fs::temp_directory_path() / ("onefifteen-choice-" + std::to_string(getpid())));
    TestReplay(examples);
    TestRecorder();
    TestFrames();
    TestLog(fs::temp_directory_path() / ("onefifteen-log-" + std::to_string(getpid())));
    TestHosts(fs::temp_directory_path() / ("onefifteen-sites-" + std::to_string(getpid())));
    TestDisk(fs::temp_directory_path() / ("onefifteen-test-" + std::to_string(getpid())));
    TestStopMap(fs::temp_directory_path() / ("onefifteen-stop-" + std::to_string(getpid())));
    std::puts("core: ok");
}
