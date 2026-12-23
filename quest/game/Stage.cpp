#include "Stage.hpp"

#include <cstring>
#include <map>
#include <tuple>

#include "../look/Parts.hpp"
#include "Game.hpp"
#include "StageShapes.hpp"
#include "UnityEngine/Bounds.hpp"
#include "UnityEngine/Color.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Graphics.hpp"
#include "UnityEngine/HideFlags.hpp"
#include "UnityEngine/LightProbeProxyVolume.hpp"
#include "UnityEngine/Material.hpp"
#include "UnityEngine/MaterialPropertyBlock.hpp"
#include "UnityEngine/Matrix4x4.hpp"
#include "UnityEngine/Mesh.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/RectTransform.hpp"
#include "UnityEngine/Rendering/LightProbeUsage.hpp"
#include "UnityEngine/Rendering/MeshUpdateFlags.hpp"
#include "UnityEngine/Rendering/ShadowCastingMode.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/Shader.hpp"
#include "UnityEngine/SystemInfo.hpp"
#include "UnityEngine/Transform.hpp"
#include "UnityEngine/Vector2.hpp"
#include "UnityEngine/Vector3.hpp"
#include "bsml/shared/BSML/FloatingScreen/FloatingScreen.hpp"
#include "bsml/shared/Helpers/getters.hpp"

/// The stage's frames, for as long as there is one.
DECLARE_CLASS_CODEGEN(OneFifteen, StageFrame, UnityEngine::MonoBehaviour) {
    DECLARE_INSTANCE_METHOD(void, LateUpdate);
    DECLARE_INSTANCE_METHOD(void, OnDestroy);
};
DEFINE_TYPE(OneFifteen, StageFrame);

namespace OneFifteen {
    using namespace UnityEngine;
    using namespace Shapes;
    namespace Lane = Core::Lane;
    using Core::Block;

    namespace {
        // as the game's screens
        constexpr int Layer = 5;
        /// Of one shape in one colour, in one frame.
        constexpr size_t Most = 256;
        static_assert(sizeof(Mat) == sizeof(Matrix4x4) && sizeof(Point) == sizeof(Vector3));

        UnityEngine::Color Ours(OneFifteen::Color c, float a) { return {c.r, c.g, c.b, a}; }
        Matrix4x4 Theirs(const Mat& m) { Matrix4x4 o; std::memcpy(static_cast<void*>(&o), &m, sizeof o); return o; }

        /// One shape in one colour, as often as it is there in this frame.
        struct Pile {
            SafePtrUnity<Mesh> mesh;
            int part;
            SafePtrUnity<Material> ink;
            std::vector<Mat> at;
            void Add(const Mat& m) { if (at.size() < Most) at.push_back(m); }
        };
        /// A shape whose front has its full colour and whose sides are darker.
        struct Pair {
            Pile *front = nullptr, *sides = nullptr;
            void Add(const Mat& m) const { front->Add(m); sides->Add(m); }
        };
        struct Trail {
            SafePtrUnity<Mesh> mesh;
            SafePtr<Array<Vector3>> at;
            SafePtrUnity<Material> ink;
        };
        struct Row {
            Mat at;
            Pair ground, edge;
            Pair arrows[2], links[2], blades[2], gone[2], goneLinks[2];
            Trail trails[2];
            bool dressed = false, still = false;
            std::optional<std::pair<Text, Text>> colors;
            SafePtrUnity<GameObject> sign;
            std::unique_ptr<Label> name;
            OneFifteen::Color ink;
        };
    }

