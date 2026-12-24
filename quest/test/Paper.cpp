// The same parts as game/Parts.cpp, drawing SVG, as pc/paper/Paper.cs does for the PC mod: test/paper.py compares the two, so that both mods
// show the same. And the words and the choice of screen, checked without looking.
//   screens                                              only the words
//   screens <screens.json> <letters.json> <out folder>   every screen too
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iterator>

#include "../look/Desk.hpp"
#include "../look/Screens.hpp"

using namespace OneFifteen;
using namespace OneFifteen::Core;
using std::string;
static int bad = 0;

// ------------------------------------------------------------ drawing

static std::map<char32_t, float> letters;
static std::filesystem::path covers;
static std::vector<string> cut, wrong;
/// Which of the things that can be pressed is pointed at, counted as they are drawn.
static int touches = 0, pointed = 0;
/// What can be pressed on the screen that was drawn last: what it says, and what it does.
static std::vector<std::pair<string, std::function<void()>>> pressable;

static string N(float v) {
    char s[32];
    std::snprintf(s, sizeof s, "%.3f", v);
    string t = s;
    while (t.back() == '0') t.pop_back();
    if (t.back() == '.') t.pop_back();
    return t == "-0" ? "0" : t;
}
static string Escape(const string& s) {
    string t;
    for (auto c : s) t += c == '&' ? "&amp;" : c == '<' ? "&lt;" : string(1, c);
    return t;
}
static bool Has(char16_t c) { return letters.contains(c) || (c >= 0x3000 && c < 0xA000); }
static std::vector<string> Signs(const string& s) {
    std::vector<string> all;
    for (auto c : s)
        if ((c & 0xC0) == 0x80 && !all.empty()) all.back() += c;
        else all.emplace_back(1, c);
    return all;
}

namespace OneFifteen {
    struct Thing {
        bool on = true;
        float x = 0, y = 0, w = 0, h = 0;
        std::vector<Thing*> inside;
        virtual ~Thing() = default;
        virtual void Draw(string& to) = 0;
        template <class T> static T& As(const Piece& p) { return static_cast<T&>(*p.it); }
    };

    struct AGroup : Thing {
        float scale = 1;
        void Draw(string& to) override {
            to += "<g transform=\"translate(" + N(x) + " " + N(y) + ") scale(" + N(scale) + ")\">";
            for (auto p : inside) if (p->on) p->Draw(to);
            to += "</g>\n";
        }
    };
    template <class T> static std::unique_ptr<Thing> In(Group& g, T t) {
        auto p = std::make_unique<T>(std::move(t));
        Thing::As<AGroup>(g).inside.push_back(p.get());
        return p;
    }

    struct ABox : Thing {
        Color color;
        float round = 0;
        Corners corners = Corners::All;
        string art, hash;
        bool upsideDown = false, dark = false, cover = false, photo = false;

        string Path() const {
            auto R = [&](Corners a, Corners b) { return Has(corners, a) && Has(corners, b) ? std::min(round, std::min(w, h) / 2) : 0; };
            auto a = R(Corners::Top, Corners::Left), b = R(Corners::Top, Corners::Right), c = R(Corners::Bottom, Corners::Right), d = R(Corners::Bottom, Corners::Left);
            auto A = [](float r, float dx, float dy) { return "a" + N(r) + " " + N(r) + " 0 0 1 " + N(dx) + " " + N(dy); };
            return "M" + N(x + a) + " " + N(y) + "H" + N(x + w - b) + A(b, b, b) + "V" + N(y + h - c) + A(c, -c, c) + "H" + N(x + d) + A(d, -d, -d) + "V" + N(y + a) + A(a, a, -a) + "Z";
        }
        void Draw(string& to) override {
            static int filters = 0, clips = 0, photos = 0;
            if (photo) {
                if (hash.empty() || !std::filesystem::is_regular_file(covers / "../pictures" / hash)) return;
                auto id = "p" + std::to_string(++photos);
                to += "<clipPath id=\"" + id + "\"><path d=\"" + Path() + "\"/></clipPath><image clip-path=\"url(#" + id + ")\" href=\"" + hash + "\" x=\"" + N(x) + "\" y=\"" + N(y) + "\" width=\"" + N(w) + "\" height=\"" + N(h) + "\"/>\n";
                return;
            }
            if (!art.empty()) {
                auto id = "t" + std::to_string(++filters);
                to += "<filter id=\"" + id + "\" color-interpolation-filters=\"sRGB\" x=\"0\" y=\"0\" width=\"1\" height=\"1\"><feColorMatrix values=\"" + N(color.r) + " 0 0 0 0 0 " + N(color.g) + " 0 0 0 0 0 " + N(color.b) + " 0 0 0 0 0 1 0\"/></filter>";
                to += "<image preserveAspectRatio=\"none\" href=\"" + art + "\" filter=\"url(#" + id + ")\" width=\"" + N(w) + "\" height=\"" + N(h) + "\" transform=\"translate(" + N(x) + " " + N(upsideDown ? y + h : y) + ") scale(1 " + (upsideDown ? "-1" : "1") + ")\"/>\n";
                return;
            }
            to += "<path d=\"" + Path() + "\" fill=\"" + color.Hex() + "\" opacity=\"" + N(color.a) + "\"/>\n";
            if (!cover || !std::filesystem::is_regular_file(covers / hash)) return;
            auto id = "c" + std::to_string(++clips);
            to += "<clipPath id=\"" + id + "\"><path d=\"" + Path() + "\"/></clipPath><g clip-path=\"url(#" + id + ")\"><path d=\"" + Path() + "\" fill=\"#000\"/><image preserveAspectRatio=\"xMidYMid slice\" opacity=\"" + (dark ? "0.28" : "1") + "\" href=\"" + hash + "\" x=\"" + N(x) + "\" y=\"" + N(y) + "\" width=\"" + N(w) + "\" height=\"" + N(h) + "\"/></g>\n";
        }
    };

