#pragma once
#include <functional>
#include <memory>
#include <optional>

#include "Messages.hpp"
#include "Net.hpp"

namespace OneFifteen::Core {
    /// Our log on its way to the site in use, because the player said so. Once: never tried again by itself.
    class LogPost {
    public:
        /// `ok`: `said` is the code it is called by, else why not, in a sentence.
        struct Answer { bool ok = false; Text said; };
        /// What is sent, made ready with this key taken out. Called on another thread.
        using Body = std::function<Text(const Text& key)>;

        ~LogPost() { Stop(); }
        /// `server` is the address of the WebSocket. The key may be empty: linking may be what goes wrong.
        void Start(const Text& server, const Text& key, const Mod& mod, Body body);
        /// Breaks it off. Nothing is heard of it any more.
        void Stop();
        /// The answer, once. After 20 seconds that is that there was none.
        std::optional<Answer> Tick();

    private:
        struct Going;
        std::shared_ptr<Going> going;
        double until = 0;
    };
}
