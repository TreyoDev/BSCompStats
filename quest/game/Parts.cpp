#include "Game.hpp"
#include "../look/Parts.hpp"

#include <cmath>
#include <numbers>
#include <unordered_map>

#include "GlobalNamespace/BasicUIAudioManager.hpp"
#include "HMUI/CurvedCanvasSettings.hpp"
#include "HMUI/CurvedCanvasSettingsHelper.hpp"
#include "HMUI/CurvedTextMeshPro.hpp"
#include "Room.hpp"
#include "System/Collections/Generic/Dictionary_2.hpp"
#include "TMPro/FontStyles.hpp"
#include "TMPro/TMP_Character.hpp"
#include "TMPro/TMP_FontAsset.hpp"
#include "TMPro/TextAlignmentOptions.hpp"
#include "TMPro/TextMeshProUGUI.hpp"
#include "TMPro/TextOverflowModes.hpp"
#include "UnityEngine/Canvas.hpp"
#include "UnityEngine/Color32.hpp"
#include "UnityEngine/EventSystems/IEventSystemHandler.hpp"
#include "UnityEngine/EventSystems/IPointerClickHandler.hpp"
#include "UnityEngine/EventSystems/IPointerEnterHandler.hpp"
#include "UnityEngine/EventSystems/IPointerExitHandler.hpp"
#include "UnityEngine/EventSystems/PointerEventData.hpp"
#include "UnityEngine/Events/UnityAction.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/HideFlags.hpp"
#include "UnityEngine/ImageConversion.hpp"
#include "UnityEngine/MonoBehaviour.hpp"
#include "UnityEngine/Rect.hpp"
#include "UnityEngine/RectTransform.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/TextCore/FaceInfo.hpp"
#include "UnityEngine/TextCore/Glyph.hpp"
#include "UnityEngine/TextCore/GlyphMetrics.hpp"
#include "UnityEngine/Texture2D.hpp"
#include "UnityEngine/TextureFormat.hpp"
#include "UnityEngine/TextureWrapMode.hpp"
#include "UnityEngine/UI/Button.hpp"
#include "UnityEngine/UI/ContentSizeFitter.hpp"
#include "UnityEngine/UI/LayoutElement.hpp"
#include "UnityEngine/UI/MaskableGraphic.hpp"
#include "UnityEngine/UI/VertexHelper.hpp"
#include "UnityEngine/Vector2.hpp"
#include "UnityEngine/Vector3.hpp"
#include "UnityEngine/Vector4.hpp"
#include "bsml/shared/BSML/Tags/PrimaryButtonTag.hpp"
#include "bsml/shared/Helpers/creation.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "custom-types/shared/delegate.hpp"

/// Draws itself bent with the game's screens, as the game's own images do: the bend goes to the shader in the third texture coordinate.
/// Only the two methods without a body of their own in the base are written over: calling the base's one from here would end up here again.
DECLARE_CLASS_CODEGEN(OneFifteen, Shape, UnityEngine::UI::MaskableGraphic) {
    DECLARE_INSTANCE_FIELD(UnityW<UnityEngine::Texture>, picture);
    DECLARE_INSTANCE_FIELD(HMUI::CurvedCanvasSettingsHelper*, curve);
    DECLARE_OVERRIDE_METHOD_MATCH(UnityW<UnityEngine::Texture>, get_mainTexture, &UnityEngine::UI::Graphic::get_mainTexture);
    DECLARE_OVERRIDE_METHOD_MATCH(void, OnPopulateMesh, static_cast<void (UnityEngine::UI::Graphic::*)(UnityEngine::UI::VertexHelper*)>(&UnityEngine::UI::Graphic::OnPopulateMesh), UnityEngine::UI::VertexHelper* mesh);
    DECLARE_DEFAULT_CTOR();

public:
    /// Which part of the picture: left, lowest row, width, height, each from 0 to 1. A negative height is upside down.
    std::array<float, 4> part{0, 0, 1, 1};
    float round = 0;
    OneFifteen::Corners corners = OneFifteen::Corners::All;
};
DEFINE_TYPE(OneFifteen, Shape);

