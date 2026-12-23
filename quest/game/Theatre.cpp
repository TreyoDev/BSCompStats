#include "Theatre.hpp"

#include <cmath>

#include "../look/Desk.hpp"
#include "Game.hpp"
#include "GlobalNamespace/AudioTimeSyncController.hpp"
#include "GlobalNamespace/BeatmapBasicData.hpp"
#include "GlobalNamespace/BeatmapCharacteristicSO.hpp"
#include "GlobalNamespace/BeatmapDifficulty.hpp"
#include "GlobalNamespace/BeatmapObjectSpawnController.hpp"
#include "GlobalNamespace/ColorManager.hpp"
#include "GlobalNamespace/ColorScheme.hpp"
#include "GlobalNamespace/EnvironmentsListModel.hpp"
#include "GlobalNamespace/GameScenesManager.hpp"
#include "GlobalNamespace/GameSongController.hpp"
#include "GlobalNamespace/GameplayModifiers.hpp"
#include "GlobalNamespace/IVariableMovementDataProvider.hpp"
#include "GlobalNamespace/MenuTransitionsHelper.hpp"
#include "GlobalNamespace/MissionCompletionResults.hpp"
#include "GlobalNamespace/MissionLevelReturnToMenuController.hpp"
#include "GlobalNamespace/MissionLevelScenesTransitionSetupDataSO.hpp"
#include "GlobalNamespace/MissionObjective.hpp"
#include "GlobalNamespace/NoteCutCoreEffectsSpawner.hpp"
#include "GlobalNamespace/PauseMenuManager.hpp"
#include "GlobalNamespace/PlayerData.hpp"
#include "GlobalNamespace/PlayerDataModel.hpp"
#include "GlobalNamespace/PlayerSpecificSettings.hpp"
#include "GlobalNamespace/PlayerTransforms.hpp"
#include "GlobalNamespace/SaberManager.hpp"
#include "Hall.hpp"
#include "Paint.hpp"
#include "System/Action.hpp"
#include "System/Action_2.hpp"
#include "System/Nullable_1.hpp"
#include "UnityEngine/EventSystems/EventSystem.hpp"
#include "UnityEngine/GameObject.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/RectTransform.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/SceneManagement/Scene.hpp"
#include "UnityEngine/Time.hpp"
#include "UnityEngine/Transform.hpp"
#include "UnityEngine/Vector2.hpp"
#include "UnityEngine/Vector3.hpp"
#include "bsml/shared/BSML/FloatingScreen/FloatingScreen.hpp"
#include "bsml/shared/Helpers/getters.hpp"
#include "custom-types/shared/delegate.hpp"

/// The frames of whoever is in a map, from the way in until the menu is back.
DECLARE_CLASS_CODEGEN(OneFifteen, TheatreFrame, UnityEngine::MonoBehaviour) {
    DECLARE_INSTANCE_METHOD(void, LateUpdate);
};
DEFINE_TYPE(OneFifteen, TheatreFrame);

namespace OneFifteen {
    using namespace GlobalNamespace;
    using Core::Seen, Core::Timeline;
    using Setup = MissionLevelScenesTransitionSetupDataSO;
    using UnityEngine::Resources, UnityEngine::Transform, UnityEngine::GameObject;
    namespace Lane = Core::Lane;

    static std::shared_ptr<Theatre> on;
    bool Theatre::On() { return on != nullptr; }
    Theatre* Theatre::Now() { return on.get(); }

    namespace {
        /// "As it was", for the game's CopyWith.
        struct Same { template <class T> operator System::Nullable_1<T>() const { return System::Nullable_1<T>(false, T{}); } } same;
        System::Nullable_1<bool> Is(bool v) { return System::Nullable_1<bool>(true, v); }

