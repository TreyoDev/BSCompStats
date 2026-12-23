#include "Song.hpp"

#include <sys/system_properties.h>

#include <cmath>
#include <cstdio>
#include <thread>
#include <type_traits>

#include "../core/Log.hpp"
#include "../look/Look.hpp"
#include "Beside.hpp"
#include "Game.hpp"
#include "GlobalNamespace/BeatmapBasicData.hpp"
#include "GlobalNamespace/BeatmapCharacteristicSO.hpp"
#include "GlobalNamespace/BeatmapObjectManager.hpp"
#include "GlobalNamespace/ColorScheme.hpp"
#include "GlobalNamespace/ColorSchemesSettings.hpp"
#include "GlobalNamespace/EnvironmentInfoSO.hpp"
#include "GlobalNamespace/EnvironmentsListModel.hpp"
#include "GlobalNamespace/GameplayCoreSceneSetupData.hpp"
#include "GlobalNamespace/GameplayModifiers.hpp"
#include "GlobalNamespace/IComboController.hpp"
#include "GlobalNamespace/ILevelStartController.hpp"
#include "GlobalNamespace/IReadonlyCutScoreBuffer.hpp"
#include "GlobalNamespace/IVariableMovementDataProvider.hpp"
#include "GlobalNamespace/MenuTransitionsHelper.hpp"
#include "GlobalNamespace/NoteData.hpp"
#include "GlobalNamespace/ObstacleData.hpp"
#include "GlobalNamespace/OverrideEnvironmentSettings.hpp"
#include "GlobalNamespace/PlayerData.hpp"
#include "GlobalNamespace/PlayerDataModel.hpp"
#include "GlobalNamespace/PlayerHeadAndObstacleInteraction.hpp"
#include "GlobalNamespace/PlayerSpecificSettings.hpp"
#include "GlobalNamespace/StandardLevelScenesTransitionSetupDataSO.hpp"
#include "Room.hpp"
#include "System/Action.hpp"
#include "System/Action_1.hpp"
#include "System/Action_2.hpp"
#include "System/Nullable_1.hpp"
#include "TMPro/TextAlignmentOptions.hpp"
#include "UnityEngine/Color.hpp"
#include "UnityEngine/Object.hpp"
#include "UnityEngine/Quaternion.hpp"
#include "UnityEngine/Resources.hpp"
#include "UnityEngine/Time.hpp"
#include "UnityEngine/Transform.hpp"
#include "UnityEngine/Vector3.hpp"
#include "UnityEngine/XR/XRSettings.hpp"
#include "custom-types/shared/delegate.hpp"
#include "bsml/shared/BSML-Lite/Creation/Text.hpp"
#include "bsml/shared/BSML/FloatingScreen/FloatingScreen.hpp"
#include "bsml/shared/Helpers/getters.hpp"

namespace OneFifteen {
    using namespace GlobalNamespace;
    using custom_types::MakeDelegate;

    namespace {
        /// "As it was", for the game's CopyWith.
        struct Same { template <class T> operator System::Nullable_1<T>() const { return System::Nullable_1<T>(false, T{}); } } same;
        System::Nullable_1<bool> Is(bool v) { return System::Nullable_1<bool>(true, v); }

        std::string Hex(const UnityEngine::Color& c) {
            auto part = [](float v) { return static_cast<int>(std::lround(std::clamp(v, 0.f, 1.f) * 255)); };
            char s[8];
            std::snprintf(s, sizeof s, "#%02x%02x%02x", part(c.r), part(c.g), part(c.b));
            return s;
        }
        Core::Place At(const UnityEngine::Vector3& p, const UnityEngine::Quaternion& q) { return {p.x, p.y, p.z, q.x, q.y, q.z, q.w}; }

        /// A listener for one of the game's events. What it calls may be gone when the event comes, and may not fail into the game.
        template <class... A> std::function<void(A...)> On(const std::shared_ptr<Song>& song, std::type_identity_t<std::function<void(Song&, A...)>> f) {
            return [w = std::weak_ptr(song), f = std::move(f)](A... a) { if (auto s = w.lock()) Safely("In a song", [&] { f(*s, a...); }); };
        }
    }