    struct Stage::Inside {
        std::function<const std::vector<Core::Shown>*()> frame;
        std::function<void()> gone;
        /// Held so that nothing else gets its address; looked at only to know it again, also while it is on its way out.
        SafePtr<StageFrame> frames;
        StageFrame* isFrames = nullptr;
        SafePtrUnity<GameObject> object;
        /// What nobody but us takes away: the game does not know that these are ours.
        std::vector<SafePtrUnity<UnityEngine::Object>> made;
        std::map<std::tuple<Mesh*, int, int>, std::unique_ptr<Pile>> piles;
        std::map<int, SafePtrUnity<Material>> inks;
        std::vector<Row> rows;
        /// Who stands on it, and in which colours.
        std::optional<Text> cast;
        SafePtrUnity<Material> plain;
        /// How the lists get to the game: one for all of them, as it takes them over at once.
        SafePtr<Array<Matrix4x4>> list;
        bool together = false, glowing = false;
        SafePtrUnity<Mesh> block, link, box, arrow, dot, spot, bomb, flash;
        Pile *arrowInk = nullptr, *dotInk = nullptr, *spotInk = nullptr, *flashInk = nullptr, *badInk = nullptr;
        Pair head, grip, bombs;

        // ------------------------------------------------------------ what it is made of

        template <class T> T* Keep(T* thing) {
            thing->set_hideFlags(HideFlags::DontSave);
            made.emplace_back(static_cast<UnityEngine::Object*>(thing));
            return thing;
        }

        /// A plain colour, drawn right for both eyes at once. "Custom/Glowing" is what the menu's pointer is drawn with, so it is there whenever a menu
        /// is, and Quest's build of 1.40.8 has it for both eyes and for many at once (looked up in sharedassets_assets_all, as are the others).
        /// The others are for another version of the game.
        void Plain() {
            static constexpr const char* Shaders[] = {"Custom/Glowing", "Custom/GlowingInstancedHD", "Custom/GlowingInstancedLW"};
            // (Shader.Find does not know what comes out of the game's bundles)
            auto all = Resources::FindObjectsOfTypeAll<Shader*>();
            for (std::string_view name : Shaders)
                for (auto s : all) {
                    if (!s || s->get_name() != name || !s->get_isSupported()) continue;
                    auto m = Keep(Material::New_ctor(s));
                    m->set_name("One Fifteen");
                    if (name == Shaders[0]) m->EnableKeyword("_CUTOUT_NONE");
                    m->set_renderQueue(2000);
                    together = SystemInfo::get_supportsInstancing();
                    m->set_enableInstancing(together);
                    glowing = true;
                    plain = m;
                    return Log.info("The stage is drawn with {}{}", name, together ? "" : ", one by one");
                }
            plain = BSML::Helpers::GetUINoGlowMat();
            if (!plain) Log.error("The stage cannot be drawn: none of the game's shaders for it is there");
            else Log.warn("The stage is drawn with the shader for screens, which does not know near from far: none of its own is there");
        }

        Material* Ink(OneFifteen::Color c) {
            auto part = [](float v) { return static_cast<int>(std::lround(std::clamp(v, 0.f, 1.f) * 255)); };
            auto& m = inks[part(c.r) << 16 | part(c.g) << 8 | part(c.b)];
            if (!m) {
                m = Keep(Material::New_ctor(plain.ptr()));
                // no alpha: that is what the game makes a glow of. (The menu's fog goes by it too: at 4 m that is 7% at most)
                m->set_color(Ours(c, glowing ? 0 : 1));
            }
            return m.ptr();
        }

        Pile* Of(SafePtrUnity<Mesh>& mesh, int part, OneFifteen::Color c) {
            auto k = Ink(c);
            auto& p = piles[{mesh.ptr(), part, k->GetInstanceID()}];
            if (!p) {
                p = std::make_unique<Pile>(Pile{mesh, part, k, {}});
                p->at.reserve(Most);
            }
            return p.get();
        }
        Pair Both(SafePtrUnity<Mesh>& mesh, OneFifteen::Color c, float dark = 0.6f) { return {Of(mesh, 0, c), Of(mesh, 1, Look::Black.To(c, dark))}; }

