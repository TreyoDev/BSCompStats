#pragma once
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <random>
#include <span>
#include <stdexcept>
#include <string>
#include <vector>

namespace OneFifteen::Core::Net {
    using Bytes = std::vector<uint8_t>;
    struct Error : std::runtime_error { using runtime_error::runtime_error; };
    /// The other side ended the WebSocket, and said why with a number (0: it did not).
    struct Closed : Error { int code; explicit Closed(int code) : Error("the server hung up" + (code ? " (" + std::to_string(code) + ")" : "")), code(code) {} };

    /// Wakes a thread that waits for the network. Any thread may use it.
    class Signal {
        int file;

    public:
        Signal();
        ~Signal();
        Signal(const Signal&) = delete;
        void Set();
        void Clear();
        int File() const { return file; }
    };

    /// Makes whatever waits on it give up, now and from then on.
    class Stop {
        std::atomic<bool> on = false;

    public:
        Signal signal;
        void Now() { on = true; signal.Set(); }
        bool Is() const { return on; }
    };

    /// localhost, 127.0.0.1 and [::1]: the only ones that may do without encryption.
    bool IsHere(std::string_view host);

    struct Url {
        std::string host, path;
        int port = 0;
        bool tls = false;
        /// ws, wss, http and https. Throws when it is none of them, and for one without encryption to anywhere but this device itself.
        static Url From(const std::string& text);
        std::string HostHeader() const;
    };

    /// Files or folders with the certificates we trust, instead of the system's own. For tests; before the first connection.
    void Trust(std::vector<std::string> places);

    /// A connection to a server, encrypted and with the server's certificate checked when the address says so. For one thread.
    class Stream {
    public:
        virtual ~Stream() = default;
        /// Throws when there is no connection within `ms`.
        static std::unique_ptr<Stream> Open(const Url& url, int ms, Stop& stop);
        /// What has arrived: 0 when nothing has, -1 when the other side is done.
        virtual int ReadNow(void* to, int size) = 0;
        /// Throws when nothing moves for `ms`.
        void Write(std::span<const uint8_t> bytes, int ms, Stop& stop);
        /// The same for reading: 0 is the end.
        int Read(void* to, int size, int ms, Stop& stop);
        /// Until something can be read, the signal, or the time is up.
        void Wait(int ms, Signal& signal);

    protected:
        int socket = -1;
        bool wantsWrite = false;
        virtual int WriteNow(const void* from, int size) = 0;
    };

    struct Request {
        std::string method = "GET", url;
        std::map<std::string, std::string> headers;
        std::span<const uint8_t> body;
        /// Where the answer's body goes when it is a 200. Without it, into Response::body (1 MB at most).
        std::function<void(std::span<const uint8_t>)> sink;
        /// Bytes so far and in all (0 when the server did not say).
        std::function<void(uint64_t, uint64_t)> progress;
        /// Without a single byte moving. There is no limit on the whole: a slow line may take as long as it needs.
        int idleMs = 30000;
    };
    struct Response { int status = 0; std::map<std::string, std::string> headers; std::string body; };
    Response Fetch(const Request& r, Stop& stop);

    /// A WebSocket, for one thread.
    class WebSocket {
        std::unique_ptr<Stream> stream;
        Bytes in, message;
        size_t used = 0;
        std::minstd_rand random{std::random_device{}()};
        void Frame(uint8_t kind, std::span<const uint8_t> bytes, int ms, Stop& stop);
        bool isText = true;
        bool Next(const std::function<void(std::string_view)>& text, const std::function<void(std::span<const uint8_t>)>& binary, int ms, Stop& stop);

    public:
        WebSocket(const std::string& url, const std::map<std::string, std::string>& headers, int ms, Stop& stop);
        void Text(std::string_view s, int ms, Stop& stop) { Frame(1, {reinterpret_cast<const uint8_t*>(s.data()), s.size()}, ms, stop); }
        void Binary(std::span<const uint8_t> b, int ms, Stop& stop) { Frame(2, b, ms, stop); }
        /// Everything that has arrived. False: the other side is done. Says in `heard` whether anything came at all.
        bool Read(const std::function<void(std::string_view)>& text, bool& heard, int ms, Stop& stop, const std::function<void(std::span<const uint8_t>)>& binary = {});
        void Wait(int ms, Signal& signal) { stream->Wait(ms, signal); }
    };

    std::string Sha256(std::span<const uint8_t> bytes);
}
