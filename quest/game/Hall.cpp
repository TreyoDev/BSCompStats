#include "Hall.hpp"

#include <cstring>
#include <map>

#include "../look/Parts.hpp"
#include "Game.hpp"
#include "GlobalNamespace/BeatmapDataItem.hpp"
#include "GlobalNamespace/BombNoteController.hpp"
#include "GlobalNamespace/BoolSO.hpp"
#include "GlobalNamespace/ColorNoteVisuals.hpp"
#include "GlobalNamespace/ConditionalMaterialSwitcher.hpp"
#include "GlobalNamespace/MaterialPropertyBlockController.hpp"
#include "GlobalNamespace/NoteController.hpp"
#include "GlobalNamespace/NoteCutParticlesEffect.hpp"
#include "GlobalNamespace/NoteLineLayer.hpp"
#include "GlobalNamespace/ObstacleData.hpp"
#include "GlobalNamespace/SaberModelController.hpp"
#include "GlobalNamespace/SaberTrail.hpp"
#include "GlobalNamespace/SaberTrailRenderer.hpp"
#include "GlobalNamespace/SetSaberGlowColor.hpp"
#include "Paint.hpp"
#include "System/Collections/Generic/LinkedListNode_1.hpp"
#include "System/Collections/Generic/LinkedList_1.hpp"
#include "UnityEngine/Bounds.hpp"
#include "UnityEngine/Color32.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Graphics.hpp"
#include "UnityEngine/LightProbeProxyVolume.hpp"
#include "UnityEngine/MaterialPropertyBlock.hpp"
#include "UnityEngine/MeshFilter.hpp"
#include "UnityEngine/MeshRenderer.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/RectTransform.hpp"
#include "UnityEngine/Rendering/LightProbeUsage.hpp"
#include "UnityEngine/Rendering/MeshUpdateFlags.hpp"
#include "UnityEngine/Rendering/ShadowCastingMode.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/SceneManagement/Scene.hpp"
#include "UnityEngine/Transform.hpp"
#include "UnityEngine/Vector2.hpp"
#include "bsml/shared/BSML/FloatingScreen/FloatingScreen.hpp"

namespace OneFifteen {
    using namespace GlobalNamespace;
    using namespace UnityEngine;
    using namespace Shapes;
    namespace Lane = Core::Lane;
    using Core::Block, Core::Note, Core::Timeline;
    using Tint = UnityEngine::Color;

    namespace {
        // as the game's own blocks
        constexpr int Layer = 0;
        /// On one lane in one frame. No map has as many in sight, but what a game sends is its own word.
        constexpr int MostNotes = 256;
        constexpr int TrailRows = 40;
        constexpr double TrailLong = 0.2;

        float Clamp01(float v) { return std::clamp(v, 0.0f, 1.0f); }
        Vector3 There(Point p) { return {p.x, p.y, p.z}; }

        /// One mesh of a model of the game's, and how it is tinted.
        struct Part {
            SafePtrUnity<Mesh> mesh;
            SafePtrUnity<Material> ink;
            int parts = 1;
            Mat at;
            /// What of it takes the block's or saber's colour, and how much of it.
            std::vector<std::pair<std::string, Tint>> tints;
            std::map<uint32_t, SafePtr<MaterialPropertyBlock>> said;

            void Draw(const Mat& m, const Tint& c) {
                auto part = [](float v) { return static_cast<uint32_t>(std::lround(Clamp01(v) * 255)); };
                auto& p = said[part(c.r) << 24 | part(c.g) << 16 | part(c.b) << 8 | part(c.a)];
                if (!p) {
                    p = MaterialPropertyBlock::New_ctor();
                    for (auto& [name, t] : tints) p->SetColor(StringW(name), {c.r * t.r, c.g * t.g, c.b * t.b, c.a * t.a});
                }
                auto to = Paint::Theirs(m * at);
                for (int i = 0; i < parts; i++) Graphics::DrawMesh(mesh.ptr(), to, ink.ptr(), Layer, nullptr, i, p.ptr(), Rendering::ShadowCastingMode::Off, false, nullptr, Rendering::LightProbeUsage::Off, nullptr);
            }
        };
        using Model = std::vector<Part>;
        void Draw(Model& of, const Mat& m, const Tint& c) { for (auto& p : of) p.Draw(m, c); }

