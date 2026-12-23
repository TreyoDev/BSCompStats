#pragma once
#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <random>
#include <thread>

#include "Play.hpp"

namespace OneFifteen::Core {
    /// The line to the server. Runs by itself on another thread, comes back by itself, and hands over what it heard when asked.
    class Connection {
    public:
        struct Heard { bool opened = false, closed = false; ServerMessage message; };

        /// Waits between tries, in milliseconds.
        Connection(std::string url, std::function<Text()> key, std::function<Text()> hello, Clock& clock, Picture& picture, std::vector<int> waits = {1000, 2000, 4000, 5000});
        ~Connection();

        void Start();
        void Stop();
        /// Lets go of this connection and makes another: with a new key, say.
        void Again();
        bool Open() const { return ready; }
        bool TryHear(Heard& h);
        /// False when there is no connection. Nothing is kept for later: whatever matters is said again after a reconnect.
        bool Say(Text message);
        /// Only the newest numbers go out.
        void Say(const Text& runId, const Live& live);
        /// Something is open to look at. Else a page is not even read: nobody waits for it, and there may be a song on.
        std::atomic<bool> Looking = false;
        /// Another batch of the live picture is there.
        void Wake() { news.Set(); }

    private:
        static constexpr int SilentMs = 10000, PingMs = 2000, Window = 32;
        void Run();
        void Talk(Net::Stop& line);
        void Hear(std::string_view text);
        void Break();

        std::string url;
        std::function<Text()> key, hello;
        Clock& clock;
        Picture& picture;
        std::vector<int> waits;

        std::mutex gate;
        std::condition_variable wanted;
        bool on = false, over = false, opened = false;
        std::atomic<bool> ready = false;
        std::shared_ptr<Net::Stop> line;
        Net::Signal news;
        std::deque<Text> say;
        std::optional<Live> live;
        Text liveRun;
        std::deque<Heard> heard;

        // the live picture on this connection, on its own thread: which run was asked for, the batch that goes next, what has arrived
        Text sendRun;
        int64_t next = 0, have = 0;
        // for the log
        double openedAt = 0;
        int pongs = 0;
        std::minstd_rand random{std::random_device{}()};
        std::thread thread;
    };
}