        /// One that is in a scene, and there to be seen or not.
        template <class T> T* Here(bool active = true) {
            for (auto x : Resources::FindObjectsOfTypeAll<T*>())
                if (x && x->get_gameObject()->get_scene().IsValid() && (!active || x->get_gameObject()->get_activeInHierarchy())) return x;
            return nullptr;
        }
        template <class T> T* Must(bool active = true) {
            auto x = Here<T>(active);
            if (!x) throw std::runtime_error(std::string("there is no ") + il2cpp_utils::il2cpp_type_check::il2cpp_no_arg_class<T*>::get()->name);
            return x;
        }
    }

    struct Theatre::Things {
        std::vector<Core::RunPlayer> players;
        std::optional<Sides> sides;
        std::function<Moment()> clock;
        Line line;
        std::function<void(const Theatre*)> gone;
        float speed = 0;

        Core::HallNow now;
        Seen view = Seen::All;
        int who = 0;
        std::unique_ptr<Hall> hall;
        std::unique_ptr<Desk> desk;
        /// The moment that is shown.
        std::optional<double> at;

        SafePtrUnity<GameObject> object, board;
        SafePtrUnity<BeatmapObjectSpawnController> spawner;
        SafePtrUnity<AudioTimeSyncController> audio;
        SafePtrUnity<GameSongController> song;
        SafePtrUnity<MissionLevelReturnToMenuController> back;
        SafePtrUnity<GameScenesManager> scenes;
        SafePtrUnity<Transform> viewer, head;
        bool settled = false, leaving = false, asked = false, left = false;
        double tellAt = 0;

        void Look(Seen view, int who);
        void Settle(Theatre& t);
        void Furnish(Theatre& t);
        void Follow();
        void Place(bool fresh = false);
        void Tell();
        void End();
    };

    Theatre::Theatre() : it(std::make_unique<Things>()) {}
    Theatre::~Theatre() = default;

    // ------------------------------------------------------------ in and out

    std::shared_ptr<Theatre> Theatre::Enter(const LoadedMap& map, std::vector<Core::RunPlayer> players, std::optional<Sides> sides, std::function<Moment()> clock, Line line, std::function<void(const Theatre*)> gone) {
        if (on) throw std::runtime_error("already in a map");
        auto level = map.level.ptr();
        auto key = map.key;
        auto t = std::make_shared<Theatre>();
        auto& in = *t->it;
        in.now.live = static_cast<bool>(clock);
        in.now.song = static_cast<std::string>(level->songName);
        if (players.size() > Core::HallNow::Most) players.resize(Core::HallNow::Most);
        for (auto& p : players) {
            auto& w = in.now.players.emplace_back();
            w.id = p.id; w.name = p.name; w.teamId = p.teamId; w.waiting = true;
        }
        in.players = std::move(players);
        in.sides = std::move(sides);
        in.clock = std::move(clock);
        in.line = std::move(line);
        in.gone = std::move(gone);
        if (auto d = level->GetDifficultyBeatmapData(key.beatmapCharacteristic, key.difficulty)) in.speed = d->noteJumpMovementSpeed;
        if (!(in.speed >= 2 && in.speed <= 60)) in.speed = Lane::Speed;

        auto helpers = Resources::FindObjectsOfTypeAll<MenuTransitionsHelper*>();
        auto scenes = Resources::FindObjectsOfTypeAll<GameScenesManager*>();
        if (helpers.size() == 0 || scenes.size() == 0) throw std::runtime_error("the menu is not there");
        in.scenes = static_cast<GameScenesManager*>(scenes[0]);
        auto c = BSML::Helpers::GetDiContainer();
        // nothing to do with a player's own settings: none of it is played, and none of this is kept
        auto settings = Need<PlayerDataModel*>(c)->get_playerData()->get_playerSpecificSettings()->CopyWith(Is(false), System::Nullable_1<float_t>(true, 1.8f), Is(false), same, same, Is(true), same, same, Is(false),
            same, same, same, same, Is(true), same, same, same, same, same, same);
        auto modifiers = Modifiers(true);
        auto o = GameObject::New_ctor("One Fifteen theatre");
        in.object = o;
        UnityEngine::Object::DontDestroyOnLoad(o);
        o->AddComponent<TheatreFrame*>();
        on = t;
        try {
            static_cast<MenuTransitionsHelper*>(helpers[0])->StartMissionLevel("OneFifteen", ByRef<BeatmapKey>(key), level, nullptr, modifiers, ArrayW<MissionObjective*>(static_cast<il2cpp_array_size_t>(0)), settings,
                Need<EnvironmentsListModel*>(c), nullptr,
                custom_types::MakeDelegate<System::Action_2<UnityW<Setup>, MissionCompletionResults*>*>(std::function<void(UnityW<Setup>, MissionCompletionResults*)>([w = std::weak_ptr(t)](UnityW<Setup>, MissionCompletionResults*) {
                    auto t = w.lock();
                    if (!t || t->it->left) return;
                    t->it->left = true;
                    t->it->End();
                    if (on == t) on = nullptr;
                    Safely("Out of the map", [&] { if (t->it->object) UnityEngine::Object::Destroy(t->it->object.ptr()); });
                    if (auto g = std::move(t->it->gone)) Safely("Out of the map", [&] { g(t.get()); });
                })), nullptr);
        } catch (...) {
            on = nullptr;
            UnityEngine::Object::Destroy(o);
            throw;
        }
        return t;
    }