        /// The models as they are stored have the materials for headsets that draw a glow around things, and another set beside them. Which of the two is
        /// chosen as each is made, which those that are only looked up never are: so it is chosen here, in the same way.
        Material* InkOf(MeshRenderer* r) {
            Material* ink = r->get_sharedMaterial().unsafePtr();
            auto s = r->get_gameObject()->GetComponent<ConditionalMaterialSwitcher*>();
            if (!s) return ink;
            auto fine = false;
            Safely("Which material", [&] { if (s->_value) fine = s->_value->get_value(); });
            auto own = fine ? s->_material1 : s->_material0;
            return own ? own.unsafePtr() : ink;
        }

        std::vector<std::pair<std::string, Tint>> TintsOf(MeshRenderer* r) {
            std::vector<std::pair<std::string, Tint>> all;
            if (auto s = r->get_gameObject()->GetComponent<SetSaberGlowColor*>()) {
                if (auto pairs = s->_propertyTintColorPairs) for (auto p : pairs) if (p) all.emplace_back(static_cast<std::string>(p->property), p->tintColor);
                return all;
            }
            auto above = r->get_gameObject()->GetComponentInParent(static_cast<System::Type*>(csTypeOf(ColorNoteVisuals*)), true);
            auto v = reinterpret_cast<ColorNoteVisuals*>(above.unsafePtr());
            auto c = r->get_gameObject()->GetComponent<MaterialPropertyBlockController*>();
            if (!v || !c || !v->_materialPropertyBlockControllers) return all;
            for (auto x : v->_materialPropertyBlockControllers) if (x.unsafePtr() == c) { all.emplace_back("_Color", Tint(1, 1, 1, v->_defaultColorAlpha)); break; }
            return all;
        }

        /// Measured from the part the game itself moves and turns, which may lie anyhow in the model as it is stored.
        Model ModelOf(Transform* root, const std::function<bool(MeshRenderer*, const std::string&)>& which) {
            auto from = Paint::Ours(Matrix4x4::TRS(root->get_position(), root->get_rotation(), {1, 1, 1}).get_inverse());
            Model all;
            for (auto r : PartsIn<MeshRenderer>(root->get_gameObject())) {
                if (!which(r, static_cast<std::string>(r->get_name()))) continue;
                auto f = r->get_gameObject()->GetComponent<MeshFilter*>();
                auto ink = InkOf(r);
                Mesh* mesh = f ? f->get_sharedMesh().unsafePtr() : nullptr;
                if (!mesh || !ink) continue;
                all.push_back(Part{.mesh = mesh, .ink = ink, .parts = mesh->get_subMeshCount(), .at = from * Paint::Ours(r->get_transform()->get_localToWorldMatrix()), .tints = TintsOf(r), .said = {}});
            }
            if (all.empty()) Log.warn("Nothing to be drawn of {}", static_cast<std::string>(root->get_name()));
            return all;
        }

        template <class T> T* Prefab(std::string_view name) {
            for (auto x : Resources::FindObjectsOfTypeAll<T*>()) if (x && x->get_name() == name && !x->get_gameObject()->get_scene().IsValid()) return x;
            throw std::runtime_error("the game has no " + std::string(name));
        }
        Transform* Moved(GameObject* note) {
            auto n = note->GetComponent<NoteController*>();
            if (!n || !n->_noteTransform) throw std::runtime_error("the game's blocks are not as they were");
            return n->_noteTransform.unsafePtr();
        }