    struct ALabel : Thing {
        Align side = Align::Left;
        float size = 4, min = 0, space = 0;
        int lines = 1;
        Color color, nameColor;
        string name, text;

        std::vector<string> Rows(const string& s, float fs) const {
            if (lines == 1) return {s};
            std::vector<string> rows;
            string row;
            for (size_t at = 0; at <= s.size();) {
                auto end = std::min(s.find(' ', at), s.size());
                auto word = s.substr(at, end - at), more = row.empty() ? word : row + " " + word;
                at = end + 1;
                if (row.empty() || Label::Width(more, fs) <= w) { row = more; continue; }
                rows.push_back(row);
                row = word;
            }
            rows.push_back(row);
            return rows;
        }
        void Draw(string& to) override {
            auto all = name + text;
            if (all.find_first_not_of(' ') == string::npos) return;
            auto fs = size;
            std::vector<string> rows;
            while (true) {
                rows = Rows(all, fs);
                auto fits = static_cast<int>(rows.size()) <= lines;
                for (auto& r : rows) fits &= Label::Width(r, fs) + space / 100 * fs * Signs(r).size() <= w + 0.01f;
                if (fits) break;
                if (min > 0 && fs > min) { fs = std::max(min, fs - 0.05f); continue; }
                auto more = static_cast<int>(rows.size()) > lines;
                if (more) rows.resize(lines);
                auto end = Signs(rows.back() + (more ? " " : ""));
                auto whole = [&] { string s; for (auto& c : end) s += c; return s + "…"; };
                while (!end.empty() && Label::Width(whole(), fs) > w) end.pop_back();
                rows.back() = whole();
                cut.push_back(all + " (" + N(fs) + ")");
                break;
            }
            if (fs < 3.5f) wrong.push_back("too small: " + all + " " + N(fs));
            for (size_t i = 0; i < rows.size(); i++) {
                auto at = lines > 1 ? y + size * (0.92f + 0.64f) / 2 + i * fs * 0.92f - (size - fs) * 0.96f : y + h / 2 + fs * 0.32f;
                auto t = Escape(rows[i]);
                if (i == 0 && !name.empty() && rows[0].starts_with(name)) t = "<tspan fill=\"" + nameColor.Hex() + "\">" + Escape(name) + "</tspan>" + Escape(rows[0].substr(name.size()));
                to += "<text xml:space=\"preserve\" x=\"" + N(side == Align::Left ? x : side == Align::Right ? x + w : x + w / 2) + "\" y=\"" + N(at) + "\" font-family=\"Teko, Noto Sans CJK JP\" font-weight=\"500\" font-size=\"" + N(fs) + "\" letter-spacing=\"" + N(space / 100 * fs) + "\" text-anchor=\"" +
                    (side == Align::Left ? "start" : side == Align::Right ? "end" : "middle") + "\" fill=\"" + color.Hex() + "\">" + t + "</text>\n";
            }
        }
    };

    struct APush : Thing {
        string words;
        bool main = false, enabled = true;
        std::function<void()> pressed;
        void Draw(string& to) override {
            auto fs = Push::Size(words, w);
            auto big = Words::Upper(Words::Clean(words, ::Has));
            if (Label::Width(big, fs) > w - 4) wrong.push_back("a button's words are too long: " + words);
            if (enabled) pressable.emplace_back(words, pressed);
            to += string("<g opacity=\"") + (enabled ? "1" : "0.4") + "\" transform=\"translate(" + N(x + w / 2) + " " + N(y + h / 2) + ") skewX(-10)\"><rect x=\"" + N(-w / 2) + "\" y=\"" + N(-h / 2) + "\" width=\"" + N(w) + "\" height=\"" + N(h) + "\" rx=\"1.5\" fill=\"" + (main ? "#0f62e6" : "#3c3c3c") +
                "\"/><text y=\"" + N(fs * 0.32f) + "\" font-family=\"Teko, Noto Sans CJK JP\" font-weight=\"500\" font-size=\"" + N(fs) + "\" text-anchor=\"middle\" fill=\"#fff\">" + Escape(big) + "</text></g>\n";
        }
    };

    struct ATouch : Thing {
        float round = 0;
        std::function<void()> pressed;
        void Draw(string& to) override {
            pressable.emplace_back("(a row or tile)", pressed);
            if (++touches == pointed) to += "<rect x=\"" + N(x) + "\" y=\"" + N(y) + "\" width=\"" + N(w) + "\" height=\"" + N(h) + "\" rx=\"" + N(round) + "\" fill=\"#fff\" opacity=\"0.14\"/>\n";
        }
    };

    Piece::Piece(std::unique_ptr<Thing> it) : it(std::move(it)) {}
    Piece::~Piece() = default;
    void Piece::On(bool on) { it->on = on; }
    void Piece::Put(float x, float y, float w, float h) { it->x = x; it->y = y; it->w = w; it->h = h; }

    Group::Group(void*, float x, float y, float scale) : Piece(std::make_unique<AGroup>()) { Put(x, y, 0, 0); Thing::As<AGroup>(*this).scale = scale; }
    Group::Group(Group& parent, float x, float y) : Piece(In(parent, AGroup())) { Put(x, y, 0, 0); }

    Box::Box(Group& g, float x, float y, float w, float h, OneFifteen::Color c, float round, Corners corners) : Piece(In(g, ABox())) {
        auto& b = Thing::As<ABox>(*this);
        b.color = c; b.round = round; b.corners = corners;
        Put(x, y, w, h);
    }
    void Box::Color(OneFifteen::Color c) { Thing::As<ABox>(*this).color = c; }
    void Box::Round(float round) { Thing::As<ABox>(*this).round = round; }
    Art::Art(Group& g, const char* name, float x, float y, float w, float h, OneFifteen::Color c, bool upsideDown) : Box(g, x, y, w, h, c) {
        auto& b = Thing::As<ABox>(*this);
        b.art = string("Game/art/") + name + ".png"; b.upsideDown = upsideDown;
    }
    void Cover::Show(const Core::Text& hash, bool dark) { auto& b = Thing::As<ABox>(*this); b.cover = true; b.hash = hash; b.dark = dark; }
    bool Photo::Show(const MaybeText& id) {
        auto& b = Thing::As<ABox>(*this);
        b.photo = true; b.hash = id.value_or("");
        auto there = !b.hash.empty() && std::filesystem::is_regular_file(covers / "../pictures" / b.hash);
        On(there);
        return there;
    }

