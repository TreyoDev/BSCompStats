#include "Sites.hpp"

#include <algorithm>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <sstream>

#include "Clock.hpp"
#include "Log.hpp"

namespace OneFifteen::Core {
    namespace fs = std::filesystem;

    static Text ReadAll(const fs::path& p) {
        std::ifstream f(p, std::ios::binary);
        return {std::istreambuf_iterator<char>(f), {}};
    }

    std::optional<Text> Sites::Clean(std::string_view typed) {
        Text s;
        for (auto c : typed) s += static_cast<char>(c >= 'A' && c <= 'Z' ? c + 32 : c);
        auto from = s.find_first_not_of(" \t\r\n"), to = s.find_last_not_of(" \t\r\n");
        if (from == Text::npos) return {};
        s = s.substr(from, to - from + 1);
        if (!s.rfind("https://", 0)) s.erase(0, 8);
        // as a browser copies it
        if (s.ends_with('/')) s.pop_back();

        auto host = s;
        auto port = 0;
        if (auto colon = s.rfind(':'); colon != Text::npos && s.find(']', colon) == Text::npos) {
            auto digits = s.substr(colon + 1);
            if (digits.empty() || digits.size() > 5 || digits.find_first_not_of("0123456789") != Text::npos) return {};
            port = std::atoi(digits.c_str());
            if (port < 1 || port > 65535) return {};
            host.resize(colon);
        }
        if (host != "[::1]") {
            if (host.empty() || host.size() > 253) return {};
            // parts of letters, digits and hyphens, with dots between them
            for (size_t at = 0; at <= host.size();) {
                auto end = std::min(host.find('.', at), host.size());
                auto part = std::string_view(host).substr(at, end - at);
                if (part.empty() || part.size() > 63 || part.front() == '-' || part.back() == '-') return {};
                for (auto c : part) if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return {};
                at = end + 1;
            }
        }
        // the port it has anyway makes no other site of it
        return port && port != (Net::IsHere(host) ? 80 : 443) ? host + ":" + std::to_string(port) : host;
    }

    Text Sites::AddressOf(const Text& host) {
        auto colon = host.rfind(':');
        auto name = colon == Text::npos || host.find(']', colon) != Text::npos ? host : host.substr(0, colon);
        return (Net::IsHere(name) ? "ws://" : "wss://") + host + "/mod/ws";
    }

    /// No colons, for disks that take none; no other host can have a "_" or "[" in it.
    fs::path Sites::Folder(const fs::path& dir, const Text& host) {
        if (host == Ours) return dir;
        auto name = host;
        if (name.starts_with("[::1]")) name.replace(0, 5, "[1]");
        std::replace(name.begin(), name.end(), ':', '_');
        return dir / "sites" / name;
    }

    /// All of them, and which one is in use.
    std::vector<Text> Sites::ReadAdded(const fs::path& dir, Text& host) {
        std::vector<Text> all{Ours};
        auto has = [&](const Text& h) { return std::find(all.begin(), all.end(), h) != all.end(); };
        std::istringstream lines(ReadAll(dir / "sites.txt"));
        for (Text l; std::getline(lines, l);) if (auto h = Clean(l); h && !has(*h)) all.push_back(*h);
        if (auto h = Clean(ReadAll(dir / "site.txt")); h && has(*h)) host = *h;
        return all;
    }

    fs::path Sites::FolderAtStart(const fs::path& dir) {
        Text host = Ours;
        ReadAdded(dir, host);
        return Folder(dir, host);
    }

    Sites::Sites(fs::path d, Make m, Text i) : dir(std::move(d)), make(std::move(m)), instead(std::move(i)) {
        all = ReadAdded(dir, host);
        session = make(Folder(host), Address(host));
    }

    Sites::~Sites() {
        stop.Now();
        if (coming.valid()) coming.wait();
        if (gone.valid()) gone.wait();
    }

    bool Sites::Has(const Text& h) const { return std::find(all.begin(), all.end(), h) != all.end(); }

    void Sites::Write() {
        Text list;
        for (auto& s : all) if (s != Ours) list += s + "\n";
        worker.Do([this, list, now = host + "\n"] {
            auto put = [&](const char* name, const Text& s) { Replace(dir / name, {reinterpret_cast<const uint8_t*>(s.data()), s.size()}); };
            put("sites.txt", list);
            put("site.txt", now);
        });
    }