        static ArrayW<Vector3> Points(std::span<const Point> from) {
            ArrayW<Vector3> a(static_cast<il2cpp_array_size_t>(from.size()));
            std::memcpy(static_cast<void*>(a.begin()), from.data(), from.size_bytes());
            return a;
        }
        static ArrayW<int> Numbers(const std::vector<int>& from) {
            ArrayW<int> a(static_cast<il2cpp_array_size_t>(from.size()));
            std::copy(from.begin(), from.end(), a.begin());
            return a;
        }
        Mesh* Made(const Shape& s) {
            auto m = Keep(Mesh::New_ctor());
            m->set_name("One Fifteen");
            m->set_vertices(Points(s.at));
            m->set_subMeshCount(s.sides.empty() ? 1 : 2);
            m->SetTriangles(Numbers(s.front), 0);
            if (!s.sides.empty()) m->SetTriangles(Numbers(s.sides), 1);
            m->RecalculateBounds();
            m->UploadMeshData(true);
            return m;
        }

        void Shapes() {
            Plain();
            if (!plain) return;
            list = Array<Matrix4x4>::NewLength(Most);
            constexpr auto s = Lane::BlockSize, front = -Lane::BlockDeep / 2 - 0.01f;
            block = Made(Shapes::Box(s, s, Lane::BlockDeep, 0.05f));
            link = Made(Shapes::Box(s, s * 0.35f, Lane::BlockDeep, 0.03f));
            box = Made(Shapes::Box(1, 1, 1, 0));
            flash = Made(Shapes::Box(s, s, 0.02f, 0));
            arrow = Made(Flat({{-0.36f * s, 0.38f * s, front}, {0.36f * s, 0.38f * s, front}, {0, 0.06f * s, front}}));
            dot = Made(Round(front, 0.17f * s));
            spot = Made(Round(front, 0.1f * s));
            bomb = Made(Ball(0.2f));
            SafePtrUnity<Mesh> face = Made(Shapes::Box(Lane::HeadWide, Lane::HeadHigh, Lane::HeadWide, 0.05f));
            arrowInk = Of(arrow, 0, Look::White);
            dotInk = Of(dot, 0, Look::White);
            spotInk = Of(spot, 0, Look::White);
            flashInk = Of(flash, 0, Look::White);
            badInk = Of(flash, 0, Look::Bad);
            head = Both(face, Color::Hex("#d8d8d8"));
            grip = Both(box, Look::Muted);
            bombs = Both(bomb, Look::Edge);
        }

        // ------------------------------------------------------------ who is on it

        void Clear() {
            for (auto& r : rows) {
                r.name.reset();
                if (r.sign) UnityEngine::Object::Destroy(r.sign.ptr());
                for (auto& t : r.trails) if (t.mesh) UnityEngine::Object::Destroy(t.mesh.ptr());
            }
            rows.clear();
        }

        void Cast(const Core::WatchNow& now, const Sides& sides) {
            auto n = std::min<int>(static_cast<int>(now.players.size()), Lane::Most);
            auto who = now.runId;
            for (int i = 0; i < n; i++) {
                auto& p = now.players[i];
                auto side = OneFifteen::Of(sides, p.teamId);
                who += "\n" + p.id + "\n" + p.name + "\n" + (side ? side->line.Hex() + side->name.Hex() : "");
            }
            if (cast == who) return;
            cast = who;
            Clear();
            if (!plain) return;
            for (int i = 0; i < n; i++) {
                auto& p = now.players[i];
                auto side = OneFifteen::Of(sides, p.teamId);
                auto seat = Lane::At(i, n);
                auto team = side ? side->line : Look::Muted;
                auto& r = rows.emplace_back();
                r.at = Mat::At(seat);
                r.ground = Both(box, Look::Black.To(team, 0.4f));
                r.edge = Both(box, team);
                for (auto& t : r.trails) {
                    auto m = Keep(Mesh::New_ctor());
                    t.mesh = m;
                    m->set_name("One Fifteen trail");
                    m->MarkDynamic();
                    t.at = Array<Vector3>::NewLength(std::tuple_size_v<TrailPoints>);
                    m->set_vertices(t.at.ptr());
                    m->set_triangles(Numbers(TrailTriangles()));
                    m->set_bounds(Bounds({0, 0, 0}, {20, 20, 20}));
                }

                auto over = r.at * Point{0, Lane::Name, 0};
                auto sign = BSML::FloatingScreen::CreateFloatingScreen({32, 7}, false, {over.x, over.y, over.z}, Quaternion::Euler(0, seat.turn, 0));
                r.sign = sign->get_gameObject();
                sign->get_transform()->SetParent(object->get_transform(), true);
                Group g(sign->GetComponent<RectTransform*>(), 0, 0);
                r.ink = side ? side->name : Look::Ink;
                r.name = std::make_unique<Label>(g, Label::Place{0, 0, 32, 7, 5, 3.5f, 1}, Align::Center, r.ink);
                r.name->Text(p.name);
            }
        }

