#pragma once
#include <cmath>
#include <cstdint>
#include <initializer_list>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "rapidjson/document.h"
#include "rapidjson/stringbuffer.h"
#include "rapidjson/writer.h"

namespace OneFifteen::Core {
    /// Writes one JSON object. What is not there (an empty optional) is left out.
    class Write {
        rapidjson::StringBuffer buffer;
        rapidjson::Writer<rapidjson::StringBuffer> w{buffer};
        void Key(const char* k) { if (k) w.Key(k); }

    public:
        explicit Write(const char* type = nullptr) {
            w.StartObject();
            if (type) Put("type", type);
        }
        // a null key is for the items of a list
        Write& Put(const char* k, std::string_view v) { Key(k); w.String(v.data(), static_cast<rapidjson::SizeType>(v.size())); return *this; }
        Write& Put(const char* k, const char* v) { return Put(k, std::string_view(v)); }
        Write& Put(const char* k, const std::string& v) { return Put(k, std::string_view(v)); }
        Write& Put(const char* k, bool v) { Key(k); w.Bool(v); return *this; }
        Write& Put(const char* k, int v) { Key(k); w.Int(v); return *this; }
        Write& Put(const char* k, int64_t v) { Key(k); w.Int64(v); return *this; }
        Write& Put(const char* k, double v) { Key(k); w.Double(std::isfinite(v) ? v : 0); return *this; }
        Write& Put(const char* k, std::nullptr_t) { Key(k); w.Null(); return *this; }
        Write& Put(const char* k, const std::vector<std::string>& v) {
            Key(k);
            w.StartArray();
            for (auto& s : v) Put(nullptr, s);
            w.EndArray();
            return *this;
        }
        template <class T> Write& Put(const char* k, const std::optional<T>& v) { return v ? Put(k, *v) : *this; }
        Write& Open(const char* k) { Key(k); w.StartObject(); return *this; }
        Write& Close() { w.EndObject(); return *this; }
        Write& OpenList(const char* k) { Key(k); w.StartArray(); return *this; }
        Write& CloseList() { w.EndArray(); return *this; }
        std::string Done() { w.EndObject(); return {buffer.GetString(), buffer.GetSize()}; }
    };

    /// Reads a JSON value. Whatever is missing or of another kind reads as nothing, never as an error.
    class Read {
        const rapidjson::Value* v;

    public:
        explicit Read(const rapidjson::Value* v) : v(v) {}
        Read operator[](const char* k) const {
            if (!v || !v->IsObject()) return Read(nullptr);
            auto i = v->FindMember(k);
            return Read(i == v->MemberEnd() ? nullptr : &i->value);
        }
        explicit operator bool() const { return v && !v->IsNull(); }
        std::optional<std::string> OptText() const { return v && v->IsString() ? std::optional(std::string(v->GetString(), v->GetStringLength())) : std::nullopt; }
        std::optional<double> OptNumber() const { return v && v->IsNumber() ? std::optional(v->GetDouble()) : std::nullopt; }
        std::string Text() const { return OptText().value_or(""); }
        double Number() const { return OptNumber().value_or(0); }
        int64_t Whole() const {
            if (!v || !v->IsNumber()) return 0;
            if (v->IsInt64()) return v->GetInt64();
            auto d = v->GetDouble();
            return std::abs(d) < 9e18 ? static_cast<int64_t>(d) : 0;
        }
        std::optional<int64_t> OptWhole() const { return v && v->IsNumber() ? std::optional(Whole()) : std::nullopt; }
        int Int() const { auto n = Whole(); return n > INT32_MAX ? INT32_MAX : n < INT32_MIN ? INT32_MIN : static_cast<int>(n); }
        std::optional<bool> OptYes() const { return v && v->IsBool() ? std::optional(v->GetBool()) : std::nullopt; }
        bool Yes() const { return v && v->IsBool() && v->GetBool(); }
        template <class F> void Each(F f) const { if (v && v->IsArray()) for (auto& i : v->GetArray()) f(Read(&i)); }
        template <class F> void EachField(F f) const { if (v && v->IsObject()) for (auto& m : v->GetObject()) f(std::string(m.name.GetString(), m.name.GetStringLength()), Read(&m.value)); }
        std::vector<std::string> Texts() const { std::vector<std::string> all; Each([&](Read r) { all.push_back(r.Text()); }); return all; }
    };

    /// False when it is not JSON at all, or nested so deep that reading it would be a danger.
    inline bool Parse(rapidjson::Document& d, std::string_view text) {
        d.Parse<rapidjson::kParseIterativeFlag>(text.data(), text.size());
        return !d.HasParseError() && d.IsObject();
    }
}
