#pragma once
#include "Small.hpp"

namespace OneFifteen {
    // What is on the screens besides the player's own match: lists, other sites, the organisers' panel and the board under what is watched, the
    // same as pc/Game/Pages.cs. The parts of this file are made when they are first needed.

    /// All of the centre screen that is neither a match nor the player's own business.
    class Pages {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        Pages(Group& on, IRoom& room);
        ~Pages();
        void Show(const View& v, Scene scene, int64_t now);
    };

    /// What an organiser can do, and who is there. The buttons are those the server names, and nothing is worked out here.
    class Organiser {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        Organiser(Group& on, IRoom& room);
        ~Organiser();
        void On(bool on);
        void Show(const View& v);
    };

    /// The sites this game knows, in place of the left screen.
    class SiteList {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        SiteList(Group& on, IRoom& room);
        ~SiteList();
        void On(bool on);
        void Show(const View& v);
    };
}