    void TheatreFrame::LateUpdate() {
        // (a copy: it may be over within this frame)
        if (auto t = on) t->Frame();
    }

    void Theatre::Frame() {
        auto& in = *it;
        if (!in.settled) {
            if (!Safely("Not possible to watch in the map", [&] { in.Settle(*this); })) {
                in.settled = true;
                Leave();
            }
        }
        if (in.left) return;
        if (in.leaving) {
            // the game does not hear of it while it is still going in: asked as soon as it does, so that a run of the player's own never waits for more than that
            Safely("Leaving the map", [&] {
                // (also when something else was not to be found)
                if (!in.back) if (auto b = Here<MissionLevelReturnToMenuController>(false)) in.back = b;
                if (in.asked || !in.back || !in.scenes || in.scenes->get_isInTransition()) return;
                in.asked = true;
                in.back->ReturnToMenu();
            });
            return;
        }
        if (!in.hall) return;
        if (!Safely("In the map", [&] {
            in.Follow();
            // (what is watched may have ended with that)
            if (!in.hall) return;
            if (in.view == Seen::Eyes) in.Place();
            if (auto time = Core::Clock::Local(); time >= in.tellAt) {
                in.tellAt = time + 250;
                in.Tell();
            }
        })) in.view = Seen::All;
        // once, not ninety times a second
        if (in.hall && in.line && !Safely("The players are not shown any more", [&] { in.hall->Draw(in.at, in.line); })) in.line = nullptr;
    }

    void Theatre::Things::Settle(Theatre& t) {
        if (!spawner) {
            // before the song's first moment, so that no block of the map's own is ever made
            auto s = Here<BeatmapObjectSpawnController>();
            if (!s) return;
            spawner = s;
            s->StopSpawning();
            for (auto x : Resources::FindObjectsOfTypeAll<SaberManager*>()) if (x && x->get_gameObject()->get_scene().IsValid()) x->set_disableSabers(true);
            song = Must<GameSongController>();
            back = Must<MissionLevelReturnToMenuController>(false);
        }
        if (leaving) { settled = true; return; }
        if (!spawner->get_isInitialized()) return;
        settled = true;
        Log.info("Inside the map");
        audio = Must<AudioTimeSyncController>();
        Furnish(t);
    }

