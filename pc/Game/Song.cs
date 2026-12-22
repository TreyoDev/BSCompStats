using System;
using System.Linq;
using System.Reflection;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.FloatingScreen;
using OneFifteen.Core;
using TMPro;
using UnityEngine;
using Zenject;

namespace OneFifteen
{
    /// <summary>
    /// One song of a match, started the way the solo menu starts one: with the player's own settings, and like any other song for
    /// every other mod. The one difference is that its beginning waits (see Patches). Once it has begun it is only listened to.
    /// </summary>
    public sealed class Song
    {
        readonly Run run;
        readonly LoadedMap map;
        readonly Session session;
        readonly Action gone;
        double beginAt = double.PositiveInfinity;
        bool ready, begun, over;
        int combo, pauses;
        float nextLive;

        IScoreController score;
        AudioTimeSyncController audio;
        GameEnergyCounter energy;
        PauseController pause;
        IReturnToMenuController back;
        ILevelStartController start;
        int misses;
        BeatmapObjectManager notes;
        IComboController combos;
        FloatingScreen sign;
        TextMeshProUGUI words;

        public Song(Run run, LoadedMap map, Session session, Action gone)
        {
            this.run = run;
            this.map = map;
            this.session = session;
            this.gone = gone;
        }

        public bool Holding => !begun;

        public void Enter()
        {
            var c = BeatSaberUI.DiContainer;
            var player = c.Resolve<PlayerDataModel>().playerData;
            var modifiers = GameplayModifiers.noModifiers.CopyWith(noFailOn0Energy: run.noFail);
            var colors = player.colorSchemesSettings;
            var beatmap = map.Key;
            Resources.FindObjectsOfTypeAll<MenuTransitionsHelper>().First().StartStandardLevel(
                "Solo", in beatmap, map.Level, player.overrideEnvironmentSettings, colors.GetOverrideColorScheme(), colors.ShouldOverrideLightshowColors(),
                map.Level.GetColorScheme(beatmap.beatmapCharacteristic, beatmap.difficulty), modifiers, player.playerSpecificSettings, null,
                c.Resolve<EnvironmentsListModel>(), "Leave", false, false, null, Entered, Finished, null);
        }

        void Entered(DiContainer c)
        {
            score = c.Resolve<IScoreController>();
            audio = c.Resolve<AudioTimeSyncController>();
            energy = c.Resolve<GameEnergyCounter>();
            pause = c.Resolve<PauseController>();
            back = c.Resolve<IReturnToMenuController>();
            start = c.Resolve<ILevelStartController>();
            combos = c.Resolve<IComboController>();
            notes = c.Resolve<BeatmapObjectManager>();
            pause.canPauseEvent += CanPause;
            pause.didPauseEvent += Paused;
            start.levelDidStartEvent += Began;
            combos.comboDidChangeEvent += Combo;
            notes.noteWasMissedEvent += Missed;
            notes.noteWasCutEvent += Cut;
            sign = FloatingScreen.CreateFloatingScreen(new Vector2(160, 20), false, new Vector3(0, 2.4f, 7), Quaternion.identity);
            words = BeatSaberUI.CreateText((RectTransform)sign.transform, "", Vector2.zero);
            words.rectTransform.sizeDelta = new Vector2(160, 20);
            words.fontSize = 9;
            words.alignment = TextAlignmentOptions.Center;
        }

        /// <summary>What the player reads while held. Gone before the song begins, so it costs the song nothing.</summary>
        void Sign()
        {
            if (sign == null) return;
            if (begun || Clock.Local > beginAt - 600)
            {
                UnityEngine.Object.Destroy(sign.gameObject);
                sign = null;
                return;
            }
            var say = !double.IsInfinity(beginAt) ? "Get ready" : !session.Connected ? "Connection lost. Reconnecting…" : Text.Safe(session.State?.run?.waitingFor ?? "Waiting for the others");
            if (words.text != say) words.text = say;
        }

        // before the first note there is nothing to pause
        void CanPause(Action<bool> can) { if (!begun) can(false); }
        void Paused() => pauses++;
        void Combo(int c) => combo = c;
        void Missed(NoteController n) { if (n.noteData.colorType != ColorType.None) misses++; }
        void Cut(NoteController n, in NoteCutInfo info) { if (n.noteData.colorType != ColorType.None && !info.allIsOK) misses++; }

        /// <summary>
        /// AutoPauseStealth stops a song at its start until the frame rate has settled, 5 seconds at most. If that is still going when the
        /// match begins, this player begins late. So they are not ready before it is done. Only looked at, never changed.
        /// </summary>
        bool OtherModStillWaiting() => stealth != null && Clock.Local - heldSince < 15000 && (bool)stealth.GetValue(null);
        static readonly FieldInfo stealth = Type.GetType("AutoPauseStealth.AutoPauseStealthController, AutoPauseStealth")?.GetField("StabilityPeriodActive", BindingFlags.Static | BindingFlags.Public);
        double heldSince;

        /// <summary>Asked by the game each frame once everything of its own is in place: may the song begin?</summary>
        public bool MayBegin()
        {
            if (!ready)
            {
                if (heldSince == 0) heldSince = Clock.Local;
                if (OtherModStillWaiting()) return false;
                ready = true;
                session.Ready();
            }
            return Clock.Local >= beginAt;
        }

        public void BeginAt(double local) => beginAt = local;

        void Began()
        {
            begun = true;
            session.Began();
        }

        public void Tick()
        {
            Sign();
            if (!begun || over || audio == null || Time.unscaledTime < nextLive) return;
            nextLive = Time.unscaledTime + 0.25f;
            session.Live(new Live
            {
                songTime = Math.Round(audio.songTime, 3), score = score.multipliedScore, maxSoFar = score.immediateMaxPossibleMultipliedScore,
                combo = combo, misses = misses, health = energy.energy, failed = energy.noFail && energy.energy <= 0,
                paused = audio.state == AudioTimeSyncController.State.Paused,
            });
        }

        /// <summary>An organiser stopped the map.</summary>
        public void Leave()
        {
            if (!over) back?.ReturnToMenu();
        }

        void Finished(StandardLevelScenesTransitionSetupDataSO setup, LevelCompletionResults r)
        {
            over = true;
            gone();
            if (!begun) { session.Ended(null); return; }
            var cleared = r.levelEndStateType == LevelCompletionResults.LevelEndStateType.Cleared;
            var failed = r.levelEndStateType == LevelCompletionResults.LevelEndStateType.Failed;
            session.Ended(new Result
            {
                end = cleared ? "clear" : failed ? "fail" : "quit",
                score = r.multipliedScore, maxScore = map.MaxScore, shownScore = r.modifiedScore,
                // No Fail halves the score from the moment it was needed, and only then
                failed = r.modifiedScore < r.multipliedScore,
                modifiers = run.noFail ? new System.Collections.Generic.List<string> { "NF" } : new System.Collections.Generic.List<string>(),
                goodCuts = r.goodCutsCount, badCuts = r.badCutsCount, misses = r.missedCount, maxCombo = r.maxCombo,
                pauses = pauses, songTime = Math.Max(0, r.endSongTime),
            });
        }
    }
}