    Label::Label(Group& g, Place p, Align side, OneFifteen::Color c) : Piece(In(g, ALabel())) {
        auto& l = Thing::As<ALabel>(*this);
        l.side = side; l.color = c;
        At(p.x, p.y, p.w, p.h, p.size, p.min, p.lines);
    }
    void Label::At(float x, float y, float w, float h, float size, float min, int lines) {
        Put(x, y, w, h);
        auto& l = Thing::As<ALabel>(*this);
        l.size = size; l.min = min; l.lines = lines;
    }
    void Label::Text(const Core::Text& s) { Line({nullptr, s}); }
    void Label::Line(const OneFifteen::Line& line) {
        auto& l = Thing::As<ALabel>(*this);
        l.name = line.who ? Words::Clean(line.who->team.name, ::Has) + " " : "";
        if (line.who) l.nameColor = line.who->name;
        l.text = Words::Clean(line.text, ::Has);
    }
    void Label::Color(OneFifteen::Color c) { Thing::As<ALabel>(*this).color = c; }
    void Label::Space(float space) { Thing::As<ALabel>(*this).space = space; }
    Text Label::Initial(const Core::Text& name) { return Words::Initial(name, ::Has); }
    float Label::Width(const Core::Text& s, float size) {
        float w = 0;
        for (auto c : Words::Letters(Words::Clean(s, ::Has))) { auto l = letters.find(c); w += l == letters.end() ? 1 : l->second; }
        return w * size;
    }

    Push::Push(Group& g, const Core::Text& words, float x, float y, float w, float h, bool main, std::function<void()> pressed) : Piece(In(g, APush())) {
        auto& p = Thing::As<APush>(*this);
        p.main = main; p.pressed = std::move(pressed);
        Text(words);
        At(x, y, w, h);
    }
    void Push::At(float x, float y, float w, float h) { Put(x, y, w, h); }
    void Push::Text(const Core::Text& s) { Thing::As<APush>(*this).words = s; }
    void Push::Enabled(bool on) { Thing::As<APush>(*this).enabled = on; }

    Touch::Touch(Group& g, float round, std::function<void()> pressed) : Piece(In(g, ATouch())) {
        auto& t = Thing::As<ATouch>(*this);
        t.round = round; t.pressed = std::move(pressed);
    }
}

/// Writes down what was pressed.
struct Pressed : IRoom {
    string did;
    void Back() override { did = "Back"; }
    void GoIn() override { did = "GoIn"; }
    void Take() override { did = "Take"; }
    void Unlink() override { did = "Unlink"; }
    void ReadyUp(bool on) override { did = on ? "ReadyUp" : "ReadyUp not"; }
    void Setup() override { did = "Setup"; }
    void Home() override { did = "Home"; }
    void Tournament(Text id) override { did = "Tournament " + id; }
    void Match(Text id) override { did = "Match " + id; }
    void Scroll(int first) override { did = "Scroll " + std::to_string(first); }
    void Watch() override { did = "Watch"; }
    void Sound() override { did = "Sound"; }
    void Inside() override { did = "Inside"; }
    void Choose(Text map) override { did = "Choose " + map; }
    void Press(Can what) override { did = "Press " + what.action + (what.mapId ? " " + *what.mapId : "") + (what.runId ? " " + *what.runId : ""); }
    void Yes() override { did = "Yes"; }
    void No() override { did = "No"; }
    void ShowSites(bool on) override { did = on ? "ShowSites" : "HideSites"; }
    void ScrollSites(int first) override { did = "ScrollSites " + std::to_string(first); }
    void Use(Text host) override { did = "Use " + host; }
    void AskRemove(Text host) override { did = "AskRemove " + host; }
    void AskLogs() override { did = "AskLogs"; }
    void Logs(bool on) override { did = on ? "Logs on" : "Logs off"; }
    void AskUpdates() override { did = "AskUpdates"; }
    void Updates(bool on) override { did = on ? "Updates on" : "Updates off"; }
    void UpdateNow() override { did = "UpdateNow"; }
    void Beside() override { did = "Beside"; }
    void Remove() override { did = "Remove"; }
    void StartTyping() override { did = "StartTyping"; }
    void Type(Text what) override { did = "Type " + what; }
    void Erase() override { did = "Erase"; }
    void Typed() override { did = "Typed"; }
    void Trust() override { did = "Trust"; }
};
static Pressed room;
/// The same for the desk in the map.
struct DeskPressed : IDesk {
    string did;
    void Look(Seen how) override { did = "Seen " + std::to_string(static_cast<int>(how)); }
    void Look(int who) override { did = "Who " + std::to_string(who); }
    void Hold() override { did = "Hold"; }
    void Wind(double by) override { did = "Wind " + N(static_cast<float>(by)); }
    void Leave() override { did = "Leave"; }
};

