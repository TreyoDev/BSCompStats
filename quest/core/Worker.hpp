#pragma once
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <thread>

namespace OneFifteen::Core {
    /// One thread that does what it is given, one after the other: whatever is too slow for the game's own.
    class Worker {
        std::mutex gate;
        std::condition_variable news, idle;
        std::deque<std::function<void()>> todo;
        bool busy = false, over = false;
        std::thread thread;

    public:
        Worker();
        ~Worker();
        void Do(std::function<void()> work);
        /// Until all of it is done, but not for ever.
        void Finish(int ms);
    };
}
