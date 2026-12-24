#include "Messages.hpp"

#include <algorithm>

namespace OneFifteen::Core {
    static Named ReadNamed(Read r) { return {r["id"].Text(), r["name"].Text()}; }

    static Team ReadTeam(Read r) {
        Team t{ReadNamed(r), r["color"].Text(), r["color2"].Text(), r["logo"].OptText(), r["picture"].OptText(), r["wins"].Int(), {}};
        r["players"].Each([&](Read p) { t.players.push_back({ReadNamed(p), p["avatar"].OptText(), p["picture"].OptText()}); });
        return t;
    }

    static MatchMap ReadMap(Read r) {
        MatchMap m;
        static_cast<Named&>(m) = ReadNamed(r);
        m.hash = r["hash"].Text();
        m.difficulty = r["difficulty"].Text();
        m.mode = r["mode"].Text();
        m.label = r["label"].Text();
        m.status = r["status"].Text();
        m.artist = r["artist"].OptText();
        m.mapper = r["mapper"].OptText();
        m.category = r["category"].OptText();
        m.teamId = r["teamId"].OptText();
        m.winnerId = r["winnerId"].OptText();
        m.bpm = r["bpm"].Number();
        m.duration = r["duration"].Number();
        m.order = r["order"].OptWhole();
        m.played = r["played"].Yes();
        m.plays = r["plays"].Texts();
        m.matchMapId = r["matchMapId"].OptText();
        m.perfectAcc = r["perfectAcc"].OptNumber();
        r["lineups"].EachField([&](Text team, Read players) { m.lineups[team] = players.Texts(); });
        r["scores"].Each([&](Read s) { m.scores.push_back({s["playerId"].Text(), s["teamId"].Text(), s["accuracy"].Number()}); });
        return m;
    }

    static Match ReadMatch(Read r) {
        Match m;
        static_cast<Named&>(m) = ReadNamed(r);
        m.state = r["state"].Text();
        m.winnerId = r["winnerId"].OptText();
        m.scheduledAt = r["scheduledAt"].OptWhole();
        r["teams"].Each([&](Read t) { m.teams.push_back(ReadTeam(t)); });
        if (auto t = r["turn"]) m.turn = Turn{t["teamId"].Text(), t["action"].Text(), t["waitingForMapId"].OptText()};
        r["maps"].Each([&](Read x) { m.maps.push_back(ReadMap(x)); });
        if (auto s = r["scoring"]) m.scoring = Scoring{s["mode"].Text(), s["doubleFails"].Yes(), s["padding"].Number(), s["slope"].Number(), s["perfectPoints"].Number()};
        return m;
    }

    static Run ReadRun(Read r) {
        Run n;
        n.id = r["id"].Text();
        n.mapId = r["mapId"].Text();
        n.hash = r["hash"].Text();
        n.difficulty = r["difficulty"].Text();
        n.mode = r["mode"].Text();
        n.phase = r["phase"].Text();
        n.waitingFor = r["waitingFor"].OptText();
        n.attempt = r["attempt"].Int();
        n.mine = r["mine"].Yes();
        n.enter = r["enter"].Yes();
        n.noFail = r["noFail"].Yes();
        n.autoStart = r["autoStart"].OptYes();
        n.startAt = r["startAt"].OptWhole();
        r["players"].Each([&](Read p) {
            n.players.push_back({ReadNamed(p), p["teamId"].Text(), p["state"].Text(), p["error"].OptText(), p["online"].Yes(), p["percent"].OptWhole(), p["waived"].OptYes(), p["readied"].OptYes()});
        });
        return n;
    }

    static std::optional<Manage> ReadManage(Read r) {
        constexpr size_t Most = 200;
        if (!r) return {};
        Manage m{r["after"].Int(), {}};
        r["can"].Each([&](Read c) { if (m.can.size() < Most) m.can.push_back({c["action"].Text(), c["label"].Text(), c["mapId"].OptText(), c["runId"].OptText(), c["sure"].OptText()}); });
        return m;
    }

    static std::shared_ptr<const State> ReadState(Read r) {
        auto s = std::make_shared<State>();
        s->rev = r["rev"].Whole();
        auto y = r["you"];
        s->you = {y["id"].Text(), y["name"].Text(), y["avatar"].OptText(), y["teamId"].OptText(), y["teamName"].OptText(), y["teamColor"].OptText()};
        s->active = r["active"].Yes();
        if (auto e = r["event"]) s->event = ReadNamed(e);
        // the screens count on two teams
        if (auto m = r["match"]) if (auto match = ReadMatch(m); match.teams.size() == 2) s->match = std::move(match);
        if (auto n = r["run"]) s->run = ReadRun(n);
        s->stopped = r["stopped"].Texts();
        if (s->match) s->manage = ReadManage(r["manage"]);
        return s;
    }

