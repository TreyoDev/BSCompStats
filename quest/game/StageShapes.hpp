#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>
#include <vector>

#include "../core/Timeline.hpp"

// The stage's shapes and places as plain numbers, the same as in pc/Game/Stage.cs. Nothing of the game in here: test/main.cpp looks at them too.
namespace OneFifteen::Shapes {
    struct Point { float x = 0, y = 0, z = 0; };

    /// A place, a turn and a size, as the game's own Matrix4x4 has them in memory: column after column.
    struct Mat {
        float m[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};

        static Mat At(Point p, Point size = {1, 1, 1}) {
            Mat o;
            o.m[0] = size.x; o.m[5] = size.y; o.m[10] = size.z;
            o.m[12] = p.x; o.m[13] = p.y; o.m[14] = p.z;
            return o;
        }
        static Mat At(const Core::Place& p) {
            auto [x, y, z, a, b, c, w] = p;
            return {{1 - 2 * (b * b + c * c), 2 * (a * b + c * w), 2 * (a * c - b * w), 0, 2 * (a * b - c * w), 1 - 2 * (a * a + c * c), 2 * (b * c + a * w), 0,
                     2 * (a * c + b * w), 2 * (b * c - a * w), 1 - 2 * (a * a + b * b), 0, x, y, z, 1}};
        }
        /// A lane: small, turned to the viewer, its far end lifted.
        static Mat At(const Core::Seat& s) {
            constexpr auto deg = std::numbers::pi_v<float> / 180;
            float c = std::cos(s.turn * deg), n = std::sin(s.turn * deg), u = std::cos(s.tilt * deg), v = std::sin(s.tilt * deg), k = Core::Lane::Scale;
            return {{k * c, 0, -k * n, 0, -k * n * v, k * u, -k * c * v, 0, k * n * u, k * v, k * c * u, 0, s.x, s.y, s.z, 1}};
        }
        static Mat At(const Core::Block& b) {
            auto r = b.turn * std::numbers::pi_v<float> / 180;
            float c = std::cos(r) * b.size, n = std::sin(r) * b.size;
            return {{c, n, 0, 0, -n, c, 0, 0, 0, 0, b.size, 0, b.x, b.y, b.z, 1}};
        }
        Mat operator*(const Mat& o) const {
            Mat r;
            for (int i = 0; i < 4; i++) for (int k = 0; k < 4; k++) r.m[i * 4 + k] = m[k] * o.m[i * 4] + m[4 + k] * o.m[i * 4 + 1] + m[8 + k] * o.m[i * 4 + 2] + m[12 + k] * o.m[i * 4 + 3];
            return r;
        }
        Point operator*(Point p) const { return {m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12], m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13], m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14]}; }
    };

    /// Corners, and three of them for each triangle, clockwise as seen from outside. What looks to the viewer, and the rest, which is drawn darker:
    /// there is no light on it.
    struct Shape { std::vector<Point> at; std::vector<int> front, sides; };

    /// A box with its front and back edges cut off.
    inline Shape Box(float w, float h, float d, float edge) {
        Shape s;
        auto ring = [&](float x, float y, float z) { for (auto p : {Point{-x, -y, z}, {-x, y, z}, {x, y, z}, {x, -y, z}}) s.at.push_back(p); };
        ring(w / 2 - edge, h / 2 - edge, -d / 2);
        ring(w / 2, h / 2, -d / 2 + edge);
        ring(w / 2, h / 2, d / 2 - edge);
        ring(w / 2 - edge, h / 2 - edge, d / 2);
        s.front = {0, 1, 2, 0, 2, 3};
        for (int r = 0; r < 3; r++) for (int i = 0; i < 4; i++) { int a = r * 4 + i, b = r * 4 + (i + 1) % 4; for (auto v : {a, a + 4, b, b, a + 4, b + 4}) s.sides.push_back(v); }
        for (auto v : {12, 14, 13, 12, 15, 14}) s.sides.push_back(v);
        return s;
    }

    inline Shape Flat(std::vector<Point> at) {
        Shape s{std::move(at), {}, {}};
        for (int i = 1; i + 1 < static_cast<int>(s.at.size()); i++) for (auto v : {0, i, i + 1}) s.front.push_back(v);
        return s;
    }
    inline Shape Round(float z, float r) {
        std::vector<Point> at;
        for (int i = 0; i < 10; i++) { auto a = static_cast<float>(i) * std::numbers::pi_v<float> / 5; at.push_back({-std::cos(a) * r, std::sin(a) * r, z}); }
        return Flat(std::move(at));
    }

    /// A ball of few corners.
    inline Shape Ball(float r) {
        constexpr int Around = 8, Up = 5;
        Shape s;
        for (int j = 0; j <= Up; j++) for (int i = 0; i < Around; i++) {
            float a = static_cast<float>(j) * std::numbers::pi_v<float> / Up, b = static_cast<float>(i) * 2 * std::numbers::pi_v<float> / Around;
            s.at.push_back({std::sin(a) * std::cos(b) * r, std::cos(a) * r, std::sin(a) * std::sin(b) * r});
        }
        for (int j = 0; j < Up; j++) for (int i = 0; i < Around; i++) {
            int a = j * Around + i, b = j * Around + (i + 1) % Around;
            auto& to = s.at[a].z + s.at[b].z + s.at[a + Around].z + s.at[b + Around].z < 0 ? s.front : s.sides;
            for (auto v : {a, b, a + Around, b, b + Around, a + Around}) to.push_back(v);
        }
        return s;
    }

    /// The surface a saber went through: two corners for each moment, the outer one second. The older the shorter.
    using TrailPoints = std::array<Point, Core::Lane::Trail * 2>;
    inline void Trail(const std::array<Core::Places, Core::Lane::Trail>& was, bool right, TrailPoints& to) {
        for (int i = 0; i < Core::Lane::Trail; i++) {
            auto m = Mat::At(right ? was[i].right : was[i].left);
            to[i * 2] = m * Point{0, 0, (0.4f + 0.6f * static_cast<float>(i) / (Core::Lane::Trail - 1)) * Core::Lane::Blade};
            to[i * 2 + 1] = m * Point{0, 0, Core::Lane::Blade};
        }
    }
    /// Both ways round, as it is seen from either side.
    inline std::vector<int> TrailTriangles() {
        std::vector<int> t;
        for (int i = 0; i < Core::Lane::Trail - 1; i++) for (auto v : {0, 2, 1, 1, 2, 3, 0, 1, 2, 1, 3, 2}) t.push_back(i * 2 + v);
        return t;
    }
}