        struct Trail {
            SafePtrUnity<Mesh> mesh;
            SafePtr<Array<Vector3>> at;
            void Put(int i, const Core::Place& hand) {
                ArrayW<Vector3> to(at.ptr());
                to[i * 2] = There(Mat::At(hand) * Point{0, 0, 1});
                to[i * 2 + 1] = {hand.x, hand.y, hand.z};
            }
            void Done() {
                mesh->SetVertices(at.ptr(), 0, TrailRows * 2, Rendering::MeshUpdateFlags(Rendering::MeshUpdateFlags::DontRecalculateBounds.value__ | Rendering::MeshUpdateFlags::DontValidateIndices.value__));
            }
        };
        struct Row {
            Text id;
            Mat at;
            OneFifteen::Color team;
            Tint colors[2];
            std::optional<Core::Begin> start;
            Trail trails[2];
            SafePtrUnity<GameObject> sign;
            std::unique_ptr<Label> name, numbers;
            std::optional<double> sparkedTo;
            bool signOn = true;
        };
        struct Wall { double time, duration; int line, layer, width, height; };

        const OneFifteen::Color Floor{0.03f, 0.03f, 0.04f}, Skin{0.75f, 0.75f, 0.78f}, Glass{0.05f, 0.05f, 0.06f}, WallColor{0.42f, 0.07f, 0.1f};
    }

    struct Hall::Things : Paint {
        using Paint::Draw;
        /// Edges of walls are the most of anything.
        Things() : Paint(Layer, 4096) {}

        SafePtrUnity<GameObject> object;
        Model cube, arrow, dot, link, bomb, saber;
        SafePtrUnity<Material> trail;
        SafePtrUnity<Mesh> box;
        SafePtrUnity<NoteCutParticlesEffect> sparks;
        std::vector<Wall> walls;
        std::vector<Row> rows;
        float speed = 0, distance = 0;

        // ------------------------------------------------------------ the game's own models

        void Models() {
            auto note = Moved(Prefab<ColorNoteVisuals>("NormalGameNote")->get_gameObject());
            cube = ModelOf(note, [](auto, auto& n) { return n == "NoteCube"; });
            arrow = ModelOf(note, [](auto r, auto& n) { return r->get_enabled() && n.starts_with("NoteArrow"); });
            // (it is stored switched off, and the game switches it on for each block that has no arrow)
            dot = ModelOf(note, [](auto, auto& n) { return n.starts_with("NoteCircle"); });
            link = ModelOf(Moved(Prefab<ColorNoteVisuals>("BurstSliderNote")->get_gameObject()), [](auto r, auto& n) { return r->get_enabled() || n.starts_with("Circle"); });
            bomb = ModelOf(Moved(Prefab<BombNoteController>("BombNote")->get_gameObject()), [](auto r, auto&) { return r->get_enabled(); });
            auto s = Prefab<SaberModelController>("BasicSaberModel");
            saber = ModelOf(s->get_transform().unsafePtr(), [](auto r, auto&) { return r->get_enabled() && r->get_gameObject()->template GetComponent<SetSaberGlowColor*>(); });
            if (auto t = s->get_gameObject()->GetComponent<SaberTrail*>(); t && t->_trailRendererPrefab)
                if (auto r = t->_trailRendererPrefab->get_gameObject()->GetComponent<MeshRenderer*>()) trail = InkOf(r);
            for (auto x : Resources::FindObjectsOfTypeAll<NoteCutParticlesEffect*>()) if (x && x->get_gameObject()->get_scene().IsValid()) { sparks = x; break; }
            // no light falls on it, and it is as bright all around as the thin things it is for
            auto b = Shapes::Box(1, 1, 1, 0);
            b.front.insert(b.front.end(), b.sides.begin(), b.sides.end());
            b.sides.clear();
            box = Made(b);
        }

        void Walls(IReadonlyBeatmapData* map) {
            auto list = map->get_allBeatmapDataItems();
            auto first = list ? list->head : nullptr;
            for (auto n = first; n; n = n->next == first ? nullptr : n->next)
                if (auto w = il2cpp_utils::try_cast<ObstacleData>(n->item).value_or(nullptr))
                    walls.push_back({w->get_time(), w->get_duration(), w->get_lineIndex(), w->get_lineLayer().value__, w->get_width(), w->get_height()});
            std::stable_sort(walls.begin(), walls.end(), [](auto& a, auto& b) { return a.time < b.time; });
        }