        /// The colours of their sabers are known once their first batch is here.
        void Dress(Row& r, const Core::Shown& s) {
            r.dressed = true;
            r.colors = s.colors;
            for (int i = 0; i < 2; i++) {
                auto c = Color::Hex(!s.colors ? (i ? Lane::Right : Lane::Left) : i ? s.colors->second : s.colors->first);
                auto gone = Look::Black.To(c, 0.35f);
                r.arrows[i] = Both(block, c);
                r.links[i] = Both(link, c);
                r.blades[i] = Both(box, c, 0.8f);
                r.gone[i] = Both(block, gone);
                r.goneLinks[i] = Both(link, gone);
                r.trails[i].ink = Ink(Look::Black.To(c, 0.45f));
            }
        }

        // ------------------------------------------------------------ every frame

        void Draw(const std::vector<Core::Shown>& all) {
            if (!plain || rows.empty()) return;
            constexpr float Middle = (Lane::Near + Lane::Far) / 2, Length = Lane::Far - Lane::Near;
            static const auto ground = Mat::At(Point{0, -0.03f, Middle}, {Lane::Wide, 0.06f, Length}), left = Mat::At(Point{-Lane::Wide / 2, -0.02f, Middle}, {0.08f, 0.08f, Length}),
                right = Mat::At(Point{Lane::Wide / 2, -0.02f, Middle}, {0.08f, 0.08f, Length});
            for (size_t i = 0; i < rows.size(); i++) {
                auto& r = rows[i];
                r.ground.Add(r.at * ground);
                r.edge.Add(r.at * left);
                r.edge.Add(r.at * right);
                if (i < all.size()) Draw(r, all[i]);
            }
            for (auto& [k, p] : piles) Draw(*p);
        }

        void Draw(Row& r, const Core::Shown& s) {
            if (!s.any) return;
            if (!r.dressed || r.colors != s.colors) Dress(r, s);
            for (auto& b : s.blocks) {
                auto m = r.at * Mat::At(b);
                switch (b.what) {
                    case Block::Flash: flashInk->Add(m); continue;
                    case Block::BadFlash: badInk->Add(m); continue;
                    case Block::Bomb: bombs.Add(m); continue;
                    case Block::Link: (b.faded ? r.goneLinks : r.links)[b.side].Add(m); spotInk->Add(m); continue;
                    case Block::Arrow: arrowInk->Add(m); break;
                    case Block::Dot: dotInk->Add(m); break;
                }
                (b.faded ? r.gone : r.arrows)[b.side].Add(m);
            }
            static const auto blade = Mat::At(Point{0, 0, Lane::Blade / 2 + 0.05f}, {Lane::BladeThick, Lane::BladeThick, Lane::Blade}), handle = Mat::At(Point{}, {0.05f, 0.05f, 0.2f});
            head.Add(r.at * Mat::At(s.places.head));
            for (int i = 0; i < 2; i++) {
                auto hand = r.at * Mat::At(i ? s.places.right : s.places.left);
                r.blades[i].Add(hand * blade);
                grip.Add(hand * handle);

                auto& t = r.trails[i];
                TrailPoints points;
                Shapes::Trail(s.trail, i, points);
                ArrayW<Vector3> at(t.at.ptr());
                std::memcpy(static_cast<void*>(at.begin()), points.data(), sizeof points);
                t.mesh->SetVertices(at, 0, static_cast<int>(points.size()), Rendering::MeshUpdateFlags(Rendering::MeshUpdateFlags::DontRecalculateBounds.value__ | Rendering::MeshUpdateFlags::DontValidateIndices.value__));
                Draw(t.mesh.ptr(), 0, t.ink.ptr(), r.at);
            }
            if (s.still != r.still) {
                r.still = s.still;
                auto c = r.ink;
                c.a = s.still ? 0.4f : 1;
                r.name->Color(c);
            }
        }