/// What a pointer does to a shape that can be pressed.
DECLARE_CLASS_CODEGEN_INTERFACES(OneFifteen, Pointed, UnityEngine::MonoBehaviour, UnityEngine::EventSystems::IPointerClickHandler*, UnityEngine::EventSystems::IPointerEnterHandler*, UnityEngine::EventSystems::IPointerExitHandler*, UnityEngine::EventSystems::IEventSystemHandler*) {
    DECLARE_INSTANCE_FIELD(UnityW<OneFifteen::Shape>, shape);
    DECLARE_INSTANCE_METHOD(void, OnDisable);
    DECLARE_OVERRIDE_METHOD_MATCH(void, OnPointerClick, &UnityEngine::EventSystems::IPointerClickHandler::OnPointerClick, UnityEngine::EventSystems::PointerEventData* e);
    DECLARE_OVERRIDE_METHOD_MATCH(void, OnPointerEnter, &UnityEngine::EventSystems::IPointerEnterHandler::OnPointerEnter, UnityEngine::EventSystems::PointerEventData* e);
    DECLARE_OVERRIDE_METHOD_MATCH(void, OnPointerExit, &UnityEngine::EventSystems::IPointerExitHandler::OnPointerExit, UnityEngine::EventSystems::PointerEventData* e);
    DECLARE_DEFAULT_CTOR();

public:
    void Show(bool on);
    std::function<void()> pressed;
};
DEFINE_TYPE(OneFifteen, Pointed);