        void Take() {
            Safely("Taking the players away", [&] {
                rows.clear();
                Clean();
                if (!object) return;
                // it goes at the end of this frame: off before that. The names are in it
                object->SetActive(false);
                UnityEngine::Object::Destroy(object.ptr());
                object.clear();
            });
        }
        // (also when it could not be made as a whole)
        ~Things() { Take(); }

        // ------------------------------------------------------------ names

        void Sign(Row& r, const Text& name, OneFifteen::Color c) {
            constexpr float Size = 2.4f;
            auto over = r.at * Point{0, 2.75f, 3};
            auto screen = BSML::FloatingScreen::CreateFloatingScreen({64, 18}, false, There(over), Quaternion::get_identity());
            r.sign = screen->get_gameObject();
            auto t = screen->get_transform();
            auto s = t->get_localScale();
            t->set_localScale({s.x * Size, s.y * Size, s.z * Size});
            t->SetParent(object->get_transform(), true);
            Group g(screen->GetComponent<RectTransform*>(), 0, 0);
            r.name = std::make_unique<Label>(g, Label::Place{0, -0.6f, 64, 11.2f, 8, 4}, Align::Center, c);
            r.numbers = std::make_unique<Label>(g, Label::Place{0, 9.15f, 64, 7.7f, 5.5f, 2.75f}, Align::Center, Look::Ink);
            r.name->Text(name);
        }

        // ------------------------------------------------------------ every frame

        void Plain(const Mat& lane, Point middle, Point size, OneFifteen::Color c) { Of(box, 0, c)->Add(lane * Mat::At(middle, size)); }

        /// Their own colours are known once their first batch is here.
        void Dress(Row& r) {
            if (auto& c = r.start->colors) {
                auto theirs = [](const Text& hex) { auto x = OneFifteen::Color::Hex(hex); return Tint(x.r, x.g, x.b, 1); };
                r.colors[0] = theirs(c->first);
                r.colors[1] = theirs(c->second);
            }
            for (int k = 0; k < 2; k++) {
                auto m = Keep(Mesh::New_ctor());
                auto& t = r.trails[k];
                t.mesh = m;
                t.at = Array<Vector3>::NewLength(TrailRows * 2);
                m->set_name("One Fifteen trail");
                m->MarkDynamic();
                ArrayW<Vector2> uv(static_cast<il2cpp_array_size_t>(TrailRows * 2));
                ArrayW<Tint> colors(static_cast<il2cpp_array_size_t>(TrailRows * 2));
                std::vector<int> corners;
                for (int i = 0; i < TrailRows; i++) {
                    auto age = static_cast<float>(i) / (TrailRows - 1);
                    uv[i * 2] = {0, age};
                    uv[i * 2 + 1] = {1, age};
                    // white at the blade and see-through, as the game has it
                    auto p = Clamp01(0.5f + age * 2);
                    auto c = Tint(1 + (r.colors[k].r - 1) * p, 1 + (r.colors[k].g - 1) * p, 1 + (r.colors[k].b - 1) * p, 1).get_linear();
                    c.a = 0.3f * (1 - age);
                    colors[i * 2] = colors[i * 2 + 1] = c;
                    if (i < TrailRows - 1) for (auto v : {0, 2, 1, 1, 2, 3, 0, 1, 2, 1, 3, 2}) corners.push_back(i * 2 + v);
                }
                m->set_vertices(t.at.ptr());
                m->set_uv(uv);
                m->set_colors(colors);
                m->set_triangles(Numbers(corners));
                m->set_bounds(Bounds({0, 0, 0}, {100, 100, 100}));
            }
        }

