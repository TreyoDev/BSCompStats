#pragma once
#include "Parts.hpp"

namespace OneFifteen {
    // The three screens, the same as pc/Game/Screens.cs. Everything on them is made once; Show then only says what is in it now.
    // The numbers are those of design/NOTES.md. Whatever is made later stands in front.

    class CentreScreen {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        CentreScreen(Group& on, std::function<void()> goIn, std::function<void()> takeOver, std::function<void()> back);
        ~CentreScreen();
        void Show(const View& v, int64_t now);
    };

    /// Who you are, and who is in the match.
    class LeftScreen {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        LeftScreen(Group& on, std::function<void()> unlink);
        ~LeftScreen();
        void Ask(bool on);
        void Show(const View& v);
    };

    /// The maps in the order they are played, with what became of them.
    class RightScreen {
        struct Things;
        std::unique_ptr<Things> it;

    public:
        explicit RightScreen(Group& on);
        ~RightScreen();
        void Show(const View& v);
    };
}