    void Theatre::Things::Furnish(Theatre& t) {
        auto body = Must<PlayerTransforms>();
        head = body->_headTransform.unsafePtr();
        auto origin = body->_originTransform;
        if (!head || !origin) throw std::runtime_error("the game's room is not as it was");
        // between the game's own room and the viewer in it: moved instead of anything of the game's
        auto v = GameObject::New_ctor("One Fifteen viewer")->get_transform();
        viewer = v.unsafePtr();
        v->SetParent(origin->get_parent(), false);
        origin->SetParent(v, false);

        // the pointers of the pause menu, without the menu
        auto menu = Must<PauseMenuManager>(false)->get_gameObject();
        UnityW<Transform> hands;
        for (auto x : PartsIn<Transform>(menu)) if (x->get_name() == "MenuControllers") { hands = x; break; }
        auto events = PartsIn<UnityEngine::EventSystems::EventSystem>(menu);
        if (!hands || events.empty()) throw std::runtime_error("the game's pointers are not where they were");
        auto pointer = events[0]->get_transform();
        for (auto x : {hands, pointer}) {
            x->SetParent(v, false);
            x->get_gameObject()->SetActive(true);
        }

        auto manager = Must<NoteCutCoreEffectsSpawner>(false)->_colorManager;
        auto scheme = manager ? manager->_colorScheme : nullptr;
        if (!scheme) throw std::runtime_error("the map has no colours");
        auto distance = spawner->_variableMovementDataProvider ? spawner->_variableMovementDataProvider->get_jumpDistance() : Lane::Distance;
        if (!(distance >= 2 && distance <= 100)) distance = Lane::Distance;
        UnityEngine::Color colors[] = {scheme->get_saberAColor(), scheme->get_saberBColor()};
        hall = std::make_unique<Hall>(players, sides ? &*sides : nullptr, colors, spawner->_beatmapData, speed, distance);

        auto screen = BSML::FloatingScreen::CreateFloatingScreen({160, 48}, false, {0, 0, 0}, UnityEngine::Quaternion::get_identity());
        board = screen->get_gameObject();
        auto place = screen->get_transform();
        auto size = place->get_localScale();
        place->set_localScale({size.x * 0.42f, size.y * 0.42f, size.z * 0.42f});
        place->SetParent(v, false);
        place->set_localPosition({0, 0.72f, 1.15f});
        place->set_localRotation(UnityEngine::Quaternion::Euler(48, 0, 0));
        Group g(screen->GetComponent<UnityEngine::RectTransform*>(), 0, 0);
        desk = std::make_unique<Desk>(g, t);
        Look(view, who);
    }

    void Theatre::Leave() {
        if (it->leaving) return;
        it->leaving = true;
        it->End();
    }

    /// Everything of ours, now. What is seen of the map itself goes with its scene.
    void Theatre::Things::End() {
        hall.reset();
        desk.reset();
        clock = nullptr;
        // (with everybody's play, when it was one that is over)
        line = nullptr;
        // its buttons are for this one
        Safely("Taking the desk away", [&] { if (board) board->SetActive(false); });
    }

    void Theatre::Button() {
        // no desk yet, or it could not be made: there always is a way out
        if (!it->desk || !it->board) return Leave();
        it->board->SetActive(!it->board->get_activeSelf());
    }

    // ------------------------------------------------------------ the time

    /// Which moment to show. The song goes with a live picture; a play that is over goes with the song.
    void Theatre::Things::Follow() {
        using State = AudioTimeSyncController_State;
        std::optional<Moment> live;
        // the connection goes on however the song stands
        if (auto c = clock) {
            live = c();
            if (!hall) return;
            now.status = live->status;
        }
        if (!audio || audio->get_state() == State::Stopped) { at.reset(); return; }
        if (!live) { at = audio->get_songTime(); return; }
        at = live->time;
        auto playing = audio->get_state() == State::Playing;
        // where the picture stands still the song does too, and it has not begun before its first moment
        if (!at || live->rate == 0 || *at < 0) {
            if (playing) song->PauseSong();
            return;
        }
        if (*at >= audio->get_songEndTime() - 0.1) return;
        if (!playing) {
            song->ResumeSong();
            song->SeekTo(static_cast<float>(*at));
        } else if (std::abs(audio->get_songTime() - *at) > 0.12) song->SeekTo(static_cast<float>(*at));
    }