        void Draw(Row& r, const std::optional<double>& now, const Timeline* line, bool inside) {
            constexpr float Near = -1.1f, Far = 28, Wide = 2.9f, Edge = 0.035f, Middle = (Near + Far) / 2, Long = Far - Near;
            Plain(r.at, {0, -0.03f, Middle}, {Wide, 0.06f, Long}, Floor);
            for (auto x : {-Wide / 2, Wide / 2}) Plain(r.at, {x, 0, Middle}, {Edge, 0.07f, Long}, r.team);
            Plain(r.at, {0, 0, Near}, {Wide, 0.07f, Edge}, r.team);
            if (!now || !line || !line->Any()) return;
            if (!r.start) {
                if (!line->Start()) return;
                r.start = line->Start();
                Dress(r);
            }
            auto t = std::min(*now, line->To());
            auto jump = r.start->jumpDistance >= 2 && r.start->jumpDistance <= 100 ? r.start->jumpDistance : distance;
            DrawWalls(r, t, jump);
            Blocks(r, *line, t, jump);

            Core::Places f;
            if (!line->PoseAt(t, f)) return;
            if (!inside) {
                auto head = r.at * Mat::At(f.head);
                Plain(head, {0, 0, -0.06f}, {0.17f, 0.23f, 0.17f}, Skin);
                Plain(head, {0, 0.02f, 0.06f}, {0.19f, 0.11f, 0.1f}, Glass);
            }
            OneFifteen::Draw(saber, r.at * Mat::At(f.left), r.colors[0]);
            OneFifteen::Draw(saber, r.at * Mat::At(f.right), r.colors[1]);
            if (!trail) return;
            for (int k = 0; k < TrailRows; k++) {
                if (k > 0) line->PoseAt(t - k * TrailLong / (TrailRows - 1), f);
                r.trails[0].Put(k, f.left);
                r.trails[1].Put(k, f.right);
            }
            for (auto& x : r.trails) { x.Done(); Draw(x.mesh.ptr(), 0, trail.ptr(), r.at); }
        }

        void Blocks(Row& r, const Timeline& line, double t, float jump) {
            auto lift = Lane::Lift(*r.start);
            // after a jump in time nothing is made up for: only what was cut since the last frame
            auto from = r.sparkedTo && t > *r.sparkedTo && t - *r.sparkedTo < 0.2 ? *r.sparkedTo : t;
            auto n = 0;
            line.Notes(t - 0.7, t + jump / 2 / speed, [&](const Note& note) {
                if (n++ >= MostNotes) return;
                if (note.end != Note::Miss && note.time > from && note.time <= t) Spark(r, note, lift, jump);
                auto b = Lane::Full(note, t, jump, speed, lift);
                if (!b) return;
                auto m = r.at * Mat::At(*b);
                if (b->what == Block::Bomb) return OneFifteen::Draw(bomb, m, Tint(1, 1, 1, 1));
                auto& c = r.colors[b->side];
                if (b->what == Block::Link) return OneFifteen::Draw(link, m, c);
                OneFifteen::Draw(cube, m, c);
                OneFifteen::Draw(b->what == Block::Arrow ? arrow : dot, m, c);
            });
            r.sparkedTo = t;
        }

        void Spark(Row& r, const Note& n, float lift, float jump) {
            if (!sparks) return;
            auto of = [&](int i) { return Point{n.cut[i], n.cut[i + 1], n.cut[i + 2]}; };
            auto none = [](Point p) { return p.x == 0 && p.y == 0 && p.z == 0; };
            auto way = of(1), point = of(6), normal = of(9);
            if (none(point)) {
                auto b = Lane::Full(n, n.time - 0.001, jump, speed, lift);
                if (!b) return;
                point = {b->x, b->y, b->z};
            }
            if (none(normal)) normal = {1, 0, 0};
            auto length = std::hypot(way.x, way.y, way.z);
            if (length < 1e-5f) way = {0, -1, 0};
            else way = {way.x / length, way.y / length, way.z / length};
            auto c = n.end == Note::Good ? r.colors[n.color == 1] : Tint(0.5f, 0.5f, 0.5f, 1);
            auto part = [](float v) { return static_cast<uint8_t>(std::lround(Clamp01(v) * 255)); };
            Color32 color;
            color.r = part(c.r); color.g = part(c.g); color.b = part(c.b); color.a = part(c.a);
            sparks->SpawnParticles(There(r.at * point), There(normal), There(way), std::clamp(n.cut[0], 2.0f, 40.0f), {0, 0, -speed}, color, 50, 15, 1);
        }

