#pragma once
#include <map>
#include <memory>
#include <tuple>

#include "../look/Look.hpp"
#include "StageShapes.hpp"
#include "System/Type.hpp"
#include "UnityEngine/Component.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/HideFlags.hpp"
#include "UnityEngine/Material.hpp"
#include "UnityEngine/Matrix4x4.hpp"
#include "UnityEngine/Mesh.hpp"
#include "UnityEngine/Vector3.hpp"
#include "beatsaber-hook/shared/utils/typedefs.h"

namespace OneFifteen {
    /// All parts of one kind in something of the game's, itself included, switched off or not. Asked for by kind, as the generic
    /// calls need not be in the game's build.
    template <class T> std::vector<T*> PartsIn(UnityEngine::GameObject* o) {
        std::vector<T*> all;
        for (auto x : o->GetComponentsInChildren(static_cast<System::Type*>(csTypeOf(T*)), true)) if (x) all.push_back(reinterpret_cast<T*>(x.unsafePtr()));
        return all;
    }

    /// Our own shapes in plain colours, without an object for each: every frame one list for each shape and colour is filled and drawn in one go. What the
    /// stage and the hall are drawn with.
    class Paint {
    public:
        /// One shape in one colour, as often as it is there in this frame.
        struct Pile {
            SafePtrUnity<UnityEngine::Mesh> mesh;
            int part;
            SafePtrUnity<UnityEngine::Material> ink;
            size_t most;
            std::vector<Shapes::Mat> at;
            /// Whether its material can be drawn many times at once.
            bool many = true;
            void Add(const Shapes::Mat& m) { if (at.size() < most) at.push_back(m); }
        };
        /// A shape whose front has its full colour and whose sides are darker.
        struct Pair {
            Pile *front = nullptr, *sides = nullptr;
            void Add(const Shapes::Mat& m) const { front->Add(m); sides->Add(m); }
        };

        /// `most`: of one shape in one colour, in one frame.
        explicit Paint(int layer, size_t most) : layer(layer), most(most) {}

        SafePtrUnity<UnityEngine::Material> plain;

        /// Finds what to draw with. Without it `plain` stays empty.
        void Plain();
        /// Lets go of everything that was made with it.
        void Clean();
        /// All lists, which are empty after it.
        void Draw() { DrawAgain(); Empty(); }
        /// They stay as they are, for the next frame.
        void DrawAgain() { for (auto& [_, p] : piles) DrawPile(*p); }
        size_t Piles() const { return piles.size(); }
        void Empty() { for (auto& [_, p] : piles) p->at.clear(); }
        void Draw(UnityEngine::Mesh* mesh, int part, UnityEngine::Material* ink, const Shapes::Mat& at) const;

        /// What nobody but us takes away: the game does not know that these are ours.
        template <class T> T* Keep(T* thing) {
            thing->set_hideFlags(UnityEngine::HideFlags::DontSave);
            made.emplace_back(static_cast<UnityEngine::Object*>(thing));
            return thing;
        }
        UnityEngine::Material* Ink(Color c);
        Pile* Of(SafePtrUnity<UnityEngine::Mesh>& mesh, int part, Color c);
        /// With a material of the game's, or one made from it.
        Pile* Of(SafePtrUnity<UnityEngine::Mesh>& mesh, int part, UnityEngine::Material* ink, bool many);
        Pair Both(SafePtrUnity<UnityEngine::Mesh>& mesh, Color c, float dark = 0.6f) { return {Of(mesh, 0, c), Of(mesh, 1, Look::Black.To(c, dark))}; }
        UnityEngine::Mesh* Made(const Shapes::Shape& s);
        static ArrayW<int> Numbers(const std::vector<int>& from);
        static UnityEngine::Matrix4x4 Theirs(const Shapes::Mat& m);
        static Shapes::Mat Ours(const UnityEngine::Matrix4x4& m);

    private:
        static constexpr size_t AtOnce = 256;
        void DrawPile(Pile& p);

        const int layer;
        const size_t most;
        std::vector<SafePtrUnity<UnityEngine::Object>> made;
        std::map<std::tuple<UnityEngine::Mesh*, int, int>, std::unique_ptr<Pile>> piles;
        std::map<int, SafePtrUnity<UnityEngine::Material>> inks;
        /// How the lists get to the game: one for all of them, as it takes them over at once.
        SafePtr<Array<UnityEngine::Matrix4x4>> list;
        bool together = false, glowing = false;
    };
}