// pc/Game/art, inside the mod
#define ART(name) \
    __asm__(".pushsection .rodata\n.global art_" #name "\n.hidden art_" #name "\nart_" #name ":\n.incbin \"" ART_DIR "/" #name ".png\"\n.global art_" #name "_end\n.hidden art_" #name "_end\nart_" #name "_end:\n.byte 0\n.popsection\n"); \
    extern "C" __attribute__((visibility("hidden"))) const uint8_t art_##name[], art_##name##_end[];
ART(logo)
ART(wordmark)
ART(arrow)
ART(cross)
ART(tick)

namespace OneFifteen {
    using namespace UnityEngine;

    // the game gets it in a register, like any of its own objects
    static_assert(std::is_trivially_copyable_v<UnityW<Texture>>);
    UnityW<Texture> Shape::get_mainTexture() {
        if (picture) return picture;
        return getStaticF_s_WhiteTexture().unsafePtr();
    }

    void Shape::OnPopulateMesh(UI::VertexHelper* mesh) {
        mesh->Clear();
        Safely("Drawing a shape", [&] {
            auto r = get_rectTransform()->get_rect();
            float left = r.get_xMin(), right = r.get_xMax(), low = r.get_yMin(), top = r.get_yMax(), wide = right - left, tall = top - low;
            if (wide <= 0 || tall <= 0) return;
            if (!curve) curve = HMUI::CurvedCanvasSettingsHelper::New_ctor();
            curve->Reset();
            auto canvas = get_canvas();
            UnityW<HMUI::CurvedCanvasSettings> settings;
            if (canvas) settings = curve->GetCurvedCanvasSettings(canvas);
            Vector4 bend{settings ? settings->get_radius() : 0, 0, 0, 0}, none{0, 0, 0, 0};
            auto color = Color32::op_Implicit___UnityEngine__Color32(get_color());
            auto cut = std::min({round, wide / 2, tall / 2});
            auto arc = cut <= 0 ? 0 : cut < 2 ? 5 : 8;
            auto middle = std::max(1, static_cast<int>(std::ceil((wide - 2 * cut) / 5)));

            auto count = 0;
            auto corner = [&](float x, float y) {
                float u = (x - left) / wide, v = (y - low) / tall;
                mesh->AddVert({x, y, 0}, color, {part[0] + u * part[2], part[1] + v * part[3], 0, 0}, {u, v, 0, 0}, bend, none, {0, 0, 0}, none);
                count++;
            };
            // column after column from left to right, each as high as the corners leave it
            auto column = [&](float x, float c, Corners side) {
                auto on = Has(corners, side);
                corner(x, top - (on && Has(corners, Corners::Top) ? c : 0));
                corner(x, low + (on && Has(corners, Corners::Bottom) ? c : 0));
            };
            auto turn = [&](int i) { return static_cast<float>(i) * std::numbers::pi_v<float> / 2 / static_cast<float>(arc); };
            for (auto i = 0; i < arc; i++) column(left + cut * (1 - std::cos(turn(i))), cut * (1 - std::sin(turn(i))), Corners::Left);
            for (auto i = 0; i <= middle; i++) column(std::lerp(left + cut, right - cut, static_cast<float>(i) / static_cast<float>(middle)), 0, Corners::All);
            for (auto i = arc - 1; i >= 0; i--) column(right - cut * (1 - std::cos(turn(i))), cut * (1 - std::sin(turn(i))), Corners::Right);
            for (auto i = 0; i + 3 < count; i += 2) {
                mesh->AddTriangle(i, i + 2, i + 1);
                mesh->AddTriangle(i + 1, i + 2, i + 3);
            }
        });
    }

    // never quite clear, or the canvas might leave it out and nothing could point at it
    void Pointed::Show(bool on) { if (shape) shape->set_color({1, 1, 1, on ? 0.14f : 0.004f}); }
    void Pointed::OnDisable() { Safely("A row", [this] { Show(false); }); }
    void Pointed::OnPointerEnter(EventSystems::PointerEventData*) { Safely("A row", [this] { Show(true); }); }
    void Pointed::OnPointerExit(EventSystems::PointerEventData*) { Safely("A row", [this] { Show(false); }); }
    void Pointed::OnPointerClick(EventSystems::PointerEventData*) {
        // the sound the game's own buttons make; without it the press counts all the same
        Safely("The sound of a press", [] {
            static SafePtrUnity<GlobalNamespace::BasicUIAudioManager> sounds;
            if (!sounds) for (auto s : Resources::FindObjectsOfTypeAll<GlobalNamespace::BasicUIAudioManager*>()) { sounds = static_cast<GlobalNamespace::BasicUIAudioManager*>(s); break; }
            if (sounds) sounds->HandleButtonClickEvent();
        });
        Safely("A row", pressed);
    }

    // ------------------------------------------------------------ the parts

    /// The game cleans up what nothing of its own holds, so everything here is held. What the game itself throws away reads as null.
    struct Thing {
        SafePtrUnity<GameObject> object;
        SafePtrUnity<RectTransform> rect;
        SafePtrUnity<Shape> shape;
        SafePtrUnity<TMPro::TMP_Text> text;
        /// For Quick.
        SafePtr<Array<char16_t>> letters;
        SafePtrUnity<UI::Button> button;
        bool on = false;
        std::array<float, 4> at{};
        Label::Place place{.size = 0, .lines = 0};
        Align side = Align::Left;
        std::string shown = "\xff";
        bool markup = false;
        std::optional<OneFifteen::Color> color;

        /// Off while it is put together: some components look at their surroundings the moment they are switched on.
        static std::unique_ptr<Thing> Make(RectTransform* parent, const char* name) {
            auto t = std::make_unique<Thing>();
            auto o = GameObject::New_ctor(name);
            t->object = o;
            o->set_layer(5);
            o->SetActive(false);
            auto r = o->AddComponent<RectTransform*>();
            t->rect = r;
            r->SetParent(parent, false);
            r->set_anchorMin({0, 1});
            r->set_anchorMax({0, 1});
            r->set_pivot({0, 1});
            r->set_sizeDelta({0, 0});
            return t;
        }
        static std::unique_ptr<Thing> In(Group& g, const char* name) { return Make(Of(g).rect.ptr(), name); }
        static Thing& Of(const Piece& p) { return *p.it; }
    };

    static UnityEngine::Color Ours(OneFifteen::Color c) { return {c.r, c.g, c.b, c.a}; }

    Piece::Piece(std::unique_ptr<Thing> it) : it(std::move(it)) {}
    Piece::~Piece() = default;
    void Piece::On(bool on) {
        if (it->on == on) return;
        it->on = on;
        it->object->SetActive(on);
    }
    void Piece::Put(float x, float y, float w, float h) {
        std::array<float, 4> to{x, y, w, h};
        if (it->at == to) return;
        it->at = to;
        it->rect->set_anchoredPosition({x, -y});
        it->rect->set_sizeDelta({w, h});
    }

    Group::Group(void* screen, float x, float y, float scale) : Piece(Thing::Make(static_cast<RectTransform*>(screen), "One Fifteen")) {
        // it may sit in something of the game's that would put it in its row
        it->object->AddComponent<UI::LayoutElement*>()->set_ignoreLayout(true);
        Put(x, y, 0, 0);
        it->rect->set_localScale({scale, scale, 1});
        On(true);
    }
    Group::Group(Group& parent, float x, float y) : Piece(Thing::In(parent, "Group")) {
        Put(x, y, 0, 0);
        On(true);
    }

    Box::Box(Group& g, float x, float y, float w, float h, OneFifteen::Color c, float round, Corners corners) : Piece(Thing::In(g, "Box")) {
        auto s = it->object->AddComponent<Shape*>();
        it->shape = s;
        s->set_material(BSML::Helpers::GetUINoGlowMat());
        s->set_raycastTarget(false);
        s->round = round;
        s->corners = corners;
        Color(c);
        Put(x, y, w, h);
        On(true);
    }
    void Box::Color(OneFifteen::Color c) {
        if (it->color == c) return;
        it->color = c;
        it->shape->set_color(Ours(c));
    }
    void Box::Round(float round) {
        if (it->shape->round == round) return;
        it->shape->round = round;
        it->shape->SetVerticesDirty();
    }
    static void Picture(Thing& t, Texture2D* picture, std::array<float, 4> part) {
        auto s = t.shape.ptr();
        if (s->picture.unsafePtr() == picture && s->part == part) return;
        s->picture = picture;
        s->part = part;
        s->SetAllDirty();
    }

    Texture2D* MakePicture(std::span<const uint8_t> file, const std::string& name) {
        auto data = ArrayW<uint8_t>(static_cast<il2cpp_array_size_t>(file.size()));
        std::copy(file.begin(), file.end(), data.begin());
        auto t = Texture2D::New_ctor(2, 2, TextureFormat::RGBA32, true);
        t->set_name(name);
        t->set_wrapMode(TextureWrapMode::Clamp);
        // else it goes with the next change of scenes
        t->set_hideFlags(HideFlags::DontUnloadUnusedAsset);
        if (ImageConversion::LoadImage(t, data, true)) return t;
        Object::Destroy(t);
        return nullptr;
    }

    Art::Art(Group& g, const char* name, float x, float y, float w, float h, OneFifteen::Color c, bool upsideDown) : Box(g, x, y, w, h, c) {
        static const std::map<std::string_view, std::span<const uint8_t>> files{
            {"logo", {art_logo, art_logo_end}}, {"wordmark", {art_wordmark, art_wordmark_end}}, {"arrow", {art_arrow, art_arrow_end}}, {"cross", {art_cross, art_cross_end}}, {"tick", {art_tick, art_tick_end}}};
        // held for as long as the game runs
        static auto& made = *new std::map<std::string, SafePtrUnity<Texture2D>>();
        auto& t = made[name];
        if (!t) t = MakePicture(files.at(name), std::string("One Fifteen ") + name);
        Picture(Thing::Of(*this), t.ptr(), upsideDown ? std::array<float, 4>{0, 1, 1, -1} : std::array<float, 4>{0, 0, 1, 1});
    }

    void Cover::Show(const Core::Text& hash, bool dark) {
        auto t = Game::Instance->maps.Cover(hash);
        // the middle of the picture, whatever its shape
        auto shape = it->at[3] > 0 ? it->at[2] / it->at[3] : 1, own = t ? static_cast<float>(t->get_width()) / static_cast<float>(std::max(1, t->get_height())) : 1;
        auto wide = std::min(1.f, shape / own), high = std::min(1.f, own / shape);
        Picture(*it, t, {(1 - wide) / 2, (1 - high) / 2, wide, high});
        auto light = dark ? 0.28f : 1;
        Color(t ? OneFifteen::Color{light, light, light} : Look::Raised);
    }

    bool Photo::Show(const MaybeText& id) {
        auto t = id ? Game::Instance->maps.Photo(*id) : nullptr;
        On(t);
        if (t) Picture(*it, t, {0, 0, 1, 1});
        return t;
    }

    // ------------------------------------------------------------ text

    namespace Font {
        static TMPro::TMP_FontAsset* It() { return BSML::Helpers::GetMainTextFont(); }
        /// How wide each letter is for its size, asked once. Below 0: there is none.
        static float Width(char16_t c) {
            static std::unordered_map<char16_t, float> known;
            auto [k, fresh] = known.try_emplace(c, -1.f);
            if (!fresh) return k->second;
            auto font = It();
            if (!font->HasCharacter(c, true, true)) return -1;
            TMPro::TMP_Character* l = nullptr;
            // one from another of the game's fonts is taken to be as wide as it is high
            auto own = font->get_characterLookupTable()->TryGetValue(c, ByRef<TMPro::TMP_Character*>(l)) && l;
            return k->second = own ? l->get_glyph()->get_metrics().get_horizontalAdvance() / static_cast<float>(font->get_faceInfo().get_pointSize()) : 1;
        }
        static bool Has(char16_t c) { return Width(c) >= 0; }
    }

    Label::Label(Group& g, Place p, Align side, OneFifteen::Color c) : Piece(Thing::In(g, "Label")) {
        // the text wakes up as the game's own do, inside something that is on
        On(true);
        auto t = BSML::Helpers::CreateText<HMUI::CurvedTextMeshPro*>(it->rect.ptr(), "", {0, 0});
        it->text = t;
        it->side = side;
        auto r = t->get_rectTransform();
        r->set_anchorMin({0, 0});
        r->set_anchorMax({1, 1});
        r->set_sizeDelta({0, 0});
        t->set_raycastTarget(false);
        t->set_richText(false);
        // it would make a "<" out of "\u003C", and that a tag
        t->set_parseCtrlCharacters(false);
        t->set_fontStyle(TMPro::FontStyles::Normal);
        t->set_overflowMode(TMPro::TextOverflowModes::Ellipsis);
        // our screens are never scaled: without this every text looks at its size each frame
        t->set_isTextObjectScaleStatic(true);
        Color(c);
        At(p.x, p.y, p.w, p.h, p.size, p.min, p.lines);
    }

    void Label::At(float x, float y, float w, float h, float size, float min, int lines) {
        auto t = it->text.ptr();
        auto& was = it->place;
        // the game's text shrinks and is cut by its full height too, which is far more than its capitals: it gets a taller box around the same middle
        if (lines == 1) Put(x, y + h / 2 - size, w, size * 2);
        else {
            auto face = Font::It()->get_faceInfo();
            auto point = static_cast<float>(face.get_pointSize());
            constexpr float step = 0.92f;
            // room for the lines at the largest, and not for one more at the smallest
            Put(x, y + size * ((step - face.get_capLine() / point) / 2 - (face.get_ascentLine() - face.get_capLine()) / point), w, size * (step * static_cast<float>(lines - 1) + 1.64f) + 0.1f);
            if (was.lines != lines) t->set_lineSpacing((step - face.get_lineHeight() / point) * 100);
        }
        if (was.lines != lines) {
            using At = TMPro::TextAlignmentOptions;
            t->set_enableWordWrapping(lines > 1);
            t->set_alignment(lines > 1 ? it->side == Align::Left ? At::TopLeft : it->side == Align::Right ? At::TopRight : At::Top : it->side == Align::Left ? At::CaplineLeft : it->side == Align::Right ? At::CaplineRight : At::Capline);
        }
        if (was.size != size || was.min != min) {
            t->set_fontSize(size);
            t->set_enableAutoSizing(min > 0);
            if (min > 0) {
                t->set_fontSizeMin(min);
                t->set_fontSizeMax(size);
            }
        }
        was = {x, y, w, h, size, min, lines};
    }

    static void Say(Thing& t, const std::string& s, bool markup) {
        if (t.shown == s && t.markup == markup) return;
        t.shown = s;
        t.markup = markup;
        t.text->set_richText(markup);
        t.text->set_text(s);
    }
    void Label::Text(const Core::Text& s) { Say(*it, Words::Clean(s, Font::Has), false); }
    void Label::Line(const OneFifteen::Line& l) {
        if (!l.who) return Text(l.text);
        Say(*it, "<color=" + l.who->name.Hex() + ">" + Unmarked(Words::Clean(l.who->team.name, Font::Has)) + "</color> " + l.text, true);
    }
    void Label::Quick(std::u16string_view s) {
        constexpr size_t Most = 160;
        if (!it->letters) it->letters = Array<char16_t>::NewLength(Most);
        ArrayW<char16_t> to(it->letters.ptr());
        auto n = std::min(s.size(), Most);
        std::copy_n(s.data(), n, to.begin());
        it->text->SetCharArray(to, 0, static_cast<int>(n));
    }
    Text Label::Clean(const Core::Text& s) { return Words::Clean(s, Font::Has); }
    void Label::Color(OneFifteen::Color c) {
        if (it->color == c) return;
        it->color = c;
        it->text->set_color(Ours(c));
    }
    void Label::Space(float space) { it->text->set_characterSpacing(space); }
    Text Label::Initial(const Core::Text& name) { return Words::Initial(name, Font::Has); }
    float Label::Width(const Core::Text& s, float size) {
        float w = 0;
        for (auto c : Words::Letters(Words::Clean(s, Font::Has))) w += std::max(0.f, Font::Width(static_cast<char16_t>(c)));
        return w * size;
    }

    // ------------------------------------------------------------ the button

    /// The game's own buttons, as BSML makes them for its layouts.
    struct Plain : BSML::ButtonTag { using ButtonTag::CreateObject; };
    struct Main : BSML::PrimaryButtonTag { using PrimaryButtonTag::CreateObject; };

    Push::Push(Group& g, const Core::Text& words, float x, float y, float w, float h, bool main, std::function<void()> pressed) : Piece(Thing::In(g, "Button")) {
        On(true);
        auto o = main ? Main().CreateObject(it->rect.ptr()) : Plain().CreateObject(it->rect.ptr());
        if (auto fit = o->GetComponent<UI::ContentSizeFitter*>()) {
            fit->set_horizontalFit(UI::ContentSizeFitter_FitMode::Unconstrained);
            fit->set_verticalFit(UI::ContentSizeFitter_FitMode::Unconstrained);
        }
        auto r = o->GetComponent<RectTransform*>();
        r->set_anchorMin({0, 0});
        r->set_anchorMax({1, 1});
        r->set_pivot({0.5f, 0.5f});
        r->set_anchoredPosition({0, 0});
        r->set_sizeDelta({0, 0});
        auto button = o->GetComponent<UI::Button*>();
        it->button = button;
        auto t = o->GetComponentInChildren<TMPro::TextMeshProUGUI*>(true);
        it->text = t;
        // some of the words are the server's
        t->set_richText(false);
        t->set_parseCtrlCharacters(false);
        // a word never goes on in a second line
        t->set_enableWordWrapping(false);
        button->get_onClick()->AddListener(custom_types::MakeDelegate<Events::UnityAction*>(std::function<void()>([pressed = std::move(pressed)] { Safely("A button", pressed); })));
        At(x, y, w, h);
        Text(words);
    }
    /// As large as its words fit into it.
    static void Fit(Thing& t) {
        auto size = Push::Size(t.shown, t.at[2]);
        if (t.place.size == size) return;
        t.place.size = size;
        t.text->set_fontSize(size);
    }
    void Push::At(float x, float y, float w, float h) {
        // the button keeps one unit free above and below itself
        Put(x, y - 1, w, h + 2);
        Fit(*it);
    }
    void Push::Text(const Core::Text& s) {
        Say(*it, Words::Clean(s, Font::Has), false);
        Fit(*it);
    }
    void Push::Enabled(bool on) { if (it->button->get_interactable() != on) it->button->set_interactable(on); }

    // ------------------------------------------------------------ what lies over a row

    Touch::Touch(Group& g, float round, std::function<void()> pressed) : Piece(Thing::In(g, "Touch")) {
        auto s = it->object->AddComponent<Shape*>();
        it->shape = s;
        s->set_material(BSML::Helpers::GetUINoGlowMat());
        s->set_raycastTarget(true);
        s->round = round;
        auto p = it->object->AddComponent<Pointed*>();
        p->shape = s;
        p->pressed = std::move(pressed);
        p->Show(false);
        On(true);
    }

    void PutLogo(Transform* button) {
        Group g(button, 3, 0);
        auto r = Thing::Of(g).rect.ptr();
        r->set_anchorMin({0, 0.5f});
        r->set_anchorMax({0, 0.5f});
        Art(g, "logo", 0, -2.7f, 5.4f, 5.4f);
    }
}
