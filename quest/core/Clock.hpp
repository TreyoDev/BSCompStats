#pragma once
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <optional>
#include <string>

namespace OneFifteen::Core {
    /// The server's clock, kept from pongs: the same rules as the PC mod's Clock.cs. Any thread may use it.
    class Clock {
    public:
        /// Milliseconds on a timer that only goes forward. It keeps counting while the headset sleeps, so a player who
        /// takes it off between maps does not come back with a clock that is behind.
        static double Local();

        /// A first idea of the time, until the first pong.
        void Welcome(int64_t serverTime, double now = Local());
        void Pong(double sentAt, int64_t serverTime, double now = Local());

        int64_t Server(double now = Local()) const;
        /// A moment on the server's clock, on ours.
        double ToLocal(int64_t serverTime, double now = Local()) const;
        /// How far the server's clock is ahead of Local(), in milliseconds.
        double Ahead() const { return Offset(Local()); }
        /// For the log: how long the quickest answer took, and how far the server's clock is from this device's own.
        std::string Tell() const;

    private:
        struct Sample { double trip, offset; };
        static constexpr size_t Kept = 12;

        double Offset(double now) const;

        mutable std::mutex gate;
        Sample samples[Kept];
        size_t count = 0;
        std::optional<double> offset;
    };
}
