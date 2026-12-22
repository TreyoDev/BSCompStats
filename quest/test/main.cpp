// The core on its own, on any PC: build.sh core
#include <cmath>
#include <cstdio>
#include <cstdlib>

#include "../core/Clock.hpp"

using OneFifteen::Core::Clock;

static void Is(const char* what, double got, double want, double within = 0.001) {
    if (std::abs(got - want) <= within) return;
    std::printf("FAILED %s: %f, not %f\n", what, got, want);
    std::exit(1);
}

int main() {
    const int64_t T = 1'800'000'000'000;
    {
        Clock c;
        c.Welcome(T, 1000);
        Is("welcome", c.Server(1500), T + 500);
        c.Welcome(T + 9999, 1000);
        Is("only the first welcome counts", c.Server(1500), T + 500);
        c.Pong(2000, T + 1100, 2200);  // 200 ms there and back
        Is("a pong is half its trip old", c.Server(2200), T + 1200);
        Is("to local", c.ToLocal(T + 1200, 2200), 2200);
        c.Pong(3000, T + 5000, 4000);
        Is("a slower pong changes nothing", c.Server(2200), T + 1200);
        c.Pong(5000, T + 4020, 5010);
        Is("a quicker one does", c.Server(5010), T + 4025);
        c.Pong(5000, T, 4000);
        c.Pong(5000, T, 20000);
        Is("impossible trips are left out", c.Server(5010), T + 4025);
        for (int i = 0; i < 12; i++) c.Pong(6000, T + 6000, 6100);
        Is("old samples go", c.Server(6100), T + 6050);
    }
    {
        Clock c;
        auto a = Clock::Local();
        Is("no server yet", c.ToLocal(c.Server(a), a), a, 5);
    }
    std::puts("core: ok");
}
