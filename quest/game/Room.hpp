#pragma once
#include <span>
#include <string>

namespace UnityEngine {
    class Texture2D;
    class Transform;
}

namespace OneFifteen {
    void AddRoomButton();
    /// Shows what is so now, if the room is open. Nobody sees it during a song, and the song is not to notice it. `again`: even if nothing
    /// of the session's has changed.
    void ShowRoom(bool again = false);
    /// The session is with another site.
    void RoomMoved();
    /// Every frame outside a song.
    void RoomFrame();
    /// Other people's words where markup is on: a space after each "<", which no tag has.
    std::string Unmarked(std::string s);

    // of Parts.cpp
    /// Kept until the game ends. Null when it is no picture.
    UnityEngine::Texture2D* MakePicture(std::span<const uint8_t> file, const std::string& name);
    void PutLogo(UnityEngine::Transform* button);
}