        void DrawWalls(Row& r, double t, float jump) {
            auto half = jump / 2;
            for (auto& w : walls) {
                if (w.time > t + half / speed) break;
                if (w.time + w.duration < t - 0.5) continue;
                auto a = std::max(static_cast<float>(w.time - t) * speed + 0.65f, -1.0f), b = std::min(static_cast<float>(w.time + w.duration - t) * speed + 0.65f, half);
                if (b <= a) continue;
                constexpr float e = 0.018f;
                float x = (static_cast<float>(w.line) - 2 + static_cast<float>(w.width) / 2) * Lane::Line, low = static_cast<float>(w.layer) * Lane::Line + 0.1f,
                    high = std::min(3.1f, low + static_cast<float>(w.height) * Lane::Line), wide = static_cast<float>(w.width) * Lane::Line - 0.02f;
                for (auto y : {low, high}) for (auto s : {-wide / 2, wide / 2}) Plain(r.at, {x + s, y, (a + b) / 2}, {e, e, b - a}, WallColor);
                for (auto z : {a, b}) {
                    for (auto y : {low, high}) Plain(r.at, {x, y, z}, {wide, e, e}, WallColor);
                    for (auto s : {-wide / 2, wide / 2}) Plain(r.at, {x + s, (low + high) / 2, z}, {e, high - low, e}, WallColor);
                }
            }
        }
    };

    Hall::Hall(const std::vector<Core::RunPlayer>& players, const Sides* sides, const UnityEngine::Color (&colors)[2], IReadonlyBeatmapData* map, float speed, float distance) : it(std::make_unique<Things>()) {
        it->speed = speed;
        it->distance = distance;
        it->object = GameObject::New_ctor("One Fifteen hall");
        it->Paint::Plain();
        if (!it->plain) throw std::runtime_error("the game has nothing to draw with");
        it->Models();
        Safely("The map's walls", [&] { it->Walls(map); });
        auto n = std::min<int>(static_cast<int>(players.size()), Lane::Most);
        for (int i = 0; i < n; i++) {
            auto side = sides ? OneFifteen::Of(*sides, players[i].teamId) : nullptr;
            auto& r = it->rows.emplace_back();
            r.id = players[i].id;
            r.at = Mat::At(Point{Lane::FullX(i, n), 0, 0});
            r.team = side ? side->line : Look::Muted;
            r.colors[0] = colors[0];
            r.colors[1] = colors[1];
            it->Sign(r, players[i].name, side ? side->name : Look::Ink);
        }
    }

    Hall::~Hall() = default;

    int Hall::Count() const { return static_cast<int>(it->rows.size()); }
    void Hall::Say(int i, const Text& numbers) { if (i < Count()) it->rows[i].numbers->Text(numbers); }
    void Hall::Face(float turn) { for (auto& r : it->rows) if (r.sign) r.sign->get_transform()->set_rotation(Quaternion::Euler(0, turn, 0)); }

    void Hall::Draw(const std::optional<double>& now, const Line& line) {
        for (int i = 0; i < Count(); i++) {
            auto& r = it->rows[i];
            auto on = only < 0 || only == i;
            if (auto sign = on && inside != i; r.sign && sign != r.signOn) r.sign->SetActive(r.signOn = sign);
            if (!on) continue;
            auto drawn = false;
            if (now && line) line(r.id, [&](const Timeline& l) { drawn = true; it->Draw(r, now, &l, inside == i); });
            if (!drawn) it->Draw(r, now, nullptr, inside == i);
        }
        it->Paint::Draw();
    }
}