    void Theatre::Wind(double by) {
        if (it->now.live || !it->song || !it->audio) return;
        it->song->SeekTo(std::max(0.0f, std::min(it->audio->get_songTime() + static_cast<float>(by), it->audio->get_songEndTime() - 1)));
    }
    void Theatre::Hold() {
        if (it->now.live || !it->song || !it->audio) return;
        if (it->audio->get_state() == AudioTimeSyncController_State::Playing) it->song->PauseSong();
        else it->song->ResumeSong();
        it->Tell();
    }

    // ------------------------------------------------------------ where the viewer is

    // whoever chooses a player wants to see them; from where, stays as it was
    void Theatre::Look(int who) { it->Look(it->view == Seen::All ? Seen::Shoulder : it->view, who); }
    void Theatre::Look(Seen how) { it->Look(how, it->who); }
    void Theatre::Things::Look(Seen how, int one) {
        view = how;
        who = std::clamp(one, 0, std::max(0, static_cast<int>(now.players.size()) - 1));
        if (!hall) return;
        // from the side the next one would stand in the way
        hall->only = view == Seen::Side ? who : -1;
        hall->inside = view == Seen::Place || view == Seen::Eyes ? who : -1;
        Place(true);
        Tell();
    }

    void Theatre::Things::Place(bool fresh) {
        using UnityEngine::Quaternion;
        auto x = Lane::FullX(who, hall->Count());
        UnityEngine::Vector3 to{x, 0, 0};
        auto turn = 0.0f;
        if (view == Seen::All) to = {0, 0.9f, -4.6f};
        else if (view == Seen::Behind) to = {x, 0.5f, -2.7f};
        // near enough to be with them, as in the game's own multiplayer, and turned a little to what they hit
        else if (view == Seen::Shoulder) { to = {x + 0.75f, 0.15f, -1.35f}; turn = -8; }
        else if (view == Seen::Side) { to = {x + 3.2f, 0, 1.2f}; turn = -90; }
        auto way = Quaternion::Euler(0, turn, 0);
        if (view == Seen::Eyes && at && line && who < static_cast<int>(players.size())) {
            Core::Places p;
            auto there = false;
            line(players[who].id, [&](const Timeline& l) { there = l.PoseAt(std::min(*at, l.To()), p); });
            if (there) {
                // their head, its trembling taken out; the viewer can still look around in it
                auto& h = p.head;
                way = Quaternion::Slerp(viewer->get_rotation(), {h.qx, h.qy, h.qz, h.qw}, fresh ? 1 : 1 - std::exp(-UnityEngine::Time::get_unscaledDeltaTime() * 10));
                auto own = viewer->InverseTransformPoint(head->get_position());
                auto off = Shapes::Mat::At(Core::Place{0, 0, 0, way.x, way.y, way.z, way.w}) * Shapes::Point{own.x, own.y, own.z};
                to = {x + h.x - off.x, h.y - off.y, h.z - off.z};
            }
        }
        viewer->SetPositionAndRotation(to, way);
        hall->Face(turn);
    }

    void Theatre::Things::Tell() {
        if (!desk || !hall || !audio) return;
        now.seen = view;
        now.who = who;
        now.time = std::max(0.0f, audio->get_songTime());
        now.length = audio->get_songLength();
        now.still = audio->get_state() != AudioTimeSyncController_State::Playing;
        for (size_t i = 0; i < now.players.size(); i++) {
            auto& w = now.players[i];
            w.waiting = true;
            if (line) line(w.id, [&](const Timeline& l) {
                w.waiting = !l.Any();
                if (l.Any()) Core::Watch::Say(w, l, std::min(at.value_or(l.From()), l.To()));
            });
            hall->Say(static_cast<int>(i), Desk::Numbers(w));
        }
        desk->Show(now, sides ? &*sides : nullptr);
    }
}