    static Card ReadCard(Read r) {
        Card c;
        static_cast<Named&>(c) = ReadNamed(r);
        c.state = r["state"].Text();
        c.winnerId = r["winnerId"].OptText();
        c.scheduledAt = r["scheduledAt"].OptWhole();
        r["teams"].Each([&](Read t) { c.teams.push_back(ReadTeam(t)); });
        c.live = r["live"].Yes();
        c.mine = r["mine"].Yes();
        return c;
    }

    static std::shared_ptr<const Page> ReadPage(Read at, Read r) {
        // no more than the protocol allows: another site's server is not ours to trust
        constexpr size_t MostTournaments = 100, MostLive = 20, MostMatches = 200;
        auto p = std::make_shared<Page>();
        p->at = {at["page"].Text(), at["id"].Text()};
        p->page = r["page"].Text();
        auto tournament = [](Read t) { return Tournament{ReadNamed(t), t["picture"].OptText(), t["live"].Int(), t["matches"].Int(), t["mine"].Yes(), t["manage"].Yes(), t["playable"].Yes()}; };
        // the screens count on two teams
        auto cards = [](Read list, size_t most) {
            std::vector<Card> all;
            list.Each([&](Read c) { if (all.size() < most) if (auto card = ReadCard(c); card.teams.size() == 2) all.push_back(std::move(card)); });
            return all;
        };
        if (p->page == "home") {
            r["tournaments"].Each([&](Read t) { if (p->tournaments.size() < MostTournaments) p->tournaments.push_back(tournament(t)); });
            p->live = cards(r["live"], MostLive);
        } else if (p->page == "tournament") {
            p->tournament = tournament(r["tournament"]);
            p->matches = cards(r["matches"], MostMatches);
        } else if (p->page == "match") {
            p->tournament = tournament(r["tournament"]);
            p->match = ReadMatch(r["match"]);
            if (p->match->teams.size() != 2) { p->match.reset(); p->page = "gone"; return p; }
            if (auto n = r["run"]) p->run = ReadRun(n);
            p->manage = ReadManage(r["manage"]);
        } else p->page = "gone";
        return p;
    }

    const Team* Match::TeamOf(const MaybeText& team) const {
        for (auto& t : teams) if (team && t.id == *team) return &t;
        return nullptr;
    }
    const MatchMap* Match::MapOf(const MaybeText& map) const {
        for (auto& m : maps) if (map && m.id == *map) return &m;
        return nullptr;
    }
    bool Site::Can(std::string_view what) const { return std::find(can.begin(), can.end(), what) != can.end(); }
    bool State::Stopped(const Text& runId) const { return std::find(stopped.begin(), stopped.end(), runId) != stopped.end(); }

    std::optional<ServerMessage> ServerMessage::From(std::string_view json) {
        rapidjson::Document d;
        if (!Parse(d, json)) return {};
        Read r(&d);
        ServerMessage m;
        m.type = r["type"].Text();
        if (m.type.empty()) return {};
        m.linked = r["linked"].Yes();
        m.counted = r["counted"].Yes();
        m.time = r["time"].Whole();
        m.expiresAt = r["expiresAt"].Whole();
        m.t = r["t"].Number();
        m.message = r["message"].OptText();
        m.linkId = r["linkId"].OptText();
        m.secret = r["secret"].OptText();
        m.code = r["code"].OptText();
        m.by = r["by"].OptText();
        m.key = r["key"].OptText();
        m.player = r["player"].OptText();
        m.id = r["id"].OptText();
        m.reason = r["reason"].OptText();
        m.runId = r["runId"].OptText();
        m.next = r["next"].OptWhole();
        m.ok = r["ok"].Yes();
        m.error = r["error"].OptText();
        if (m.type == "state") m.state = ReadState(r);
        else if (m.type == "page") m.page = ReadPage(r["at"], r["page"]);
        else if (auto s = r["site"]; s && m.type == "welcome") m.site = Site{s["name"].Text(), s["can"].Texts()};
        return m;
    }

    Text Result::Json() const {
        return Write("result").Put("id", id).Put("runId", runId).Put("end", end).Put("hash", hash).Put("score", score).Put("maxScore", maxScore)
            .Put("shownScore", shownScore).Put("failed", failed).Put("modifiers", modifiers).Put("goodCuts", goodCuts).Put("badCuts", badCuts)
            .Put("misses", misses).Put("bombs", bombs).Put("walls", walls).Put("maxCombo", maxCombo).Put("pauses", pauses).Put("songTime", songTime)
            .Put("startedAt", startedAt).Put("endedAt", endedAt).Done();
    }

