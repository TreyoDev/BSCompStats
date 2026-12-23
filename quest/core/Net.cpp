#include "Net.hpp"

#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/eventfd.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstring>
#include <mutex>

#include "Log.hpp"
#include "mbedtls/base64.h"
#include "mbedtls/ctr_drbg.h"
#include "mbedtls/entropy.h"
#include "mbedtls/error.h"
#include "mbedtls/sha1.h"
#include "mbedtls/sha256.h"
#include "mbedtls/ssl.h"
#include "psa/crypto.h"

namespace OneFifteen::Core::Net {
    using Time = std::chrono::steady_clock;
    static int Left(Time::time_point until) {
        return static_cast<int>(std::clamp<int64_t>(std::chrono::ceil<std::chrono::milliseconds>(until - Time::now()).count(), 0, 1 << 30));
    }

    Signal::Signal() : file(eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC)) {}
    Signal::~Signal() { close(file); }
    void Signal::Set() { uint64_t one = 1; [[maybe_unused]] auto n = write(file, &one, 8); }
    void Signal::Clear() { uint64_t n; [[maybe_unused]] auto r = read(file, &n, 8); }

    Url Url::From(const std::string& text) {
        Url u;
        auto after = text.find("://");
        if (after == std::string::npos) throw Error("not an address");
        auto scheme = text.substr(0, after);
        if (scheme != "ws" && scheme != "wss" && scheme != "http" && scheme != "https") throw Error("not an address");
        u.tls = scheme == "wss" || scheme == "https";
        u.port = u.tls ? 443 : 80;
        auto rest = text.substr(after + 3);
        auto slash = rest.find('/');
        u.path = slash == std::string::npos ? "/" : rest.substr(slash);
        u.host = rest.substr(0, slash);
        // (the address of a device in [ ] has colons of its own)
        if (auto colon = u.host.rfind(':'); colon != std::string::npos && u.host.find(']', colon) == std::string::npos) {
            u.port = std::atoi(u.host.c_str() + colon + 1);
            u.host.resize(colon);
        }
        // no user, no spaces, nothing a name cannot have
        auto name = u.host == "[::1]" || std::all_of(u.host.begin(), u.host.end(), [](unsigned char c) { return c < 128 && (std::isalnum(c) || c == '.' || c == '-'); });
        if (u.host.empty() || !name || u.port <= 0 || u.port > 65535) throw Error("not an address");
        // (a map's hash or a picture's name in it is the server's word: no line of its own in the request)
        if (std::any_of(u.path.begin(), u.path.end(), [](unsigned char c) { return c <= ' ' || c >= 127; })) throw Error("not an address");
        if (!u.tls && !IsHere(u.host)) throw Error("not without encryption");
        return u;
    }
    bool IsHere(std::string_view host) { return host == "localhost" || host == "127.0.0.1" || host == "[::1]"; }
    std::string Url::HostHeader() const { return port == (tls ? 443 : 80) ? host : host + ":" + std::to_string(port); }

    // ------------------------------------------------------------ plain

    static void Until(int socket, short what, int ms, Signal& signal) {
        pollfd p[2] = {{socket, what, 0}, {signal.File(), POLLIN, 0}};
        poll(p, 2, ms);
    }

    void Stream::Wait(int ms, Signal& signal) { Until(socket, POLLIN, ms, signal); }

    void Stream::Write(std::span<const uint8_t> bytes, int ms, Stop& stop) {
        auto until = Time::now() + std::chrono::milliseconds(ms);
        while (!bytes.empty()) {
            if (stop.Is()) throw Error("stopped");
            auto n = WriteNow(bytes.data(), static_cast<int>(std::min<size_t>(bytes.size(), 1 << 14)));
            if (n > 0) {
                bytes = bytes.subspan(n);
                until = Time::now() + std::chrono::milliseconds(ms);
                continue;
            }
            auto left = Left(until);
            if (!left) throw Error("nothing could be sent for " + std::to_string(ms / 1000) + " seconds");
            Until(socket, wantsWrite ? POLLOUT : POLLIN, left, stop.signal);
        }
    }

    int Stream::Read(void* to, int size, int ms, Stop& stop) {
        auto until = Time::now() + std::chrono::milliseconds(ms);
        while (true) {
            if (stop.Is()) throw Error("stopped");
            auto n = ReadNow(to, size);
            if (n) return std::max(n, 0);
            auto left = Left(until);
            if (!left) throw Error("nothing heard for " + std::to_string(ms / 1000) + " seconds");
            Until(socket, wantsWrite ? POLLOUT : POLLIN, left, stop.signal);
        }
    }

    namespace {
        class Plain : public Stream {
        public:
            explicit Plain(int s) { socket = s; }
            ~Plain() override { close(socket); }
            int ReadNow(void* to, int size) override {
                wantsWrite = false;
                auto n = recv(socket, to, size, 0);
                if (n > 0) return static_cast<int>(n);
                if (n == 0) return -1;
                if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return 0;
                throw Error(std::strerror(errno));
            }
            int WriteNow(const void* from, int size) override {
                wantsWrite = true;
                auto n = send(socket, from, size, MSG_NOSIGNAL);
                if (n >= 0) return static_cast<int>(n);
                if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return 0;
                throw Error(std::strerror(errno));
            }
        };

        // ------------------------------------------------------------ encrypted

        [[noreturn]] void Fail(const char* what, int code) {
            char why[160] = "";
            mbedtls_strerror(code, why, sizeof why);
            throw Error(std::string(what) + ": " + why);
        }

        std::vector<std::string> trusted;

        /// Read once and kept: about 130 files on a headset.
        mbedtls_x509_crt* Roots() {
            static mbedtls_x509_crt roots;
            static std::once_flag once;
            std::call_once(once, [] {
                mbedtls_x509_crt_init(&roots);
                auto places = trusted;
                // newer systems keep theirs in the first place, older ones in the second. The last two are for a PC.
                if (places.empty()) places = {"/apex/com.android.conscrypt/cacerts", "/system/etc/security/cacerts", "/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/cert.pem"};
                for (auto& p : places) {
                    // a certificate it cannot read is left out, the others count
                    auto bad = access(p.c_str(), R_OK) ? -1 : p.find('.', p.rfind('/')) == std::string::npos ? mbedtls_x509_crt_parse_path(&roots, p.c_str()) : mbedtls_x509_crt_parse_file(&roots, p.c_str());
                    if (bad >= 0 && roots.version) return;
                }
                Log::Warn("No certificates found on this system: no server can be trusted.");
            });
            return &roots;
        }

        class Tls : public Plain {
            mbedtls_ssl_context ssl;
            mbedtls_ssl_config config;
            mbedtls_entropy_context entropy;
            mbedtls_ctr_drbg_context random;

            static int Out(void* me, const unsigned char* b, size_t n) {
                try {
                    auto sent = static_cast<Tls*>(me)->Plain::WriteNow(b, static_cast<int>(n));
                    return sent ? sent : MBEDTLS_ERR_SSL_WANT_WRITE;
                } catch (const Error&) { return MBEDTLS_ERR_SSL_INTERNAL_ERROR; }
            }
            static int In(void* me, unsigned char* b, size_t n) {
                try {
                    auto got = static_cast<Tls*>(me)->Plain::ReadNow(b, static_cast<int>(n));
                    return got > 0 ? got : got < 0 ? 0 : MBEDTLS_ERR_SSL_WANT_READ;
                } catch (const Error&) { return MBEDTLS_ERR_SSL_CONN_EOF; }
            }
            /// True when it only has to be tried again. Remembers what it is waiting for.
            bool Again(int code) {
                wantsWrite = code == MBEDTLS_ERR_SSL_WANT_WRITE;
                return wantsWrite || code == MBEDTLS_ERR_SSL_WANT_READ || code == MBEDTLS_ERR_SSL_RECEIVED_NEW_SESSION_TICKET;
            }

        public:
            Tls(int s, const std::string& host, Time::time_point until, Stop& stop) : Plain(s) {
                static std::once_flag once;
                std::call_once(once, [] { psa_crypto_init(); });
                mbedtls_ssl_init(&ssl);
                mbedtls_ssl_config_init(&config);
                mbedtls_entropy_init(&entropy);
                mbedtls_ctr_drbg_init(&random);
                try {
                    if (auto e = mbedtls_ctr_drbg_seed(&random, mbedtls_entropy_func, &entropy, nullptr, 0)) Fail("random numbers", e);
                    if (auto e = mbedtls_ssl_config_defaults(&config, MBEDTLS_SSL_IS_CLIENT, MBEDTLS_SSL_TRANSPORT_STREAM, MBEDTLS_SSL_PRESET_DEFAULT)) Fail("TLS", e);
                    mbedtls_ssl_conf_rng(&config, mbedtls_ctr_drbg_random, &random);
                    mbedtls_ssl_conf_authmode(&config, MBEDTLS_SSL_VERIFY_REQUIRED);
                    mbedtls_ssl_conf_ca_chain(&config, Roots(), nullptr);
                    if (auto e = mbedtls_ssl_setup(&ssl, &config)) Fail("TLS", e);
                    if (auto e = mbedtls_ssl_set_hostname(&ssl, host.c_str())) Fail("TLS", e);
                    mbedtls_ssl_set_bio(&ssl, this, Out, In, nullptr);
                    while (auto e = mbedtls_ssl_handshake(&ssl)) {
                        if (stop.Is()) throw Error("stopped");
                        if (!Again(e)) {
                            char why[256] = "";
                            if (auto flags = mbedtls_ssl_get_verify_result(&ssl); flags && flags != UINT32_MAX) {
                                mbedtls_x509_crt_verify_info(why, sizeof why, "", flags);
                                std::string s(why);
                                std::replace(s.begin(), s.end(), '\n', ' ');
                                throw Error("the server's certificate is not good: " + s);
                            }
                            Fail("TLS", e);
                        }
                        auto left = Left(until);
                        if (!left) throw Error("no answer");
                        Until(socket, wantsWrite ? POLLOUT : POLLIN, left, stop.signal);
                    }
                } catch (...) { Free(); throw; }
            }
            ~Tls() override {
                mbedtls_ssl_close_notify(&ssl);
                Free();
            }
            void Free() {
                mbedtls_ssl_free(&ssl);
                mbedtls_ssl_config_free(&config);
                mbedtls_ctr_drbg_free(&random);
                mbedtls_entropy_free(&entropy);
            }
            int ReadNow(void* to, int size) override {
                auto n = mbedtls_ssl_read(&ssl, static_cast<unsigned char*>(to), size);
                if (n > 0) return n;
                if (n == 0 || n == MBEDTLS_ERR_SSL_PEER_CLOSE_NOTIFY) return -1;
                if (Again(n)) return 0;
                Fail("reading", n);
            }
            int WriteNow(const void* from, int size) override {
                auto n = mbedtls_ssl_write(&ssl, static_cast<const unsigned char*>(from), size);
                if (n > 0) return n;
                if (Again(n)) return 0;
                Fail("sending", n);
            }
        };

        int Connect(const Url& url, Time::time_point until, Stop& stop) {
            addrinfo want{}, *all = nullptr;
            want.ai_socktype = SOCK_STREAM;
            if (getaddrinfo(url.host == "[::1]" ? "::1" : url.host.c_str(), std::to_string(url.port).c_str(), &want, &all) || !all) throw Error("the server's address could not be looked up");
            std::unique_ptr<addrinfo, void (*)(addrinfo*)> free(all, freeaddrinfo);
            std::string why = "no answer";
            for (auto a = all; a; a = a->ai_next) {
                auto s = socket(a->ai_family, a->ai_socktype | SOCK_NONBLOCK | SOCK_CLOEXEC, a->ai_protocol);
                if (s < 0) { why = std::strerror(errno); continue; }
                auto e = connect(s, a->ai_addr, a->ai_addrlen) ? errno : 0;
                if (e == EINPROGRESS) {
                    // an address that does not answer leaves time for the next one
                    auto tries = Time::now() + std::chrono::milliseconds(a->ai_next ? Left(until) / 2 : Left(until));
                    pollfd p{s, POLLOUT, 0};
                    while (!p.revents && Left(tries) && !stop.Is()) poll(&p, 1, std::min(Left(tries), 100));
                    socklen_t size = sizeof e;
                    if (!p.revents) e = ETIMEDOUT;
                    else getsockopt(s, SOL_SOCKET, SO_ERROR, &e, &size);
                }
                if (!e && !stop.Is()) {
                    int yes = 1;
                    setsockopt(s, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof yes);
                    return s;
                }
                why = std::strerror(e);
                close(s);
                if (stop.Is()) throw Error("stopped");
            }
            throw Error(why);
        }
    }

    void Trust(std::vector<std::string> places) { trusted = std::move(places); }

    std::unique_ptr<Stream> Stream::Open(const Url& url, int ms, Stop& stop) {
        auto until = Time::now() + std::chrono::milliseconds(ms);
        auto s = Connect(url, until, stop);
        if (!url.tls) return std::make_unique<Plain>(s);
        return std::make_unique<Tls>(s, url.host, until, stop);
    }

    // ------------------------------------------------------------ HTTP

    static std::string Lower(std::string s) { for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c))); return s; }
    static std::string Trim(const std::string& s) {
        auto a = s.find_first_not_of(" \t"), b = s.find_last_not_of(" \t\r");
        return a == std::string::npos ? "" : s.substr(a, b - a + 1);
    }

    /// Puts what came after the head into `rest`.
    static Response ReadHead(Stream& s, Bytes& rest, int ms, Stop& stop) {
        std::string head;
        char buffer[4096];
        size_t end;
        while ((end = head.find("\r\n\r\n")) == std::string::npos) {
            if (head.size() > 65536) throw Error("the server's answer makes no sense");
            auto n = s.Read(buffer, sizeof buffer, ms, stop);
            if (!n) throw Error("the server hung up");
            head.append(buffer, n);
        }
        rest.assign(head.begin() + end + 4, head.end());
        head.resize(end);
        Response r;
        if (head.compare(0, 7, "HTTP/1.") || head.size() < 12) throw Error("the server's answer makes no sense");
        r.status = std::atoi(head.c_str() + 9);
        for (auto at = head.find("\r\n"); at != std::string::npos;) {
            auto next = head.find("\r\n", at + 2);
            auto line = head.substr(at + 2, next == std::string::npos ? next : next - at - 2);
            if (auto colon = line.find(':'); colon != std::string::npos) r.headers[Lower(line.substr(0, colon))] = Trim(line.substr(colon + 1));
            at = next;
        }
        return r;
    }

    static void SendHead(Stream& s, const std::string& method, const Url& url, const std::map<std::string, std::string>& headers, int ms, Stop& stop) {
        auto head = method + " " + url.path + " HTTP/1.1\r\nHost: " + url.HostHeader() + "\r\n";
        for (auto& [k, v] : headers) {
            // nothing we were given may start a line of its own
            if ((k + v).find_first_of("\r\n") != std::string::npos) throw Error("a header with a line break");
            head += k + ": " + v + "\r\n";
        }
        head += "\r\n";
        s.Write({reinterpret_cast<const uint8_t*>(head.data()), head.size()}, ms, stop);
    }

    Response Fetch(const Request& r, Stop& stop) {
        auto url = Url::From(r.url);
        auto s = Stream::Open(url, 15000, stop);
        auto headers = r.headers;
        headers["Connection"] = "close";
        headers["User-Agent"] = "OneFifteen";
        if (r.method != "GET") headers["Content-Length"] = std::to_string(r.body.size());
        SendHead(*s, r.method, url, headers, r.idleMs, stop);
        try { s->Write(r.body, r.idleMs, stop); }
        catch (const Error&) {
            // a server that has heard enough answers and hangs up: what it said is worth reading
            if (stop.Is()) throw;
        }
        Bytes rest;
        auto a = ReadHead(*s, rest, r.idleMs, stop);

        auto whole = a.headers.count("content-length") ? std::strtoull(a.headers["content-length"].c_str(), nullptr, 10) : 0;
        auto sized = a.headers.count("content-length") > 0;
        auto chunked = Lower(a.headers["transfer-encoding"]).find("chunked") != std::string::npos;
        uint64_t got = 0;
        auto take = [&](std::span<const uint8_t> b) {
            if (b.empty()) return;
            got += b.size();
            if (r.sink && a.status == 200) r.sink(b);
            else if (a.body.size() + b.size() > 1 << 20) throw Error("the server's answer is too long");
            else a.body.append(reinterpret_cast<const char*>(b.data()), b.size());
            if (r.progress) r.progress(got, whole);
        };
        size_t at = 0;
        Bytes buffer(1 << 16);
        // the next bytes, from what came with the head first
        auto more = [&]() -> std::span<const uint8_t> {
            if (at < rest.size()) { auto b = std::span<const uint8_t>(rest).subspan(at); at = rest.size(); return b; }
            return {buffer.data(), static_cast<size_t>(s->Read(buffer.data(), static_cast<int>(buffer.size()), r.idleMs, stop))};
        };

        if (a.status == 204 || a.status == 304) return a;
        if (!chunked) {
            while (!sized || got < whole) {
                auto b = more();
                if (b.empty()) break;
                take(sized ? b.first(std::min<uint64_t>(b.size(), whole - got)) : b);
            }
            if (sized && got < whole) throw Error("the connection was lost");
            return a;
        }
        std::span<const uint8_t> b;
        auto byte = [&] {
            if (b.empty()) b = more();
            if (b.empty()) throw Error("the connection was lost");
            auto c = b[0];
            b = b.subspan(1);
            return static_cast<char>(c);
        };
        auto line = [&] { std::string l; for (char c; (c = byte()) != '\n';) if (l.size() < 8192) l += c; return l; };
        while (true) {
            auto size = std::strtoull(line().c_str(), nullptr, 16);
            if (!size) return a;
            while (size) {
                if (b.empty()) b = more();
                if (b.empty()) throw Error("the connection was lost");
                auto n = std::min<uint64_t>(size, b.size());
                take(b.first(n));
                b = b.subspan(n);
                size -= n;
            }
            line();
        }
    }

    // ------------------------------------------------------------ WebSocket

    static std::string Base64(const uint8_t* b, size_t n) {
        unsigned char out[64];
        size_t size = 0;
        mbedtls_base64_encode(out, sizeof out, &size, b, n);
        return {reinterpret_cast<char*>(out), size};
    }

    WebSocket::WebSocket(const std::string& address, const std::map<std::string, std::string>& headers, int ms, Stop& stop) {
        auto url = Url::From(address);
        stream = Stream::Open(url, ms, stop);
        uint8_t nonce[16];
        for (auto& b : nonce) b = static_cast<uint8_t>(random() >> 8);
        auto key = Base64(nonce, 16);
        auto h = headers;
        h["Upgrade"] = "websocket";
        h["Connection"] = "Upgrade";
        h["Sec-WebSocket-Version"] = "13";
        h["Sec-WebSocket-Key"] = key;
        SendHead(*stream, "GET", url, h, ms, stop);
        auto a = ReadHead(*stream, in, ms, stop);
        if (a.status != 101) throw Error("the server said " + std::to_string(a.status));
        auto proof = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
        uint8_t sum[20];
        mbedtls_sha1(reinterpret_cast<const uint8_t*>(proof.data()), proof.size(), sum);
        if (a.headers["sec-websocket-accept"] != Base64(sum, 20)) throw Error("the server's answer makes no sense");
    }

    void WebSocket::Frame(uint8_t kind, std::span<const uint8_t> bytes, int ms, Stop& stop) {
        Bytes f;
        f.reserve(bytes.size() + 14);
        f.push_back(0x80 | kind);
        auto n = bytes.size();
        if (n < 126) f.push_back(0x80 | static_cast<uint8_t>(n));
        else if (n < 65536) f.insert(f.end(), {0x80 | 126, static_cast<uint8_t>(n >> 8), static_cast<uint8_t>(n)});
        else {
            f.push_back(0x80 | 127);
            for (int i = 7; i >= 0; i--) f.push_back(static_cast<uint8_t>(static_cast<uint64_t>(n) >> (i * 8)));
        }
        uint8_t mask[4];
        for (auto& m : mask) { m = static_cast<uint8_t>(random() >> 8); f.push_back(m); }
        for (size_t i = 0; i < n; i++) f.push_back(bytes[i] ^ mask[i & 3]);
        stream->Write(f, ms, stop);
    }

    /// Takes one whole frame from what has arrived. False when there is none yet.
    bool WebSocket::Next(const std::function<void(std::string_view)>& text, const std::function<void(std::span<const uint8_t>)>& binary, int ms, Stop& stop) {
        auto b = std::span(in).subspan(used);
        if (b.size() < 2) return false;
        size_t head = 2;
        uint64_t n = b[1] & 127;
        if (b[1] & 128) throw Error("the server's answer makes no sense");
        if (n > 125) {
            size_t wide = n == 126 ? 2 : 8;
            if (b.size() < head + wide) return false;
            n = 0;
            for (size_t i = 0; i < wide; i++) n = n << 8 | b[head + i];
            head += wide;
        }
        if (n > 8 << 20 || message.size() + n > 8 << 20) throw Error("a message from the server is too long");
        if (b.size() < head + n) return false;
        auto body = b.subspan(head, n);
        used += head + n;
        auto kind = b[0] & 15;
        if (kind == 8) throw Closed(n >= 2 ? body[0] << 8 | body[1] : 0);
        if (kind == 9) Frame(10, body, ms, stop);
        else if (kind < 3) {
            if (kind) { message.clear(); isText = kind == 1; }
            message.insert(message.end(), body.begin(), body.end());
            if (b[0] & 128) {
                if (isText) text({reinterpret_cast<const char*>(message.data()), message.size()});
                else if (binary) binary(message);
                message.clear();
            }
        }
        return true;
    }

    bool WebSocket::Read(const std::function<void(std::string_view)>& text, bool& heard, int ms, Stop& stop, const std::function<void(std::span<const uint8_t>)>& binary) {
        uint8_t buffer[16384];
        // a megabyte at a time: whoever reads has something to say now and then too
        for (auto i = 0;; i++) {
            while (Next(text, binary, ms, stop)) {}
            in.erase(in.begin(), in.begin() + used);
            used = 0;
            if (i == 64 || stop.Is()) return true;
            auto n = stream->ReadNow(buffer, sizeof buffer);
            if (n < 0) return false;
            if (n == 0) return true;
            heard = true;
            in.insert(in.end(), buffer, buffer + n);
        }
    }

    std::string Sha256(std::span<const uint8_t> bytes) {
        uint8_t sum[32];
        mbedtls_sha256(bytes.data(), bytes.size(), sum, 0);
        std::string s;
        for (auto b : sum) for (auto n : {b >> 4, b & 15}) s += "0123456789abcdef"[n];
        return s;
    }
}
