#include "Beside.hpp"

#include "Game.hpp"
#include "GlobalNamespace/OVRPlugin.hpp"

namespace OneFifteen {
    std::unique_ptr<Neighbours> Neighbours::Make(Core::Beside::Shown what, const Core::Run& run, const Core::Match& match, const Text& you, const Text& server, const Text& key,
                                                 std::array<UnityEngine::Color, 2> colors, float speed, float distance) {
        auto spots = Core::Beside::Spots(run.players, you);
        if (spots.size() < 2) return nullptr;
        if (!(speed >= 2 && speed <= 60)) speed = Core::Lane::Speed;
        if (!(distance >= 2 && distance <= 100)) distance = Core::Lane::Distance;
        auto n = std::make_unique<Neighbours>();
        auto sides = match.teams.size() == 2 ? std::optional(SidesOf(match)) : std::nullopt;
        std::vector<Core::RunPlayer> players;
        Core::Deciding by(match, run.mapId);
        Hall::Around around{{}, 0, what == Core::Beside::Shown::Scores};
        for (auto& s : spots) {
            if (!s.at) around.own = static_cast<int>(players.size());
            players.push_back(s.who);
            around.places.push_back(static_cast<float>(s.at) * Core::Lane::Apart);
        }
        const UnityEngine::Color both[] = {colors[0], colors[1]};
        n->hall = std::make_unique<Hall>(players, sides ? &*sides : nullptr, by, both, speed, distance, &around);
        Safely("How fast this headset draws", [&] { n->hz = GlobalNamespace::OVRPlugin::get_systemDisplayFrequency(); });
        n->others = std::make_unique<Core::Beside>(what, std::move(spots), run.id, sides ? std::pair(match.teams[0].id, match.teams[1].id) : std::pair<Text, Text>(), by, server, key, match.id);
        return n;
    }
}
