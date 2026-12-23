#include "Worker.hpp"

#include <chrono>

#include "Log.hpp"

namespace OneFifteen::Core {
    Worker::Worker() : thread([this] {
        std::unique_lock lock(gate);
        while (true) {
            news.wait(lock, [this] { return over || !todo.empty(); });
            if (todo.empty()) return;
            auto work = std::move(todo.front());
            todo.pop_front();
            busy = true;
            lock.unlock();
            try { work(); }
            catch (const std::exception& e) { Log::Warn(std::string("In the background: ") + e.what()); }
            work = nullptr;
            lock.lock();
            busy = false;
            if (todo.empty()) idle.notify_all();
        }
    }) {}

    Worker::~Worker() {
        { std::lock_guard lock(gate); over = true; }
        news.notify_all();
        thread.join();
    }

    void Worker::Do(std::function<void()> work) {
        { std::lock_guard lock(gate); todo.push_back(std::move(work)); }
        news.notify_one();
    }

    void Worker::Finish(int ms) {
        std::unique_lock lock(gate);
        idle.wait_for(lock, std::chrono::milliseconds(ms), [this] { return todo.empty() && !busy; });
    }
}