    GameplayModifiers* Modifiers(bool noFail) {
        return GameplayModifiers::getStaticF_noModifiers()->CopyWith(same, Is(noFail), same, same, same, same, same, same, same, same, same, same, same, same, same);
    }

    Song::Song(const Core::Run& run, const LoadedMap& map, Game& game) : run(run), map(map), game(game) {}
    Song::~Song() = default;

    void Song::Enter() {
        auto c = BSML::Helpers::GetDiContainer();
        auto player = Need<PlayerDataModel*>(c)->get_playerData();
        auto own = player->get_playerSpecificSettings();
        // a match map never starts over by itself
        if (own->get_autoRestart()) own = own->CopyWith(same, same, same, same, same, same, same, same, Is(false), same, same, same, same, same, same, same, same, same, same, same);
        auto modifiers = Modifiers(run.noFail);
        auto colors = player->get_colorSchemesSettings();
        auto helpers = UnityEngine::Resources::FindObjectsOfTypeAll<MenuTransitionsHelper*>();
        if (helpers.size() == 0) throw std::runtime_error("the menu is not there");
        auto level = map.level.ptr();
        auto me = shared_from_this();
        static_cast<MenuTransitionsHelper*>(helpers[0])->StartStandardLevel(
            "Solo", ByRef<BeatmapKey>(map.key), level, player->get_overrideEnvironmentSettings(), colors->GetOverrideColorScheme(), colors->ShouldOverrideLightshowColors(),
            level->GetColorScheme(map.key.beatmapCharacteristic, map.key.difficulty), modifiers, own, nullptr, Need<EnvironmentsListModel*>(c), "Leave", false, false, nullptr,
            MakeDelegate<System::Action_1<Zenject::DiContainer*>*>(On<Zenject::DiContainer*>(me, [](Song& s, Zenject::DiContainer* c) { s.broken = !Safely("Going in", [&] { s.Entered(c); }); })),
            // this one has to arrive even when all else failed: the session waits for it
            MakeDelegate<System::Action_2<UnityW<StandardLevelScenesTransitionSetupDataSO>, LevelCompletionResults*>*>(
                std::function<void(UnityW<StandardLevelScenesTransitionSetupDataSO>, LevelCompletionResults*)>(
                    [w = weak_from_this()](UnityW<StandardLevelScenesTransitionSetupDataSO>, LevelCompletionResults* r) { if (auto s = w.lock()) s->Finished(r); })),
            nullptr, same);
        Log.info("The game was asked for the song");
    }

    void Song::Entered(Zenject::DiContainer* c) {
        parts = c;
        Log.info("In the song's scene");
        frames = std::make_shared<Core::Frames>();
        back = Need<IReturnToMenuController*>(c);
        score = Need<IScoreController*>(c);
        audio = Need<AudioTimeSyncController*>(c);
        energy = Need<GameEnergyCounter*>(c);
        vr = Part<IVRPlatformHelper*>(c);
        auto me = shared_from_this();
        Need<ILevelStartController*>(c)->add_levelDidStartEvent(MakeDelegate<System::Action*>(On<>(me, [](Song& s) { s.Began(); })));
        Need<IComboController*>(c)->add_comboDidChangeEvent(MakeDelegate<System::Action_1<int32_t>*>(On<int32_t>(me, [](Song& s, int32_t n) { s.combo = n; })));
        auto notes = Need<BeatmapObjectManager*>(c);
        notes->add_noteWasMissedEvent(MakeDelegate<System::Action_1<UnityW<NoteController>>*>(On<UnityW<NoteController>>(me, [](Song& s, UnityW<NoteController> n) { s.Missed(n); })));
        notes->add_noteWasCutEvent(MakeDelegate<BeatmapObjectManager_NoteWasCutDelegate*>(
            On<NoteController*, ByRef<NoteCutInfo>>(me, [](Song& s, NoteController* n, ByRef<NoteCutInfo> i) { s.Cut(n, i.heldRef); })));
        recording = Safely("This song will not be recorded", [&] { Listen(c); });
        Safely("No sign for this song", [&] {
            auto screen = BSML::FloatingScreen::CreateFloatingScreen({320, 60}, false, {0, 2.4f, 7}, UnityEngine::Quaternion::get_identity());
            sign = screen->get_gameObject().unsafePtr();
            auto text = BSML::Lite::CreateText(screen->get_transform(), "", TMPro::FontStyles::Normal, 22, {0, 0}, {320, 60});
            // names are in it: none of them may be read as markup
            text->set_parseCtrlCharacters(false);
            text->set_alignment(TMPro::TextAlignmentOptions::Center);
            words = text;
        });
    }