    bool Sites::Add(std::string_view typed) {
        auto h = Clean(typed);
        if (!h) return false;
        if (Has(*h)) return true;
        all.push_back(*h);
        Log::Info("A site was added: " + *h);
        Write();
        return true;
    }

    bool Sites::Use(const Text& to) {
        if (to == host) return true;
        if (!CanMove() || to == removing || !Has(to)) return false;
        session->Leave();
        // (`to` may be one of the list's own)
        Log::Info("Another site: " + to + ", after " + host);
        host = Text(to);
        Write();
        // what the old one still has to write is on the disk before anything is read
        coming = std::async(std::launch::async, [this, old = session.get(), folder = Folder(host), address = Address(host)] {
            old->Stop();
            return make(folder, address);
        });
        return true;
    }

    /// The same as "Not you?" on a connection made for it. Whether it worked matters to nobody here: without the key this game is not linked.
    static void Unlink(const Text& server, const Text& key, const Mod& mod, Net::Stop& stop) {
        constexpr auto Ms = 5000;
        auto until = Clock::Local() + Ms;
        Net::WebSocket socket(server, {{"Authorization", "Bearer " + key}}, Ms, stop);
        socket.Text(Hello(mod, {}, false, "", {}), Ms, stop);
        auto over = false;
        while (!over && !stop.Is() && Clock::Local() < until) {
            auto heard = false;
            auto more = socket.Read([&](std::string_view t) {
                auto m = ServerMessage::From(t);
                if (m && m->type == "welcome" && m->linked) socket.Text(Write("unlink").Done(), Ms, stop);
                else if (m && (m->type == "welcome" || m->type == "unlinked" || m->type == "update")) over = true;
            }, heard, Ms, stop);
            if (!more) return;
            if (!over) socket.Wait(100, stop.signal);
        }
    }

    static MaybeText Forget(const fs::path& folder, const Text& server, const Mod& mod, Net::Stop& stop) {
        std::error_code e;
        for (auto& f : fs::directory_iterator(folder / "results", e)) if (f.path().extension() == ".json" && Result::From(ReadAll(f.path()))) return Sites::NotSent;
        auto key = ReadAll(folder / "device.key");
        std::erase_if(key, [](unsigned char c) { return c <= ' '; });
        try { if (!key.empty()) Unlink(server, key, mod, stop); }
        catch (const std::exception& x) { Log::Info("The site was not told that its key is forgotten: " + Text(x.what())); }
        fs::remove(folder / "device.key", e);
        fs::remove(folder / "send-logs.txt", e);
        return {};
    }

    bool Sites::Remove(const Text& h) {
        if (h == Ours || h == host || coming.valid() || gone.valid() || !Has(h)) return false;
        removing = Text(h);
        gone = std::async(std::launch::async, [this, folder = Folder(removing), server = AddressOf(removing), mod = session->Us()] { return Forget(folder, server, mod, stop); });
        return true;
    }

    template <class T> static bool IsThere(const std::future<T>& f) { return f.valid() && f.wait_for(std::chrono::seconds(0)) == std::future_status::ready; }

    void Sites::Tick() {
        if (IsThere(gone)) {
            MaybeText why = "It could not be removed.";
            try { why = gone.get(); } catch (const std::exception& e) { Log::Warn("A site was not removed: " + Text(e.what())); }
            auto h = std::move(removing);
            removing.clear();
            Log::Info(why ? "The site " + h + " was not removed: " + *why : "The site " + h + " was removed");
            if (!why) { std::erase(all, h); Write(); }
            Removed(why);
        }
        if (IsThere(coming)) {
            auto old = std::move(session);
            try { session = coming.get(); }
            catch (const std::exception& e) {
                Log::Warn("The site could not be gone to: " + Text(e.what()));
                host = Ours;
                Write();
                session = make(dir, Address(host));
            }
            Moved();
            // looking an address up cannot be broken off, and may take many seconds
            std::thread([old = std::move(old)] {}).detach();
        }
        session->Tick();
    }
}