    std::optional<Result> Result::From(std::string_view json) {
        rapidjson::Document d;
        if (!Parse(d, json)) return {};
        Read r(&d);
        Result o;
        o.id = r["id"].Text();
        o.runId = r["runId"].Text();
        o.end = r["end"].Text();
        o.hash = r["hash"].Text();
        o.score = r["score"].Int();
        o.maxScore = r["maxScore"].Int();
        o.shownScore = r["shownScore"].Int();
        o.failed = r["failed"].Yes();
        o.modifiers = r["modifiers"].Texts();
        o.goodCuts = r["goodCuts"].Int();
        o.badCuts = r["badCuts"].Int();
        o.misses = r["misses"].Int();
        o.bombs = r["bombs"].Int();
        o.walls = r["walls"].Int();
        o.maxCombo = r["maxCombo"].Int();
        o.pauses = r["pauses"].Int();
        o.songTime = r["songTime"].Number();
        o.startedAt = r["startedAt"].Whole();
        o.endedAt = r["endedAt"].Whole();
        if (o.id.empty() || o.runId.empty()) return {};
        return o;
    }

    Text Live::Json(const Text& runId) const {
        return Write("live").Put("runId", runId).Put("songTime", std::round(songTime * 1000) / 1000).Put("score", score).Put("maxSoFar", maxSoFar)
            .Put("combo", combo).Put("misses", misses).Put("health", std::round(health * 10000.0) / 10000).Put("failed", failed).Put("paused", paused).Done();
    }

    Text Hello(const Mod& mod, const std::optional<Account>& account, bool fresh, const Text& runId, const std::vector<Text>& unsent) {
        Write w("hello");
        w.Put("protocol", Protocol).Open("mod").Put("version", mod.version).Put("platform", mod.platform).Put("gameVersion", mod.gameVersion).Close();
        if (account) w.Open("account").Put("id", account->id).Put("name", account->name).Close();
        w.Put("fresh", fresh);
        if (!runId.empty()) w.Put("runId", runId);
        return w.Put("unsent", unsent).Done();
    }

    Text Progress(const Text& runId, const char* state, const MaybeText& error, std::optional<int> percent) {
        return Write("progress").Put("runId", runId).Put("state", state).Put("error", error).Put("percent", percent).Done();
    }

    Text Look(const std::optional<At>& at) {
        Write w("look");
        if (!at) return w.Put("at", nullptr).Done();
        w.Open("at").Put("page", at->page);
        if (!at->id.empty()) w.Put("id", at->id);
        return w.Close().Done();
    }

    Text Act(const Text& id, const Text& matchId, const Can& can, int after) {
        Write w("act");
        w.Put("id", id).Put("matchId", matchId).Put("action", can.action).Put("mapId", can.mapId).Put("runId", can.runId);
        if (can.action == "pick" || can.action == "ban" || can.action == "undo") w.Put("after", after);
        return w.Done();
    }

    Text ReadyUp(const Text& runId, bool ready) { return Write("ready").Put("runId", runId).Put("ready", ready).Done(); }

    // ------------------------------------------------------------ watching

    std::optional<FeedMessage> FeedMessage::From(std::string_view json) {
        rapidjson::Document d;
        if (!Parse(d, json)) return {};
        Read r(&d);
        FeedMessage m;
        m.type = r["type"].Text();
        if (m.type.empty()) return {};
        m.matchId = r["matchId"].Text();
        m.runId = r["runId"].Text();
        m.message = r["message"].OptText();
        m.t = r["t"].Number();
        m.time = m.type == "numbers" ? r["at"].Whole() : r["time"].Whole();
        if (auto n = r["run"]) m.run = ReadRun(n);
        r["players"].Each([&](Read p) {
            FeedNumbers n;
            n.playerId = p["playerId"].Text();
            n.songTime = p["songTime"].Number();
            n.score = p["score"].Int();
            n.maxSoFar = p["maxSoFar"].Int();
            n.combo = p["combo"].Int();
            n.misses = p["misses"].Int();
            n.health = static_cast<float>(p["health"].Number());
            n.failed = p["failed"].Yes();
            n.paused = p["paused"].Yes();
            m.players.push_back(std::move(n));
        });
        return m;
    }

    Text WatchMatch(const Text& matchId, const std::vector<Have>& have, bool picture) {
        Write w("watch");
        w.Put("matchId", matchId).OpenList("have");
        for (auto& h : have) w.Open(nullptr).Put("runId", h.runId).Put("playerId", h.playerId).Put("next", h.next).Close();
        w.CloseList();
        if (!picture) w.Put("picture", false);
        return w.Done();
    }
}