    void Song::Listen(Zenject::DiContainer* c) {
        auto me = shared_from_this();
        body = Need<PlayerTransforms*>(c);
        score->add_scoringForNoteStartedEvent(MakeDelegate<System::Action_1<ScoringElement*>*>(On<ScoringElement*>(me, [](Song& s, ScoringElement* e) { s.Started(e); })));
        score->add_scoringForNoteFinishedEvent(MakeDelegate<System::Action_1<ScoringElement*>*>(On<ScoringElement*>(me, [](Song& s, ScoringElement* e) { s.SwingOver(e); })));
        score->add_multiplierDidChangeEvent(MakeDelegate<System::Action_2<int32_t, float_t>*>(On<int32_t, float_t>(me, [](Song& s, int32_t m, float_t p) { s.multiplier = m; s.progress = p; })));
        Need<PlayerHeadAndObstacleInteraction*>(c)->add_headDidEnterObstacleEvent(
            MakeDelegate<System::Action_1<UnityW<ObstacleController>>*>(On<UnityW<ObstacleController>>(me, [](Song& s, UnityW<ObstacleController> o) { s.InWall(o); })));
        tall = Part<PlayerHeightDetector*>(c);
        if (tall) tall->add_playerHeightDidChangeEvent(MakeDelegate<System::Action_1<float_t>*>(On<float_t>(me, [](Song& s, float_t h) {
            if (s.begun && s.recording) s.game.Session().Record().Add(Core::Height{s.audio->get_songTime(), h});
        })));
    }

    /// What the player reads while held. Gone before the song begins, so it costs the song nothing.
    void Song::Sign() {
        if (!sign) return;
        if (begun || Core::Clock::Local() > beginAt - 600) {
            UnityEngine::Object::Destroy(sign.ptr());
            sign.clear();
            words.clear();
            return;
        }
        if (!words) return;
        auto& state = game.Session().State();
        auto say = !std::isinf(beginAt) ? std::string("Get ready")
            : Unmarked(!game.Session().Connected() ? "Reconnecting" : !state || !state->run ? "Waiting" : Words::Waiting(*state->run, state->you.id)) + "\n<size=50%><color=#aaaaaa>Hold menu to leave</color></size>";
        if (said == say) return;
        said = say;
        words->set_text(say);
    }

    bool Song::MayBegin() {
        if (broken) {
            if (!leaving) Leave();
            return false;
        }
        if (!ready) {
            // the game looks at this only once we let it go on, and then goes back to the menu by itself
            if (audio->get_songFailedToLoad()) {
                game.Session().NoSound();
                return false;
            }
            // all of it before the player is ready, so before anybody's song begins
            if (!asked) {
                asked = true;
                Others();
                askedAt = Core::Clock::Local();
            }
            if (neighbours && neighbours->Rehearsing()) {
                if (Core::Clock::Local() - askedAt < 5000) return false;
                neighbours->EnoughRehearsed();
            }
            ready = true;
            game.Session().Ready();
        }
        return Core::Clock::Local() >= beginAt;
    }

    /// The others beside them, when they have asked for that. Whatever is wrong with it, the song is as without.
    void Song::Others() {
        auto& s = game.Session();
        auto what = Core::Beside::Of(game.beside.Word());
        if (what == Core::Beside::Shown::Off || !s.Can("beside")) return;
        if (!Safely("The others are not shown", [&] {
            auto& state = s.State();
            if (!state || !state->match) return;
            auto colors = Need<GameplayCoreSceneSetupData*>(parts.ptr())->colorScheme;
            if (!colors) throw std::runtime_error("the map has no colours");
            auto level = map.level->GetDifficultyBeatmapData(map.key.beatmapCharacteristic, map.key.difficulty);
            // (who plays may have changed since the map was loaded)
            neighbours = Neighbours::Make(what, state->run && state->run->id == run.id ? *state->run : run, *state->match, state->you.id, s.Server(), s.KeyFor(s.Server()),
                                          {colors->get_saberAColor(), colors->get_saberBColor()}, level ? level->noteJumpMovementSpeed : 0, Need<IVariableMovementDataProvider*>(parts.ptr())->get_jumpDistance());
            if (neighbours) with = what == Core::Beside::Shown::Scores ? " with the others' scores" : " with the others beside";
            Log.info("{}", neighbours ? "The others are shown to this player: " + Core::Beside::Word(what) : "Nobody else to show beside this player");
        })) Alone();
    }
    void Song::Alone() { Safely("Taking the others away", [&] { neighbours.reset(); }); }