static string ReadFile(const std::filesystem::path& p) {
    std::ifstream f(p, std::ios::binary);
    if (!f) { std::printf("cannot read %s\n", p.c_str()); std::exit(1); }
    return {std::istreambuf_iterator<char>(f), {}};
}
static string Json(const rapidjson::Value& v) {
    rapidjson::StringBuffer b;
    rapidjson::Writer<rapidjson::StringBuffer> w(b);
    v.Accept(w);
    return b.GetString();
}
static At ReadAt(Read r) { return {r["page"].Text(), r["id"].Text()}; }
static Can ReadCan(Read r) { return {r["action"].Text(), r["label"].Text(), r["mapId"].OptText(), r["runId"].OptText(), r["sure"].OptText()}; }
/// `watch`: where what is watched stays while the view is shown.
static View ReadView(const rapidjson::Value& v, std::optional<WatchNow>& watch) {
    Read r(&v);
    View to{.linked = r["linked"].Yes(), .connected = r["connected"].Yes(), .steppedOut = r["steppedOut"].Yes(),
        .tooOld = r["tooOld"].OptText(), .code = r["code"].OptText(), .askedBy = r["askedBy"].OptText(), .news = r["news"].OptText()};
    // through the reader of what the server says, so that this is tried too
    auto sent = [&](const char* key) { auto s = v.FindMember(key); return s != v.MemberEnd() && s->value.IsObject() ? Json(s->value) : string(); };
    if (auto s = sent("state"); !s.empty()) to.state = ServerMessage::From("{\"type\":\"state\"," + s.substr(1))->state;
    if (auto s = sent("page"); !s.empty()) to.page = ServerMessage::From("{\"type\":\"page\",\"at\":{\"page\":\"home\"},\"page\":" + s + "}")->page;
    if (auto s = r["site"]) to.site = Site{s["name"].Text(), s["can"].Texts()};
    if (auto h = r["host"].OptText()) to.host = *h;
    to.sites = r["sites"].Texts();
    to.removing = r["removing"].Text();
    to.busy = r["busy"].Yes(); to.sound = r["sound"].Yes(); to.acting = r["acting"].Yes();
    to.actError = r["actError"].OptText(); to.logs = r["logs"].OptText(); to.beside = r["beside"].OptText();
    to.updates = r["updates"].OptText(); to.version = r["version"].Text(); to.newest = r["newest"].OptText(); to.ready = r["ready"].OptText(); to.updating = r["updating"].OptText();
    auto o = r["open"];
    o["path"].Each([&](Read s) { to.open.path.push_back({ReadAt(s["at"]), s["first"].Int()}); });
    to.open.watching = o["watching"].Yes(); to.open.sites = o["sites"].Yes(); to.open.firstSite = o["firstSite"].Int();
    to.open.map = o["map"].OptText(); to.open.remove = o["remove"].OptText(); to.open.typed = o["typed"].OptText(); to.open.trust = o["trust"].OptText(); to.open.note = o["note"].OptText();
    to.open.log = o["log"].Yes(); to.open.update = o["update"].Yes();
    to.open.mapFor = o["mapFor"].Text(); to.open.after = o["after"].Int();
    if (auto c = o["sure"]) to.open.sure = ReadCan(c);
    watch.reset();
    if (auto w = r["watch"]) {
        watch.emplace();
        watch->status = w["status"].Text();
        watch->runId = w["runId"].Text();
        watch->past = w["past"].Yes(); watch->trouble = w["trouble"].Yes();
        watch->going = w["going"].OptText();
        // its map is one of the match's, as in the game
        if (to.page && to.page->match) if (auto m = to.page->match->MapOf(w["map"]["id"].Text())) watch->map = *m;
        w["players"].Each([&](Read p) {
            watch->players.push_back({{p["id"].Text(), p["name"].Text()}, p["teamId"].Text(), p["playing"].Yes(), p["waiting"].Yes(), p["failed"].Yes(), p["accuracy"].Number(), p["misses"].Int(), p["combo"].Int(), p["score"].Int()});
        });
        to.watch = &*watch;
    }
    return to;
}
/// What each word on a button does, wherever it stands. "*": what was pressed has more to say, and `Press` is an organiser's own word.
static bool Does(const string& word, const string& did) {
    static const std::map<string, std::vector<string>> all{
        {"Back", {"Back", "HideSites"}}, {"Send logs: on", {"AskLogs"}}, {"Send logs: off", {"AskLogs"}}, {"Opponents: scores", {"Beside"}}, {"Opponents: lanes", {"Beside"}}, {"Opponents: off", {"Beside"}}, {"Update by itself: on", {"AskUpdates"}}, {"Update by itself: off", {"AskUpdates"}}, {"Update now", {"UpdateNow"}}, {"Update to 0.1.1", {"UpdateNow"}}, {"Try again", {"UpdateNow"}}, {"Matches", {"Home"}}, {"Watch", {"Watch"}}, {"Use this game", {"Take"}}, {"Go back in", {"GoIn"}}, {"Ready", {"ReadyUp"}}, {"Not ready", {"ReadyUp not"}}, {"Settings", {"Setup"}}, {"Site", {"ShowSites"}}, {"Unlink", {"Unlink"}}, {"Not you?", {""}}, {"Keep", {""}},
        {"Go in", {"Inside"}}, {"Sound on", {"Sound"}}, {"Sound off", {"Sound"}}, {"Yes", {"Yes", "Logs on", "Updates on"}}, {"No", {"No", "Logs off", "Updates off"}}, {"Delete", {"Erase"}}, {"Add", {"Typed", "Trust", "StartTyping"}}, {"Remove", {"Remove", "AskRemove *"}},
        {"Up", {"Scroll *", "ScrollSites *"}}, {"Down", {"Scroll *", "ScrollSites *"}}, {"(a row or tile)", {"Match *", "Tournament *", "Choose *", "Use *"}}};
    if (word == "Port") return did == "Type :";
    if (word.size() == 1) return did == "Type " + word;
    auto a = all.find(word);
    if (a == all.end()) return did.starts_with("Press ");
    return std::any_of(a->second.begin(), a->second.end(), [&](auto& d) { return d.ends_with('*') ? did.starts_with(d.substr(0, d.size() - 1)) && did.size() >= d.size() : did == d; });
}
static void Draw(const char* screens, const char* sizes, const std::filesystem::path& to) {
    rapidjson::Document d, l;
    if (d.Parse(ReadFile(screens).c_str()).HasParseError() || !d.IsArray() || l.Parse(ReadFile(sizes).c_str()).HasParseError()) { std::puts("not JSON"); std::exit(1); }
    for (auto& m : l.GetObject()) letters[Words::Letters(m.name.GetString())[0]] = m.value.GetFloat();
    covers = std::filesystem::path(screens).parent_path() / "covers";
    std::filesystem::create_directories(to);
    // one set of screens for all of them, as in the game: what one leaves behind shows up in the next
    Group all(nullptr, 0, 0), mid(all, 142, 0), l1(all, 22), r1(all, 302), left(l1, 59, 10), right(r1, 2.5f, 10);
    Thing::As<AGroup>(left).scale = Thing::As<AGroup>(right).scale = 0.75f;
    CentreScreen centre(mid, room);
    LeftScreen ls(left, room);
    RightScreen rs(right, room);
    auto n = 0, presses = 0;
    std::optional<WatchNow> watch;
    for (auto& s : d.GetArray()) {
        auto v = ReadView(s["view"], watch);
        centre.Show(v, time(nullptr) * 1000LL); ls.Show(v); rs.Show(v); ls.Ask(s["sure"].GetBool());
        string svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"77 -3 290 86\" width=\"1740\" height=\"516\"><rect x=\"77\" y=\"-3\" width=\"290\" height=\"86\" fill=\"#000\"/>\n";
        touches = 0; pointed = Read(&s)["pointed"].Int();
        pressable.clear();
        Thing::As<AGroup>(all).Draw(svg);
        for (auto& [word, press] : pressable) {
            room.did.clear();
            press();
            presses++;
            if (!Does(word, room.did)) wrong.push_back("\"" + word + "\" did \"" + room.did + "\"");
        }
        char number[8];
        std::snprintf(number, sizeof number, "%02d-", ++n);
        std::ofstream(to / (string(number) + s["name"].GetString() + ".svg"), std::ios::binary) << svg << "</svg>";
        for (auto& c : wrong) { bad++; std::printf("%s: %s\n", s["name"].GetString(), c.c_str()); }
        cut.clear(); wrong.clear();
    }
    // what a viewer in the map has in front of them, one desk for all of these too
    std::vector<Team> teams(2);
    teams[0].id = "A"; teams[0].name = "Maroon"; teams[0].color = "#7a0019";
    teams[1].id = "B"; teams[1].name = "White"; teams[1].color = "#e8e8e8";
    Match match;
    match.teams = teams;
    auto sides = SidesOf(match);
    auto who = [](const char* name, const char* team, double accuracy, int misses, bool failed = false, bool waiting = false) { WatchPlayer p; p.name = name; p.teamId = team; p.accuracy = accuracy; p.misses = misses; p.failed = failed; p.waiting = waiting; p.score = 1; return p; };
    std::vector four{who("Trey", "A", 0.9512, 0), who("A Player With A Very Long Name", "A", 1, 112), who("Kaiden", "B", 0.8034, 1, true), who("Žofie 音", "B", 0, 0, false, true)};
    auto few = [&](size_t n) { return std::vector(four.begin(), four.begin() + static_cast<long>(n)); };
    DeskPressed pressed;
    Group g(nullptr, 0, 0);
    Desk desk(g, pressed);
    for (auto& [name, now] : std::vector<std::pair<string, HallNow>>{
        {"desk-past", {.players = four, .song = "A Song With Quite A Long Name To It", .seen = Seen::Behind, .who = 1, .time = 83, .length = 215}},
        {"desk-stopped", {.players = few(2), .song = "Song", .seen = Seen::All, .still = true, .time = 0, .length = 215}},
        {"desk-live", {.players = four, .song = "A Song With Quite A Long Name To It And More", .seen = Seen::Place, .who = 3, .live = true}},
        {"desk-waiting", {.players = few(3), .song = "Song", .seen = Seen::Side, .who = 0, .live = true, .status = "Reconnecting"}}}) {
        desk.Show(now, &sides);
        string svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"-3 -3 166 54\" width=\"1660\" height=\"540\"><rect x=\"-3\" y=\"-3\" width=\"166\" height=\"54\" fill=\"#000\"/>\n";
        touches = pointed = 0;
        pressable.clear();
        Thing::As<AGroup>(g).Draw(svg);
        auto chip = 0;
        for (auto& [word, press] : pressable) {
            static const std::map<string, string> does{{"Everyone", "Seen 0"}, {"Behind", "Seen 1"}, {"Shoulder", "Seen 2"}, {"Side", "Seen 3"}, {"Their spot", "Seen 4"}, {"Leave", "Leave"}, {"-10", "Wind -10"}, {"+10", "Wind 10"}, {"Stop", "Hold"}, {"Play", "Hold"}};
            pressed.did.clear();
            press();
            presses++;
            auto want = word == "(a row or tile)" ? "Who " + std::to_string(chip++) : does.at(word);
            if (pressed.did != want) wrong.push_back("\"" + word + "\" did \"" + pressed.did + "\"");
        }
        if (chip != static_cast<int>(now.players.size()) || pressable.size() != now.players.size() + (now.live ? 6 : 9)) wrong.push_back("not everything can be pressed");
        std::ofstream(to / (name + ".svg"), std::ios::binary) << svg << "</svg>";
        for (auto& c : wrong) { bad++; std::printf("%s: %s\n", name.c_str(), c.c_str()); }
        cut.clear(); wrong.clear();
        n++;
    }
    std::printf("%d screens, %d things pressed, %d wrong\n", n, presses, bad);
}

