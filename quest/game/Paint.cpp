#include "Paint.hpp"

#include <cstring>

#include "Game.hpp"
#include "UnityEngine/Color.hpp"
#include "UnityEngine/Graphics.hpp"
#include "UnityEngine/LightProbeProxyVolume.hpp"
#include "UnityEngine/MaterialPropertyBlock.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Rendering/LightProbeUsage.hpp"
#include "UnityEngine/Rendering/ShadowCastingMode.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/Shader.hpp"
#include "UnityEngine/SystemInfo.hpp"
#include "UnityEngine/Transform.hpp"
#include "bsml/shared/Helpers/getters.hpp"

namespace OneFifteen {
    using namespace UnityEngine;
    using Shapes::Mat, Shapes::Point, Shapes::Shape;
    static_assert(sizeof(Mat) == sizeof(Matrix4x4) && sizeof(Point) == sizeof(Vector3));

    Matrix4x4 Paint::Theirs(const Mat& m) { Matrix4x4 o; std::memcpy(static_cast<void*>(&o), &m, sizeof o); return o; }
    Mat Paint::Ours(const Matrix4x4& m) { Mat o; std::memcpy(static_cast<void*>(&o), &m, sizeof o); return o; }

    /// A plain colour, drawn right for both eyes at once. "Custom/Glowing" is what the menu's pointer is drawn with, so it is there whenever a menu
    /// is, and Quest's build of 1.40.8 has it for both eyes and for many at once (looked up in sharedassets_assets_all, as are the others).
    /// The others are for another version of the game.
    void Paint::Plain() {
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
                return Log.info("What is watched is drawn with {}{}", name, together ? "" : ", one by one");
            }
        plain = BSML::Helpers::GetUINoGlowMat();
        if (!plain) Log.error("What is watched cannot be drawn: none of the game's shaders for it is there");
        else Log.warn("What is watched is drawn with the shader for screens, which does not know near from far: none of its own is there");
    }

    void Paint::Clean() {
        piles.clear();
        inks.clear();
        for (auto& m : made) if (m) UnityEngine::Object::Destroy(m.ptr());
        made.clear();
        list.clear();
        plain.clear();
    }

    Material* Paint::Ink(Color c) {
        auto part = [](float v) { return static_cast<int>(std::lround(std::clamp(v, 0.f, 1.f) * 255)); };
        auto& m = inks[part(c.r) << 16 | part(c.g) << 8 | part(c.b)];
        if (!m) {
            m = Keep(Material::New_ctor(plain.ptr()));
            // no alpha: that is what the game makes a glow of. (The menu's fog goes by it too: at 4 m that is 7% at most)
            m->set_color({c.r, c.g, c.b, glowing ? 0.0f : 1.0f});
        }
        return m.ptr();
    }

    Paint::Pile* Paint::Of(SafePtrUnity<Mesh>& mesh, int part, Color c) { return Of(mesh, part, Ink(c), true); }
    Paint::Pile* Paint::Of(SafePtrUnity<Mesh>& mesh, int part, Material* k, bool many) {
        auto& p = piles[{mesh.ptr(), part, k->GetInstanceID()}];
        if (!p) {
            p = std::make_unique<Pile>(Pile{mesh, part, k, most, {}, many});
            p->at.reserve(std::min(most, AtOnce));
        }
        return p.get();
    }

    ArrayW<int> Paint::Numbers(const std::vector<int>& from) {
        ArrayW<int> a(static_cast<il2cpp_array_size_t>(from.size()));
        std::copy(from.begin(), from.end(), a.begin());
        return a;
    }
    Mesh* Paint::Made(const Shape& s) {
        ArrayW<Vector3> at(static_cast<il2cpp_array_size_t>(s.at.size()));
        std::memcpy(static_cast<void*>(at.begin()), s.at.data(), s.at.size() * sizeof(Point));
        auto m = Keep(Mesh::New_ctor());
        m->set_name("One Fifteen");
        m->set_vertices(at);
        m->set_subMeshCount(s.sides.empty() ? 1 : 2);
        m->SetTriangles(Numbers(s.front), 0);
        if (!s.sides.empty()) m->SetTriangles(Numbers(s.sides), 1);
        m->RecalculateBounds();
        m->UploadMeshData(true);
        return m;
    }

    void Paint::DrawPile(Pile& p) {
        if (together && p.many) {
            if (!list && !p.at.empty()) list = Array<Matrix4x4>::NewLength(AtOnce);
            for (size_t i = 0; i < p.at.size(); i += AtOnce) {
                auto n = std::min(AtOnce, p.at.size() - i);
                ArrayW<Matrix4x4> to(list.ptr());
                std::memcpy(static_cast<void*>(to.begin()), p.at.data() + i, n * sizeof(Mat));
                Graphics::DrawMeshInstanced(p.mesh.ptr(), p.part, p.ink.ptr(), to, static_cast<int>(n), nullptr, Rendering::ShadowCastingMode::Off, false, layer, nullptr, Rendering::LightProbeUsage::Off, nullptr);
            }
        } else for (auto& m : p.at) Draw(p.mesh.ptr(), p.part, p.ink.ptr(), m);
    }
    void Paint::Draw(Mesh* mesh, int part, Material* ink, const Mat& at) const {
        Graphics::DrawMesh(mesh, Theirs(at), ink, layer, nullptr, part, nullptr, Rendering::ShadowCastingMode::Off, false, nullptr, Rendering::LightProbeUsage::Off, nullptr);
    }
}