    void Song::Began() {
        begun = true;
        Core::Begin b;
        Safely("Describing the song", [&] { b = Describe(); });
        game.Session().Began(std::move(b));
        if (neighbours) neighbours->Began();
    }

    Core::Begin Song::Describe() {
        auto setup = Need<GameplayCoreSceneSetupData*>(parts.ptr());
        auto own = Need<PlayerDataModel*>(BSML::Helpers::GetDiContainer())->get_playerData()->get_colorSchemesSettings()->GetOverrideColorScheme();
        auto level = map.level.ptr();
        auto settings = setup->playerSpecificSettings;
        Core::Begin b;
        if (run.noFail) b.modifiers = {"NF"};
        b.leftHanded = settings->get_leftHanded();
        b.height = tall ? tall->get_playerHeight() : settings->get_playerHeight();
        b.jumpDistance = Need<IVariableMovementDataProvider*>(parts.ptr())->get_jumpDistance();
        b.environment = static_cast<std::string>(setup->targetEnvironmentInfo->get_serializedName());
        if (own) b.colors = {Hex(own->get_saberAColor()), Hex(own->get_saberBColor())};
        if (auto who = game.Session().GameAccount()) { b.playerId = who->id; b.playerName = who->name; }
        b.platform = "oculus";
        b.songName = static_cast<std::string>(level->songName);
        for (auto name : level->allMappers) b.mapper += (b.mapper.empty() ? "" : ", ") + static_cast<std::string>(name);
        // only words for the replay file
        Safely("Which headset", [&] {
            b.tracking = static_cast<std::string>(UnityEngine::XR::XRSettings::get_loadedDeviceName());
            // the game has no name for the headset, Android has
            char model[PROP_VALUE_MAX] = "";
            __system_property_get("ro.product.model", model);
            b.headset = model;
        });
        return b;
    }

    /// No Fail was needed. The game leaves the energy at 0 from then on; its own `noFail` is always false.
    bool Song::Failed() { return run.noFail && energy->get_energy() <= 0; }

    void Song::Tick() {
        Sign();
        if (!begun && ready && vr) {
            menuHeld = vr->GetMenuButton() ? menuHeld + UnityEngine::Time::get_unscaledDeltaTime() : 0;
            if (menuHeld > 2) {
                menuHeld = 0;
                game.Session().StepOut();
                return;
            }
        }
        auto now = Core::Clock::Local();
        if (!begun || over) return;
        // at the same moments of the song in every game, so that nobody's score is set against another moment of somebody else's
        auto slot = Core::Together::Slot(audio->get_songTime());
        if (slot == liveSlot && now < nextLive) return;
        liveSlot = slot;
        nextLive = now + 250;
        if (neighbours) neighbours->Mine(audio->get_songTime(), score->get_multipliedScore(), score->get_immediateMaxPossibleMultipliedScore(), misses, Failed());
        game.Session().Say({.songTime = std::round(audio->get_songTime() * 1000.0) / 1000, .score = score->get_multipliedScore(), .maxSoFar = score->get_immediateMaxPossibleMultipliedScore(),
                          .combo = combo, .misses = misses, .health = energy->get_energy(), .failed = Failed(), .paused = paused});
    }

    void Song::Stood(bool still, float t) {
        if (still == paused) return;
        paused = still;
        if (still) pauses++;
        if (recording) game.Session().Record().Add(Core::Pause{static_cast<double>(game.Session().clock.Server()), t, still});
    }

    void Song::Sleeps(bool asleep) {
        if (!begun || over) return;
        Log.warn("The system {} the game during a match song", asleep ? "stopped" : "went on with");
        this->asleep = asleep;
        Stood(asleep, audio->get_songTime());
    }