        void Draw(Pile& p) {
            if (p.at.empty()) return;
            if (together) {
                ArrayW<Matrix4x4> to(list.ptr());
                std::memcpy(static_cast<void*>(to.begin()), p.at.data(), p.at.size() * sizeof(Mat));
                Graphics::DrawMeshInstanced(p.mesh.ptr(), p.part, p.ink.ptr(), to, static_cast<int>(p.at.size()), nullptr, Rendering::ShadowCastingMode::Off, false, Layer, nullptr, Rendering::LightProbeUsage::Off, nullptr);
            } else for (auto& m : p.at) Draw(p.mesh.ptr(), p.part, p.ink.ptr(), m);
            p.at.clear();
        }
        static void Draw(Mesh* mesh, int part, Material* ink, const Mat& at) {
            Graphics::DrawMesh(mesh, Theirs(at), ink, Layer, nullptr, part, nullptr, Rendering::ShadowCastingMode::Off, false, nullptr, Rendering::LightProbeUsage::Off, nullptr);
        }
    };

    // the one there is, for its frames
    static std::weak_ptr<Stage> there;

    Stage::Stage() : in(std::make_unique<Inside>()) {}
    Stage::~Stage() = default;

    std::shared_ptr<Stage> Stage::Make(std::function<const std::vector<Core::Shown>*()> frame, std::function<void()> gone) {
        auto s = std::make_shared<Stage>();
        auto& in = *s->in;
        auto o = GameObject::New_ctor("One Fifteen stage");
        in.object = o;
        in.frame = std::move(frame);
        in.gone = std::move(gone);
        // the board goes on without it
        if (!Safely("Making the stage", [&] { in.Shapes(); })) in.plain.clear();
        there = s;
        in.frames = in.isFrames = o->AddComponent<StageFrame*>();
        return s;
    }

    void Stage::End() {
        auto stays = shared_from_this();
        in->frame = nullptr;
        in->gone = nullptr;
        Safely("Taking the stage down", [&] {
            in->Clear();
            in->piles.clear();
            in->inks.clear();
            for (auto& m : in->made) if (m) UnityEngine::Object::Destroy(m.ptr());
            in->made.clear();
        });
        in->plain.clear();
        Safely("Taking the stage away", [&] {
            if (!in->object) return;
            // it goes at the end of this frame: off before that
            in->object->SetActive(false);
            UnityEngine::Object::Destroy(in->object.ptr());
        });
    }

    void Stage::Cast(const Core::WatchNow& now, const Sides& sides) {
        // half a stage is worse than none
        if (!Safely("Who is on the stage", [&] { in->Cast(now, sides); })) in->plain.clear();
    }

    void StageFrame::LateUpdate() {
        auto s = there.lock();
        if (!s || !s->Is(this)) return;
        s->Frame();
    }
    void StageFrame::OnDestroy() {
        auto s = there.lock();
        if (s && s->Is(this)) s->Gone();
    }

    bool Stage::Is(StageFrame* f) const { return in->isFrames == f; }
    void Stage::Frame() {
        const std::vector<Core::Shown>* all = nullptr;
        // (a copy: it may end the stage, and itself with it)
        if (auto f = in->frame) Safely("Watching", [&] { all = f(); });
        // once, not ninety times a second
        if (all && in->frame && !Safely("Drawing the stage", [&] { in->Draw(*all); })) in->plain.clear();
    }
    void Stage::Gone() { if (auto g = std::move(in->gone)) Safely("The stage is gone", g); }
}
