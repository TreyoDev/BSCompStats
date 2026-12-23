#include "Clock.hpp"

#include <algorithm>
#include <chrono>
#include <ctime>

#include "Log.hpp"

namespace OneFifteen::Core {
    double Clock::Local() {
        timespec t;
        clock_gettime(CLOCK_BOOTTIME, &t);
        return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
    }

    void Clock::Welcome(int64_t serverTime, double now) {
        std::lock_guard lock(gate);
        if (!offset) offset = serverTime - now;
    }

    void Clock::Pong(double sentAt, int64_t serverTime, double now) {
        auto trip = now - sentAt;
        if (trip < 0 || trip > 10000) return;
        std::lock_guard lock(gate);
        samples[count++ % Kept] = {trip, serverTime + trip / 2 - now};
        // the quickest answer is the one with the least waiting in it, so the most exact
        auto end = samples + std::min(count, Kept);
        offset = std::min_element(samples, end, [](auto& a, auto& b) { return a.trip < b.trip; })->offset;
    }

    double Clock::Offset(double now) const {
        std::lock_guard lock(gate);
        if (offset) return *offset;
        // nothing heard yet: the headset's own idea of the time
        return std::chrono::duration<double, std::milli>(std::chrono::system_clock::now().time_since_epoch()).count() - now;
    }

    std::string Clock::Tell() const {
        std::lock_guard lock(gate);
        if (!count) return "not known yet";
        auto best = std::min_element(samples, samples + std::min(count, Kept), [](auto& a, auto& b) { return a.trip < b.trip; });
        auto wall = std::chrono::duration<double, std::milli>(std::chrono::system_clock::now().time_since_epoch()).count();
        return "there and back in " + Log::Ms(best->trip) + ", the server's is " + Log::Ms(best->offset + Local() - wall) + " ahead of this device's";
    }

    int64_t Clock::Server(double now) const { return static_cast<int64_t>(now + Offset(now)); }
    double Clock::ToLocal(int64_t serverTime, double now) const { return serverTime - Offset(now); }
}