    void Song::Frame() {
        if (neighbours && !over && !Safely("The others are not shown any more", [&] { neighbours->Frame(Core::Clock::Local(), UnityEngine::Time::get_unscaledDeltaTime() * 1000); })) Alone();
        if (!begun || over) return;
        auto t = audio->get_songTime();
        // nothing in the game should be able to do this; if something does it is written down
        if (frames) frames->Add(UnityEngine::Time::get_unscaledDeltaTime() * 1000, t);
        if (neighbours && !letGo && neighbours->LetGo()) {
            letGo = true;
            with += " until " + std::to_string(static_cast<int>(t)) + " s";
        }
        auto still = asleep || audio->get_state() == AudioTimeSyncController_State::Paused;
        Stood(still, t);
        if (!recording) return;
        auto fps = 1 / std::max(0.001f, UnityEngine::Time::get_unscaledDeltaTime());
        if (still) game.Session().Record().Drawn(t, fps, nullptr);
        else {
            Core::Places p{At(body->get_headPseudoLocalPos(), body->get_headPseudoLocalRot()), At(body->get_leftHandPseudoLocalPos(), body->get_leftHandPseudoLocalRot()),
                           At(body->get_rightHandPseudoLocalPos(), body->get_rightHandPseudoLocalRot())};
            game.Session().Record().Drawn(t, fps, &p);
        }
        Count(t);
    }

    void Song::Count(float t) {
        Core::Numbers n;
        n.time = t;
        n.score = static_cast<uint32_t>(score->get_multipliedScore());
        n.maxSoFar = static_cast<uint32_t>(score->get_immediateMaxPossibleMultipliedScore());
        n.combo = static_cast<uint16_t>(combo);
        n.misses = static_cast<uint16_t>(misses);
        n.energy = energy->get_energy();
        n.progress = progress;
        n.multiplier = static_cast<uint8_t>(multiplier);
        n.failed = Failed();
        game.Session().Record().Add(n);
    }

    // ------------------------------------------------------------ the end

    void Song::Leave() {
        if (over) return;
        leaving = true;
        if (back) back->ReturnToMenu();
    }

    /// When it is really over the result is taken now: the way back to the menu takes seconds, and a crash there would lose it.
    bool Song::MayEnd(LevelCompletionResults* r) {
        if (over) return true;
        if (r->levelEndAction == LevelCompletionResults_LevelEndAction::Restart) return false;
        if (begun && !leaving && r->levelEndStateType == LevelCompletionResults_LevelEndStateType::Incomplete) return false;
        Over(r);
        return true;
    }

    void Song::Finished(LevelCompletionResults* r) {
        if (!over) Safely("Taking the result", [&] { Over(r); });
        Safely("Back in the menu", [&] { game.Gone(); });
    }

    void Song::Over(LevelCompletionResults* r) {
        over = true;
        // the connection goes first: the result comes now
        Alone();
        if (!begun) return;
        if (recording) Safely("The last of the recording", [&] {
            for (size_t i = 0; i < opened; i++) Good(open[i].cut, open[i].at);
            opened = 0;
            Count(audio->get_songTime());
        });
        // worked out beside the game
        if (frames) Safely("How even it was", [&] { std::thread([f = std::move(frames), with = with] { Core::Log::Info("The song's frames" + with + ": " + f->Tell()); }).detach(); });
        auto how = r->levelEndStateType;
        Core::Result x;
        x.hash = map.hash;
        x.end = how == LevelCompletionResults_LevelEndStateType::Cleared ? "clear" : how == LevelCompletionResults_LevelEndStateType::Failed ? "fail" : "quit";
        x.score = r->multipliedScore;
        x.maxScore = map.maxScore;
        x.shownScore = r->modifiedScore;
        // No Fail halves the score from the moment it was needed, and only then
        x.failed = x.shownScore < x.score;
        if (run.noFail) x.modifiers = {"NF"};
        x.goodCuts = r->goodCutsCount;
        x.badCuts = r->badCutsCount;
        x.misses = r->missedCount;
        x.bombs = bombs;
        x.walls = walls;
        x.maxCombo = r->maxCombo;
        x.pauses = pauses;
        x.songTime = std::max(0.f, r->endSongTime);
        game.Session().Finished(x);
    }

