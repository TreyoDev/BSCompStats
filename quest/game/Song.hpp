#pragma once
#include <array>
#include <memory>

#include "../core/Frames.hpp"
#include "../core/Play.hpp"
#include "GlobalNamespace/AudioTimeSyncController.hpp"
#include "GlobalNamespace/GameEnergyCounter.hpp"
#include "GlobalNamespace/GoodCutScoringElement.hpp"
#include "GlobalNamespace/IReturnToMenuController.hpp"
#include "GlobalNamespace/IScoreController.hpp"
#include "GlobalNamespace/IVRPlatformHelper.hpp"
#include "GlobalNamespace/LevelCompletionResults.hpp"
#include "GlobalNamespace/NoteController.hpp"
#include "GlobalNamespace/NoteCutInfo.hpp"
#include "GlobalNamespace/ObstacleController.hpp"
#include "GlobalNamespace/PlayerHeightDetector.hpp"
#include "GlobalNamespace/PlayerTransforms.hpp"
#include "HMUI/CurvedTextMeshPro.hpp"
#include "Maps.hpp"
#include "UnityEngine/GameObject.hpp"
#include "Zenject/DiContainer.hpp"

namespace OneFifteen {
    /// None but No Fail, if that. (In one place, as the linker cannot bring two together that ask the game for the same thing in this way.)
    GlobalNamespace::GameplayModifiers* Modifiers(bool noFail);

    class Game;
    class Neighbours;

    /// One song of a match, started the way the solo menu starts one: with the player's own settings, and like any other song for every
    /// other mod. The differences are that its beginning waits and that nobody can pause it (see Hooks.cpp). Once it has begun it is only listened to.
    class Song : public std::enable_shared_from_this<Song> {
    public:
        Song(const Core::Run& run, const LoadedMap& map, Game& game);
        ~Song();
        void Enter();
        void BeginAt(double local) { beginAt = local; }
        /// An organiser stopped the map, or it is still held and there is nothing to wait for.
        void Leave();
        bool Holding() const { return !begun; }
        /// Asked by the game each frame once everything of its own is in place: may the song begin?
        bool MayBegin();
        /// The game, or a mod, ends the song. Not by starting over, and once it has begun not by quitting either.
        bool MayEnd(GlobalNamespace::LevelCompletionResults* r);
        void Tick();
        /// At the end of each frame.
        void Frame();
        /// The headset's own system puts the whole game to sleep, or wakes it. No game can refuse that: it is written down.
        void Sleeps(bool asleep);

    private:
        void Entered(Zenject::DiContainer* c);
        void Listen(Zenject::DiContainer* c);
        void Began();
        void Sign();
        void Finished(GlobalNamespace::LevelCompletionResults* r);
        void Over(GlobalNamespace::LevelCompletionResults* r);
        void Others();
        void Alone();
        Core::Begin Describe();
        bool Failed();
        void Stood(bool still, float t);
        void Count(float t);
        void Missed(GlobalNamespace::NoteController* n);
        void Cut(GlobalNamespace::NoteController* n, const GlobalNamespace::NoteCutInfo& c);
        void Started(GlobalNamespace::ScoringElement* e);
        void SwingOver(GlobalNamespace::ScoringElement* e);
        void Good(GlobalNamespace::GoodCutScoringElement* g, float t);
        Core::Note Of(GlobalNamespace::NoteData* d, Core::Note::End end, float t);
        void Take(Core::Note& n, const GlobalNamespace::NoteCutInfo& c, float before, float after);
        void InWall(GlobalNamespace::ObstacleController* o);

        Core::Run run;
        LoadedMap map;
        Game& game;
        double beginAt = INFINITY, nextLive = 0, askedAt = 0;
        int liveSlot = -1;
        bool ready = false, asked = false, begun = false, over = false, leaving = false, paused = false, recording = false, broken = false, asleep = false;
        int combo = 0, misses = 0, bombs = 0, walls = 0, pauses = 0, multiplier = 1;
        float progress = 0, menuHeld = 0;

        // the song's own container keeps all of its parts: nothing here outlives its scene
        SafePtr<Zenject::DiContainer> parts;
        GlobalNamespace::IScoreController* score = nullptr;
        GlobalNamespace::AudioTimeSyncController* audio = nullptr;
        GlobalNamespace::GameEnergyCounter* energy = nullptr;
        GlobalNamespace::IReturnToMenuController* back = nullptr;
        GlobalNamespace::IVRPlatformHelper* vr = nullptr;
        GlobalNamespace::PlayerTransforms* body = nullptr;
        GlobalNamespace::PlayerHeightDetector* tall = nullptr;
        SafePtrUnity<UnityEngine::GameObject> sign;
        SafePtrUnity<HMUI::CurvedTextMeshPro> words;
        std::string said;
        /// Made while the song is held.
        std::shared_ptr<Core::Frames> frames;
        /// Null: nobody beside this player.
        std::unique_ptr<Neighbours> neighbours;
        /// For the log: whether they were there in this song, and until when.
        std::string with;
        bool letGo = false;

        // good cuts whose swing is not over yet; the score controller holds them as long
        struct Swing { GlobalNamespace::GoodCutScoringElement* cut; float at; };
        std::array<Swing, 64> open{};
        size_t opened = 0;
    };
}
