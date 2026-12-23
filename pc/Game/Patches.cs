using HarmonyLib;
using UnityEngine;

namespace OneFifteen
{
    /// <summary>
    /// The game waits for its sound to be loaded before it begins a song. In a match it also waits for the shared moment. Nothing has
    /// begun at that point, so nothing has to be paused, moved or sped up. Runs last and keeps whatever wait it was given.
    /// </summary>
    [HarmonyPatch(typeof(GameSongController), nameof(GameSongController.waitUntilIsReadyToStartTheSong), MethodType.Getter)]
    static class HoldTheStart
    {
        [HarmonyPriority(Priority.Last)]
        static void Postfix(ref WaitUntil __result)
        {
            var song = Host.Current;
            if (song == null || !song.Holding) return;
            var own = __result;
            __result = new WaitUntil(() => (own == null || !own.keepWaiting) && song.MayBegin());
        }
    }

    // Nobody can pause a match song. Everything that pauses goes through the first of these: the menu button, the headset coming off, a
    // window or SteamVR taking the focus, the game being put to sleep, the P key, "start paused", and other mods. The other three are
    // what it does then, in case a mod does it by itself. All of them only while a song of ours is on.

    [HarmonyPatch(typeof(PauseController), nameof(PauseController.Pause))]
    static class NoPause
    {
        [HarmonyPriority(Priority.First)]
        static bool Prefix()
        {
            // watching in a map there is nothing to pause
            return Host.Current == null && !Theatre.On;
        }
    }

    // and the button is for the desk; a headset taken off or another window in front leaves that alone
    [HarmonyPatch(typeof(PauseController), "HandleMenuButtonTriggered")]
    static class TheButton
    {
        static bool Prefix()
        {
            if (Host.Current != null || !Theatre.On) return true;
            Theatre.Now.Button();
            return false;
        }
    }

    [HarmonyPatch(typeof(GamePause), nameof(GamePause.Pause))]
    static class NoGamePause
    {
        [HarmonyPriority(Priority.First)]
        static bool Prefix() => Host.Current == null;
    }

    [HarmonyPatch(typeof(GameSongController), nameof(GameSongController.PauseSong))]
    static class NoSongPause
    {
        [HarmonyPriority(Priority.First)]
        static bool Prefix() => Host.Current == null;
    }

    [HarmonyPatch(typeof(AudioTimeSyncController), nameof(AudioTimeSyncController.Pause))]
    static class NoSoundPause
    {
        [HarmonyPriority(Priority.First)]
        static bool Prefix() => Host.Current == null;
    }

    /// <summary>A match map is played once: only an organiser restarts it.</summary>
    [HarmonyPatch(typeof(StandardLevelRestartController), nameof(StandardLevelRestartController.RestartLevel))]
    static class NoRestart
    {
        [HarmonyPriority(Priority.First)]
        static bool Prefix() => Host.Current == null;
    }

    /// <summary>Every way out of a song ends here: refused in a match unless the song is over, had not begun, or we asked. Its result is taken here too, before the way back to the menu.</summary>
    [HarmonyPatch(typeof(StandardLevelScenesTransitionSetupDataSO), nameof(StandardLevelScenesTransitionSetupDataSO.Finish))]
    static class TheEnd
    {
        [HarmonyPriority(Priority.First)]
        static bool Prefix(LevelCompletionResults levelCompletionResults)
        {
            try { return Host.Current == null || Host.Current.MayEnd(levelCompletionResults); }
            // a fault of ours must not keep anyone in a song
            catch (System.Exception e) { Plugin.Log.Error(e); return true; }
        }
    }
}