// ------------------------------------------------------------ the words

static void Is(const string& got, const string& want, const char* what) { if (got == want) return; bad++; std::printf("WRONG %s: %s, not %s\n", what, got.c_str(), want.c_str()); }
static void Is(Scene got, Scene want, const char* what) { if (got == want) return; bad++; std::printf("WRONG screen %s: %d, not %d\n", what, static_cast<int>(got), static_cast<int>(want)); }
static void Yes(bool ok, const char* what) { if (!ok) { bad++; std::printf("WRONG %s\n", what); } }
static int64_t On(int day, int hour, int minute) { tm t{}; t.tm_year = 126; t.tm_mday = day; t.tm_hour = hour; t.tm_min = minute; t.tm_isdst = -1; return mktime(&t) * 1000LL; }

static void Check() {
    auto has = [](char16_t c) { return c < 0x250 || c == u'音'; };
    Is(Words::Clean("𝕱𝖆𝖓𝖈𝖞 🎉 𝟙𝟝", has), "Fancy 15", "fancy letters");
    Is(Words::Clean("🎉", has), "?", "nothing left");
    Is(Words::Clean("Žofie 音\u200B\n", has), "Žofie 音", "other letters");
    Is(Words::Clean("\xF0\x9F\x8E", has), "?", "half a sign");
    Is(Words::Clean("", has), "", "no name");
    Is(Words::Initial("trey", has), "T", "an initial");
    Is(Words::Initial("<b> 7up", has), "B", "an initial after signs");
    Is(Words::Initial("_- 音", has), "音", "another letter");
    Is(Words::Initial("𝕱𝖆𝖓", has), "F", "a fancy initial");
    Is(Words::Initial("🎉", has), "", "no initial");

    using P = RunPlayer;
    auto p = [](const char* id, const char* state, bool online = true, std::optional<bool> waived = {}) { P p; p.id = p.name = id; p.teamId = "A"; p.state = state; p.online = online; p.waived = waived; return p; };
    Match m;
    m.id = "m"; m.state = "PICKBAN";
    m.teams.resize(2);
    m.teams[0].id = "A"; m.teams[0].name = "Maroon"; m.teams[0].color = "#7a0019";
    m.teams[1].id = "B"; m.teams[1].name = "White"; m.teams[1].color = "#e8e8e8";
    m.maps.resize(2);
    m.maps[0].id = "1"; m.maps[1].id = "2"; m.maps[0].teamId = "A"; m.maps[1].teamId = "B"; m.maps[0].order = 1; m.maps[1].order = 2;
    for (auto& x : m.maps) x.status = "picked";
    std::optional<Run> run;
    auto active = true;
    View v{.linked = true, .connected = true};
    auto now = On(1, 0, 0);
    // a state never changes: each step is a new one
    auto next = [&] { auto s = std::make_shared<State>(); s->active = active; s->you.id = "me"; s->you.name = "Me"; s->match = m; s->run = run; v.state = s; };
    auto says = [&](const char* want, const char* what) { next(); auto sides = SidesOf(*v.Match()); Is(Words::Status(v, sides, now).Whole(), want, what); };
    auto runs = [&](const char* phase, bool waiting, std::vector<P> all, const char* want, const char* what) {
        run.emplace(); run->mapId = "1"; run->phase = phase; run->players = std::move(all);
        if (waiting) run->waitingFor = "x";
        says(want, what);
    };
    runs("loading", true, {p("me", "loaded"), p("Trey", "loading")}, "Waiting for Trey", "one late"); Is(v.Scene(), Scene::Run, "a run");
    runs("loading", true, {p("Trey", "loading"), p("me", "loading")}, "Waiting for you and Trey", "two late");
    runs("loading", true, {p("a", "failed"), p("b", "loading"), p("c", "loaded", false)}, "Waiting for 3 players", "three late");
    runs("loading", true, {p("a", "loaded"), p("b", "ready")}, "Everyone ready", "all loaded");
    auto r = [&](const char* id, bool readied) { auto one = p(id, "loaded"); one.readied = readied; return one; };
    Color c;
    runs("loading", true, {r("me", false), r("b", true)}, "Waiting for you", "one has not pressed Ready"); Is(Words::Player(r("b", false), c), "Loaded", "not ready yet"); Is(Words::Ready(*run), "1 of 2 ready", "how many pressed");
    runs("loading", true, {r("a", true), r("b", true)}, "Everyone ready", "all pressed Ready");
    runs("entering", true, {p("a", "loaded"), p("b", "ready")}, "Waiting for a", "going in");
    runs("entering", true, {p("me", "entering"), p("b", "ready")}, "Getting ready", "going in, only this one still is");
    runs("entering", false, {p("a", "loaded"), p("b", "ready")}, "Starting", "started without one, older server");
    runs("entering", true, {p("a", "loaded", false, true), p("b", "ready", true, false)}, "Starting", "started without one");
    runs("entering", true, {p("a", "loaded", false, true), p("b", "entering", true, false)}, "Waiting for b", "started without one, another late");
    runs("playing", false, {p("a", "playing")}, "Playing now", "playing");
    v.steppedOut = true; says("Waiting for you", "stepped out"); Is(v.Scene(), Scene::Out, "stepped out"); v.steppedOut = false;
    run.reset();

    m.turn = Turn{"B", "BAN", {}}; says("White to ban", "a turn"); Is(v.Scene(), Scene::Pool, "a turn");
    m.turn = Turn{"B", "BAN", "1"}; says("Next", "none played yet"); Is(v.Scene(), Scene::Between, "a map is next"); Is(v.Next()->id, "1", "next");
    News news;
    Yes(!news.Hear(v.state), "the first state is no news"); Yes(!news.Hear(v.state), "nor is the same one");
    m.maps[0].winnerId = "A"; m.maps[0].played = true;
    next(); v.news = news.Hear(v.state); Is(v.news.value_or(""), "1", "a map won"); says("Maroon won map 1", "a map won"); Is(v.Next()->id, "2", "the one after it");
    m.turn = Turn{"A", "PICK", {}}; next(); Is(v.Scene(), Scene::Between, "won, shown before the next turn"); v.news.reset(); Is(v.Scene(), Scene::Pool, "and then the turn");
    m.maps[0].winnerId.reset(); m.turn.reset(); says("Map 1 drawn", "a draw");
    m.state = "COMPLETE"; says("Match over", "no winner"); m.winnerId = "B"; says("White won the match", "the end");
    m.state = "SETUP"; m.maps.clear(); says("Not started", "not started"); Is(v.Scene(), Scene::Pool, "not started");
    m.scheduledAt = On(1, 19, 30); says("Starts 7:30 PM", "today");
    m.scheduledAt = On(3, 19, 30); says("Starts Jan 3, 7:30 PM", "another day");
    active = false; next(); Is(v.Scene(), Scene::Other, "another game");
    v.tooOld = "x"; Is(v.Scene(), Scene::TooOld, "too old");
    Is(View{.code = "ABC123"}.Scene(), Scene::Code, "a code"); Is(View{.code = "ABC123", .askedBy = "x"}.Scene(), Scene::Asked, "asked"); Is(View().Scene(), Scene::Connecting, "nothing yet");
    // looking around: another match on the same screens, nothing of the player's own in it
    active = true; next();
    auto mine = std::make_shared<State>();
    mine->active = true; mine->you.id = "me"; mine->you.teamId = "A"; mine->you.name = "Me"; mine->event = Named{"e", "Cup"};
    Tournament cup; cup.id = "e"; cup.name = "Cup";
    Match theirs;
    theirs.id = "n"; theirs.state = "PICKBAN"; theirs.teams = m.teams; theirs.turn = Turn{"", "", "7"};
    theirs.maps.resize(1);
    theirs.maps[0].id = "7"; theirs.maps[0].name = "Seventh"; theirs.maps[0].status = "picked"; theirs.maps[0].teamId = "A"; theirs.maps[0].order = 1;
    Site can{"x", {"look", "watch", "manage"}};
    auto off = [&](const char* at, std::optional<Page> page) {
        View w{.linked = true, .connected = true, .state = mine};
        w.site = can; w.sites = {Sites::Ours};
        w.open.path = {{{at, "n"}}};
        if (page) w.page = std::make_shared<Page>(*page);
        return w;
    };
    auto of = [](const char* what) { Page p; p.page = what; return p; };
    View here{.linked = true, .connected = true, .state = mine};
    here.site = can;
    Yes(here.CanLook(), "looking around"); here.busy = true; Yes(!here.CanLook(), "not with a run on"); here.busy = false;
    here.site.reset(); Yes(!here.CanLook(), "an old server"); Yes(!here.HasSites(), "an old server, only ours"); here.sites = {Sites::Ours, "example.org"}; Yes(here.HasSites(), "an old server and another site");
    Is(off("home", {}).Scene(), Scene::Opening, "on its way"); Is(off("home", of("home")).Scene(), Scene::Home, "home");
    auto t1 = of("tournament");
    Is(off("tournament", t1).Scene(), Scene::Gone, "one that is gone"); t1.tournament = cup; Is(off("tournament", t1).Scene(), Scene::Tournament, "a tournament");
    Is(off("match", of("match")).Scene(), Scene::Gone, "a match that is gone");
    auto p1 = of("match");
    p1.match = theirs;
    auto there = [&] { return off("match", p1); };
    Is(there().Scene(), Scene::Between, "another match"); Is(there().You(), "", "nobody is you there"); Yes(!there().Manage(), "no buttons, nothing to run");
    p1.manage.emplace(); Is(there().Scene(), Scene::Pool, "organisers have the maps");
    { auto w = there(); auto sides = SidesOf(*w.Match()); Is(Words::Status(w, sides, now).Whole(), "Next: Seventh", "and the next one's name"); w.site.reset(); Yes(!w.Manage(), "not without the site saying so"); }
    auto with = [&](const char* phase) { p1.run.emplace(); p1.run->mapId = "7"; p1.run->phase = phase; return there(); };
    Is(with("loading").Scene(), Scene::Run, "their run"); Yes(!there().CanWatch(), "nothing to watch yet");
    auto w = with("playing");
    Yes(w.CanWatch(), "watching"); w.busy = true; Yes(!w.CanWatch(), "not with a run of ours on"); w.busy = false;
    Yes(w.Same(w), "the same"); { auto o = w; o.open.map = "7"; Yes(!w.Same(o), "a map chosen is something new"); o = w; o.site->can.pop_back(); Yes(!w.Same(o), "so is another site"); WatchNow n; o = w; o.watch = &n; Yes(!o.Same(o), "watching never stands still"); }
    w.open.watching = true; Is(w.Scene(), Scene::Watching, "watched"); w.open.typed = "x"; Is(w.Scene(), Scene::Typing, "typing"); w.open.trust = "x"; Is(w.Scene(), Scene::Trust, "the question");
    Is(with("done").Scene(), Scene::Pool, "a run that is over");
    // a captain in their own match
    {
        auto own = std::make_shared<State>(*mine);
        own->match = theirs; own->match->turn = Turn{"A", "BAN", {}}; own->match->maps[0].status = "open"; own->match->maps[0].order.reset();
        own->manage = Manage{3, {Can{"ban", "Ban", "7", {}, "Ban Seventh?"}}};
        View c{.linked = true, .connected = true, .state = own};
        c.site = can;
        Yes(c.Manage(), "their turn"); Yes(c.Offers("7") && !c.Chosen(), "none chosen by itself"); Is(c.Scene(), Scene::Pool, "the maps to choose from");
        c.open.map = "7"; c.open.mapFor = "3 "; c.open.sure = own->manage->can[0]; c.open.after = 3; Yes(c.Chosen() && c.Asked(), "chosen, and asked about");
        c.open.mapFor = "2 "; c.open.after = 2; Yes(!c.Chosen() && !c.Asked(), "before another step");
        c.busy = true; Yes(!c.Manage(), "not with a run on"); c.busy = false; c.open.path = {{{"home", ""}}}; Yes(!c.Manage(), "not from under a page"); c.open.path.clear();
        own->active = false; Yes(!c.Manage(), "not in another game"); own->active = true; c.site->can.pop_back(); Yes(!c.Manage(), "not where the site does not say so");
    }
    // what an organiser's buttons go for
    Match pool;
    pool.id = "o"; pool.state = "PICKBAN"; pool.teams = m.teams;
    pool.maps.resize(3);
    for (auto i = 0; i < 3; i++) { pool.maps[i].id = std::to_string(7 + i); pool.maps[i].status = i < 2 ? "picked" : "open"; if (i < 2) pool.maps[i].order = i + 1; }
    pool.maps[0].played = true;
    auto button = [](const char* what, MaybeText map = {}, MaybeText run = {}, MaybeText sure = {}) { return Can{what, what, map, run, sure}; };
    p1 = of("match"); p1.match = pool; p1.manage.emplace(); p1.manage->after = 2; p1.manage->can = {button("load", "8"), button("reopen", "7"), button("undo", {}, {}, "Undo?")};
    auto chosen = [&](MaybeText map = {}, const char* on = "2 ") { auto w = there(); w.open.map = map; w.open.mapFor = on; auto c = w.Chosen(); return c ? c->id : Text("-"); };
    Is(chosen(), "8", "the next one by itself"); Is(chosen("7"), "7", "another by hand"); Is(chosen("7", "1 "), "8", "chosen before the last pick"); Is(chosen("9"), "8", "one with nothing to press");
    p1.match->turn = Turn{"", "", "7"}; Is(chosen(), "7", "the one waited for"); p1.match->turn = Turn{"A", "PICK", {}}; p1.manage->can[0] = button("pick", "9"); Is(chosen(), "-", "none to be picked by itself");
    p1.run.emplace(); p1.run->id = "r"; p1.run->mapId = "8"; p1.run->phase = "loading"; p1.manage->can.push_back(button("restart", "8")); Is(chosen(), "-", "the players come first"); Is(chosen("8", "2 r"), "8", "the one that is on"); Is(chosen("7", "2 r"), "-", "none that is not on screen");
    auto asked = [&](Can c, int after = 2) { auto w = there(); w.open.sure = c; w.open.after = after; auto a = w.Asked(); return a ? a->sure.value_or("") : Text("-"); };
    Is(asked(button("undo", {}, {}, "Undo?")), "Undo?", "asked"); Is(asked(button("undo", {}, {}, "Undo?"), 1), "-", "not about the ban before"); Is(asked(button("stop", {}, "r", "Stop?")), "-", "nor what is not offered any more");
    p1.manage->can.push_back(button("anyway", {}, "r", "Without b and c?")); Is(asked(button("anyway", {}, "r", "Without b?")), "Without b and c?", "who is late by now");
    p1.manage.reset(); p1.run.reset(); { auto w = there(); w.news = "9"; Is(w.Scene(), Scene::Pool, "news of our own match is none of another"); }
    // maps that are over
    {
        p1 = of("match"); p1.match = pool; p1.match->turn = Turn{"A", "PICK", {}};
        auto play = [&](MaybeText map = {}, const char* on = "") { auto w = there(); w.open.map = map; w.open.mapFor = on; auto m = w.Play(); return m ? m->id : Text("-"); };
        Is(play(), "-", "nobody's plays");
        p1.match->maps[0].plays = {"a"}; Is(play(), "-", "no way to ask for them");
        p1.match->maps[0].matchMapId = "mm7"; Is(play(), "7", "the last one by itself"); Is(play("8"), "7", "another that has none");
        p1.match->maps[1].played = true; Is(play(), "-", "the last one has none"); Is(play("7"), "7", "one pointed out");
        { auto w = there(); w.open.map = "7"; w.busy = true; Yes(!w.Play(), "not with a run of ours on"); }
        p1.match->maps[1].played = false; p1.manage.emplace(); p1.manage->after = 2; Is(play(), "-", "an organiser's buttons are for the next"); Is(play("7", "2 "), "7", "unless one is pointed out"); Is(play("7", "1 "), "-", "pointed out before the last pick");
        p1.manage.reset(); p1.run.emplace(); p1.run->mapId = "8"; p1.run->phase = "loading"; Is(play("7"), "-", "not while one is on");
        p1.run.reset();
        View own{.linked = true, .connected = true}; auto s = std::make_shared<State>(); s->active = true; s->match = p1.match; own.state = s; Yes(!own.Play(), "not in their own room");
    }
    Color tint;
    auto card = [](const char* state, bool live = false, std::optional<int64_t> at = {}) { Card c; c.id = "c"; c.state = state; c.live = live; c.scheduledAt = at; return c; };
    Is(Words::When(card("PICKBAN", true), now, tint), "Live", "live"); Is(Words::When(card("PICKBAN"), now, tint), "Now", "going on"); Is(Words::When(card("COMPLETE"), now, tint), "Over", "over");
    Is(Words::When(card("SETUP"), now, tint), "Not started", "no time"); Is(Words::When(card("SETUP", false, On(3, 19, 30)), now, tint), "Jan 3, 7:30 PM", "its time");
    cup.live = 2; cup.matches = 12; Is(Words::Matches(cup, tint), "2 live", "live ones"); cup.live = 0; cup.matches = 1; Is(Words::Matches(cup, tint), "1 match", "one"); cup.matches = 0; Is(Words::Matches(cup, tint), "No matches", "none");
    Run some; some.players = {p("a", "ready"), p("b", "loaded", false, true), p("c", "loading")}; Is(Words::Ready(some), "1 of 2 ready", "how many");
    Is(Words::Upper("Žofie œ é ß 音 я"), "ŽOFIE Œ É ß 音 Я", "capitals");

    Is(Color::Hex("#7a0019").Hex(), "#7a0019", "a colour"); Is(Color::Hex("nonsense").Hex(), "#878787", "no colour");
    Yes(Look::Alike(Color::Hex("#123bff"), Color::Hex("#1a40f0")), "two blues"); Yes(!Look::Alike(Color::Hex("#7a0019"), Color::Hex("#e8e8e8")), "maroon and white");
}

int main(int argc, char** argv) {
    Check();
    if (argc > 3) Draw(argv[1], argv[2], argv[3]);
    if (bad == 0) std::puts("screens: ok");
    return bad == 0 ? 0 : 1;
}
