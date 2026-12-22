#pragma once
#include <string>
#include <string_view>

namespace OneFifteen {
    void AddRoomButton();
    /// Shows what is so now, if the room is open. Nobody sees it during a song, and the song is not to notice it.
    void ShowRoom();
    /// Names are other people's words: none of them may be read as markup.
    std::string Safe(std::string_view s);
}
