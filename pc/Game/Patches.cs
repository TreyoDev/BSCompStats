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

    /// <summary>A match map is played once: only an organiser restarts it.</summary>
    [HarmonyPatch(typeof(StandardLevelRestartController), nameof(StandardLevelRestartController.RestartLevel))]
    static class NoRestart
    {
        static bool Prefix() => Host.Current == null;
    }

    [HarmonyPatch(typeof(PauseMenuManager), nameof(PauseMenuManager.ShowMenu))]
    static class NoRestartButton
    {
        static void Postfix(UnityEngine.UI.Button ____restartButton)
        {
            if (Host.Current != null && ____restartButton != null) ____restartButton.gameObject.SetActive(false);
        }
    }
}
