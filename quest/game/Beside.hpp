#pragma once
#include "../core/Beside.hpp"
#include "Hall.hpp"

namespace OneFifteen {
    /// What Core::Beside says, in the map: their lanes next to the player's own, and over each lane how they stand. Nothing here is asked for by the song.
    class Neighbours : Core::IBeside {
    public:
        /// Before the song begins, for it takes a while. Null: nobody to show. Throws when the game has not what it takes.
        static std::unique_ptr<Neighbours> Make(Core::Beside::Shown what, const Core::Run& run, const Core::Match& match, const Text& you, const Text& server, const Text& key,
                                                std::array<UnityEngine::Color, 2> colors, float speed, float distance);

        bool Rehearsing() const { return others->Rehearsing(); }
        void EnoughRehearsed() { others->EnoughRehearsed(); }
        void Began() { others->Began(hz); }
        bool LetGo() const { return others->LetGo(); }
        void Mine(double time, int score, int most, int misses, bool failed) { others->Mine(time, score, most, misses, failed); }
        void Frame(double now, double ms) { others->Frame(now, ms, *this); }

    private:
        void Small(bool on) override { hall->Small(on); }
        void Fresh() override { hall->Fresh(); }
        void Lane(size_t i, const Core::Timeline* line, double t) override { hall->Lane(static_cast<int>(i), line, t); }
        void Drawn() override { hall->Drawn(); }
        void Say(size_t i, int rank, const Core::WatchPlayer& p) override { hall->Say(static_cast<int>(i), rank, p); }
        void Lead(std::optional<int> by) override { hall->Lead(by); }
        void Hide() override { hall->Hide(); }

        std::unique_ptr<Hall> hall;
        /// Goes first.
        std::unique_ptr<Core::Beside> others;
        double hz = 0;
    };
}