    // ------------------------------------------------------------ taking it down: only numbers copied into room made beforehand

    void Song::Missed(NoteController* n) {
        auto d = n->get_noteData();
        if (d->get_colorType() == ColorType::None) return;
        misses++;
        if (recording) game.Session().Record().Add(Of(d, Core::Note::Miss, audio->get_songTime()));
    }

    void Song::Cut(NoteController* n, const NoteCutInfo& c) {
        auto d = n->get_noteData();
        auto t = audio->get_songTime();
        auto bomb = d->get_colorType() == ColorType::None;
        auto ok = c.speedOK && c.directionOK && c.saberTypeOK && !c.wasCutTooSoon;
        if (bomb) bombs++;
        else if (!ok) misses++;
        if (!recording) return;
        // one the game gives no points for never gets to SwingOver; every other good one does
        if (!bomb && ok && d->get_scoringType() != NoteData_ScoringType::Ignore) return;
        auto x = Of(d, bomb ? Core::Note::Bomb : ok ? Core::Note::Good : Core::Note::Bad, t);
        if (!bomb) Take(x, c, 0, 0);
        game.Session().Record().Add(x);
    }

    void Song::Started(ScoringElement* e) {
        if (!recording) return;
        auto g = il2cpp_utils::try_cast<GoodCutScoringElement>(e).value_or(nullptr);
        if (!g) return;
        auto t = audio->get_songTime();
        if (opened == open.size()) return Good(g, t);
        open[opened++] = {g, t};
    }

    void Song::SwingOver(ScoringElement* e) {
        for (size_t i = 0; i < opened; i++) {
            if (static_cast<ScoringElement*>(open[i].cut) != e) continue;
            auto done = open[i];
            open[i] = open[--opened];
            return Good(done.cut, done.at);
        }
    }

    void Song::Good(GoodCutScoringElement* g, float t) {
        auto b = g->get_cutScoreBuffer();
        auto x = Of(g->get_noteData(), Core::Note::Good, t);
        Take(x, b->get_noteCutInfo(), b->get_beforeCutSwingRating(), b->get_afterCutSwingRating());
        game.Session().Record().Add(x);
    }

    Core::Note Song::Of(NoteData* d, Core::Note::End end, float t) {
        Core::Note n;
        n.time = t;
        n.noteTime = d->get_time();
        n.end = end;
        n.color = static_cast<int8_t>(d->get_colorType().value__);
        n.lane = static_cast<int16_t>(d->get_lineIndex());
        n.layer = static_cast<int16_t>(d->get_noteLineLayer().value__);
        n.direction = static_cast<int16_t>(d->get_cutDirection().value__);
        n.scoring = static_cast<int8_t>(d->get_scoringType().value__);
        n.gameplay = static_cast<uint8_t>(d->get_gameplayType().value__);
        return n;
    }

    void Song::Take(Core::Note& n, const NoteCutInfo& c, float before, float after) {
        auto dir = c.saberDir, point = c.cutPoint, normal = c.cutNormal;
        if (auto origin = body->_originParentTransform) {
            dir = origin->InverseTransformDirection(dir);
            point = origin->InverseTransformPoint(point);
            normal = origin->InverseTransformDirection(normal);
        }
        n.saber = static_cast<uint8_t>(c.saberType.value__);
        n.speedOk = c.speedOK;
        n.directionOk = c.directionOK;
        n.saberOk = c.saberTypeOK;
        n.tooSoon = c.wasCutTooSoon;
        const float all[16] = {c.saberSpeed, dir.x, dir.y, dir.z, c.timeDeviation, c.cutDirDeviation, point.x, point.y, point.z, normal.x, normal.y, normal.z,
                               c.cutDistanceToCenter, c.cutAngle, before, after};
        std::copy(std::begin(all), std::end(all), n.cut);
    }

    void Song::InWall(ObstacleController* o) {
        walls++;
        if (!recording) return;
        auto d = o->get_obstacleData();
        game.Session().Record().Add(Core::Wall{audio->get_songTime(), d->get_time(), d->get_duration(), static_cast<int16_t>(d->get_lineIndex()), static_cast<int16_t>(d->get_lineLayer().value__),
                                             static_cast<int16_t>(d->get_width()), static_cast<int16_t>(d->get_height()), energy->get_energy()});
    }
}
