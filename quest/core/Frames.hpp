#pragma once
#include <algorithm>
#include <array>
#include <cstdio>
#include <memory>
#include <string>

namespace OneFifteen::Core {
    /// How long each frame of a song took. All its room is made, and touched, before the song: adding one writes two numbers and no more. What it
    /// comes to is worked out after it.
    class Frames {
        struct Long { float ms = 0, song = 0; };
        size_t most, count = 0;
        std::unique_ptr<float[]> all;
        std::array<Long, 5> longest{};

    public:
        /// A quarter of an hour at 120 a second, unless said otherwise. The five longest are known beyond that too.
        explicit Frames(size_t most = 108000) : most(most), all(new float[most]) { std::fill_n(all.get(), most, 0.f); }

        void Add(float ms, float song) {
            if (count < most) all[count] = ms;
            count++;
            if (!(ms > longest[4].ms)) return;
            auto at = 4;
            for (; at && ms > longest[at - 1].ms; at--) longest[at] = longest[at - 1];
            longest[at] = {ms, song};
        }

        /// One line. Puts the times in another order: once.
        std::string Tell() {
            auto n = std::min(count, most);
            if (!n) return "Frames: none";
            auto end = all.get() + n, mid = all.get() + n / 2;
            std::nth_element(all.get(), mid, end);
            auto middle = *mid;
            auto over = [&](float times) { return std::count_if(all.get(), end, [&](float ms) { return ms > middle * times; }); };
            char s[200];
            std::snprintf(s, sizeof s, "Frames: %zu, the middle %.2f ms, the longest %.1f ms, over twice the middle %td, over four times %td; the longest at", count, middle, longest[0].ms, over(2), over(4));
            std::string line = s;
            for (size_t i = 0; i < longest.size() && longest[i].ms > 0; i++) {
                std::snprintf(s, sizeof s, "%s %.1f s (%.1f ms)", i ? "," : "", longest[i].song, longest[i].ms);
                line += s;
            }
            if (count > most) line += "; the middle is of the first " + std::to_string(most);
            return line;
        }
    };
}
