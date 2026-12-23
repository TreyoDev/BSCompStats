#pragma once
#include "Parts.hpp"

namespace OneFifteen {
    // The three screens, the same as pc/Game/Screens.cs. Everything on them is made once; Show then only says what is in it now.
    // The numbers are those of design/NOTES.md. Whatever is made later stands in front.

    class CentreScreen {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        CentreScreen(Group& on, IRoom& room);
        ~CentreScreen();
        void Show(const View& v, int64_t now);
    };

    /// Who you are, which site this is, and who is in the match.
    class LeftScreen {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        LeftScreen(Group& on, IRoom& room);
        ~LeftScreen();
        void Ask(bool on);
        void Show(const View& v);
    };

    /// The maps in the order they are played, with what became of them. For an organiser, what they can do instead.
    class RightScreen {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        RightScreen(Group& on, IRoom& room);
        ~RightScreen();
        void Show(const View& v);
    };
}
