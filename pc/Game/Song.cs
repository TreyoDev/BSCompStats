using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using BeatSaberMarkupLanguage;
using BeatSaberMarkupLanguage.FloatingScreen;
using HarmonyLib;
using OneFifteen.Core;
using TMPro;
using UnityEngine;
using UnityEngine.XR;
using Zenject;
using Pause = OneFifteen.Core.Pause;

namespace OneFifteen
{
    /// <summary>
    /// One song of a match, started the way the solo menu starts one: with the player's own settings, and like any other song for
    /// every other mod. The differences are that its beginning waits and that nobody can pause it (see Patches). Once it has begun it is only listened to.
    /// </summary>
    public sealed class Song
    {
        readonly Run run;
        readonly LoadedMap map;
        readonly Session session;
        readonly Action gone;
        double beginAt = double.PositiveInfinity;
        bool ready, begun, over, leaving, paused;
        int combo, pauses, bombs, walls;
        float menuHeld;
        float nextLive;
        int liveSlot = -1;

        IScoreController score;
        AudioTimeSyncController audio;
        GameEnergyCounter energy;
        IReturnToMenuController back;
        ILevelStartController start;
        int misses;
        BeatmapObjectManager notes;
        IVRPlatformHelper vr;
        DiContainer game;
        FloatingScreen sign;
        Neighbours neighbours;
        Beside.Guard guard;
        /// <summary>For the log: whether the others were there in this song.</summary>
        string with = "";
        // made before the song: in it only two numbers a frame go in
        Smooth smooth;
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
            smooth = new Smooth();
            var c = BeatSaberUI.DiContainer;
            var player = c.Resolve<PlayerDataModel>().playerData;
            var modifiers = GameplayModifiers.noModifiers.CopyWith(noFailOn0Energy: run.noFail);
            var colors = player.colorSchemesSettings;
            var beatmap = map.Key;
            Resources.FindObjectsOfTypeAll<MenuTransitionsHelper>().First().StartStandardLevel(
                "Solo", in beatmap, map.Level, player.overrideEnvironmentSettings, colors.GetOverrideColorScheme(), colors.ShouldOverrideLightshowColors(),
                map.Level.GetColorScheme(beatmap.beatmapCharacteristic, beatmap.difficulty), modifiers,
                // a match map never starts over by itself
                player.playerSpecificSettings.autoRestart ? player.playerSpecificSettings.CopyWith(autoRestart: false) : player.playerSpecificSettings, null,
                c.Resolve<EnvironmentsListModel>(), "Leave", false, false, null, Entered, Finished, null);
        }

        void Entered(DiContainer c)
        {
            game = c;
            score = c.Resolve<IScoreController>();
            audio = c.Resolve<AudioTimeSyncController>();
            energy = c.Resolve<GameEnergyCounter>();
            back = c.Resolve<IReturnToMenuController>();
            start = c.Resolve<ILevelStartController>();
            notes = c.Resolve<BeatmapObjectManager>();
            vr = c.Resolve<IVRPlatformHelper>();
            start.levelDidStartEvent += Began;
            c.Resolve<IComboController>().comboDidChangeEvent += Combo;
            notes.noteWasMissedEvent += Missed;
            notes.noteWasCutEvent += Cut;
            try { Listen(c); }
            catch (Exception e) { Plugin.Log.Error("This song will not be recorded: " + e); recorder?.Drop(); recorder = null; }
            sign = FloatingScreen.CreateFloatingScreen(new Vector2(320, 60), false, new Vector3(0, 2.4f, 7), Quaternion.identity);
            words = BeatSaberUI.CreateText((RectTransform)sign.transform, "", Vector2.zero);
            words.rectTransform.sizeDelta = new Vector2(320, 60);
            words.fontSize = 22;
            // names are in it: none of them may be read as markup
            words.parseCtrlCharacters = false;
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
            var say = !double.IsInfinity(beginAt) ? "Get ready" : 
                (!session.Connected ? "Reconnecting" : session.State?.run == null ? "Waiting" : Words.Waiting(session.State.run, session.State.you?.id).Replace("<", "< ")) + "\n<size=50%><color=#aaaaaa>Hold menu to leave</color></size>";
            if (words.text != say) words.text = say;
        }

        /// <summary>
        /// AutoPauseStealth stops a song at its start until the frame rate has settled, 5 seconds at most. If that is still going when the
        /// match begins, this player begins late. So they are not ready before it is done, and it has ended by itself before ours begins. Only looked at, never changed.
        /// </summary>
        bool OtherModStillWaiting() => stealth != null && Clock.Local - heldSince < 30000 && (bool)stealth.GetValue(null);
        static readonly FieldInfo stealth = Type.GetType("AutoPauseStealth.AutoPauseStealthController, AutoPauseStealth")?.GetField("StabilityPeriodActive", BindingFlags.Static | BindingFlags.Public);
        double heldSince, askedAt;
        bool asked;

        /// <summary>Asked by the game each frame once everything of its own is in place: may the song begin?</summary>
        public bool MayBegin()
        {
            if (!ready)
            {
                if (heldSince == 0) heldSince = Clock.Local;
                if (OtherModStillWaiting()) return false;
                // the game looks at this only once we let it go on, and then goes back to the menu by itself
                if (audio.songFailedToLoad) { session.NoSound(); return false; }
                // all of it before the player is ready, so before anybody's song begins
                if (!asked) { asked = true; Others(); askedAt = Clock.Local; }
                if (neighbours != null && neighbours.Rehearsing && Clock.Local - askedAt < 5000) return false;
                ready = true;
                session.Ready();
            }
            return Clock.Local >= beginAt;
        }

        /// <summary>The others beside them, when they have asked for that. Whatever is wrong with it, the song is as without.</summary>
        void Others()
        {
            if (Neighbours.Shown == Beside.Shown.Off || !session.Can("beside")) return;
            try
            {
                var s = session;
                var key = s.Store.Key;
                var level = map.Level.GetDifficultyBeatmapData(map.Key.beatmapCharacteristic, map.Key.difficulty);
                guard = new Beside.Guard(XRDevice.refreshRate);
                neighbours = Neighbours.Make(s.State?.run ?? run, s.State?.match, s.State?.you?.id, s.Server, () => key, game.Resolve<ColorScheme>(), game.Resolve<IReadonlyBeatmapData>(),
                    level?.noteJumpMovementSpeed ?? 0, game.Resolve<IVariableMovementDataProvider>().jumpDistance);
                if (neighbours != null) with = Neighbours.Shown == Beside.Shown.Scores ? " with the others' scores" : " with the others beside";
                Plugin.Log.Info(neighbours == null ? "Nobody else to show beside this player" : "The others are shown to this player: " + Beside.Word(Neighbours.Shown));
            }
            catch (Exception e) { Plugin.Log.Error("The others are not shown: " + e); Alone(); }
        }

        void Alone()
        {
            var n = neighbours;
            neighbours = null;
            try { n?.End(); } catch (Exception e) { Plugin.Log.Error(e); }
        }

        public void BeginAt(double local) => beginAt = local;

        void Began()
        {
            begun = true;
            About about = null;
            try { about = Describe(); }
            catch (Exception e) { Plugin.Log.Error("This song will not be recorded: " + e); recorder = null; }
            session.Began(about);
        }

        public void Tick()
        {
            Sign();
            if (!begun && vr != null)
            {
                menuHeld = vr.GetMenuButton() ? menuHeld + Time.unscaledDeltaTime : 0;
                if (menuHeld > 2) { menuHeld = 0; session.StepOut(); }
            }
            if (!begun || over || audio == null) return;
            // at the same moments of the song in every game, so that nobody's score is set against another moment of somebody else's
            var slot = Beside.Together.Slot(audio.songTime);
            if (slot == liveSlot && Time.unscaledTime < nextLive) return;
            liveSlot = slot;
            nextLive = Time.unscaledTime + 0.25f;
            neighbours?.Mine(audio.songTime, score.multipliedScore, score.immediateMaxPossibleMultipliedScore, misses, Failed);
            session.Live(new Live
            {
                songTime = Math.Round(audio.songTime, 3), score = score.multipliedScore, maxSoFar = score.immediateMaxPossibleMultipliedScore,
                combo = combo, misses = misses, health = energy.energy, failed = Failed,
                paused = audio.state == AudioTimeSyncController.State.Paused,
            });
        }

        /// <summary>No Fail was needed. The game leaves the energy at 0 from then on; its own `noFail` is always false.</summary>
        bool Failed => run.noFail && energy.energy <= 0;

        /// <summary>An organiser stopped the map, or it is still held and there is nothing to wait for.</summary>
        public void Leave()
        {
            if (over) return;
            leaving = true;
            back?.ReturnToMenu();
        }

        /// <summary>
        /// The game, or a mod, ends the song. Not by starting over, and once it has begun not by quitting either. When it is really over
        /// the result is taken now: the way back to the menu takes seconds, and a crash there would lose it.
        /// </summary>
        public bool MayEnd(LevelCompletionResults r)
        {
            if (over) return true;
            if (r.levelEndAction == LevelCompletionResults.LevelEndAction.Restart) return false;
            if (begun && !leaving && r.levelEndStateType == LevelCompletionResults.LevelEndStateType.Incomplete) return false;
            Over(r);
            return true;
        }

        void Finished(StandardLevelScenesTransitionSetupDataSO setup, LevelCompletionResults r)
        {
            if (!over) Over(r);
            gone();
            session.Ended();
        }

        void Over(LevelCompletionResults r)
        {
            over = true;
            Alone();
            if (!begun) return;
            var frames = smooth;
            var beside = with;
            System.Threading.Tasks.Task.Run(() => Plugin.Log.Info("The song's frames" + beside + ": " + frames.Tell()));
            try { LastOf(); } catch (Exception e) { Plugin.Log.Error(e); }
            recorder = null;
            var cleared = r.levelEndStateType == LevelCompletionResults.LevelEndStateType.Cleared;
            var failed = r.levelEndStateType == LevelCompletionResults.LevelEndStateType.Failed;
            session.Finished(new Result
            {
                hash = map.Hash,
                end = cleared ? "clear" : failed ? "fail" : "quit",
                score = r.multipliedScore, maxScore = map.MaxScore, shownScore = r.modifiedScore,
                // No Fail halves the score from the moment it was needed, and only then
                failed = r.modifiedScore < r.multipliedScore,
                modifiers = run.noFail ? new List<string> { "NF" } : new List<string>(),
                goodCuts = r.goodCutsCount, badCuts = r.badCutsCount, misses = r.missedCount, bombs = bombs, walls = walls, maxCombo = r.maxCombo,
                pauses = pauses, songTime = Math.Max(0, r.endSongTime),
            });
        }

        // ------------------------------------------------------------ taking it down: only numbers copied into room made beforehand

        static readonly AccessTools.FieldRef<PlayerTransforms, Transform> OriginOf = AccessTools.FieldRefAccess<PlayerTransforms, Transform>("_originParentTransform");
        Recorder recorder;
        PlayerTransforms body;
        PlayerHeightDetector tall;
        Transform origin;
        int multiplier = 1;
        float progress;
        // good cuts whose swing is not over yet
        readonly GoodCutScoringElement[] open = new GoodCutScoringElement[64];
        readonly float[] openAt = new float[64];
        int opened;

        void Listen(DiContainer c)
        {
            recorder = session.Record();
            body = c.Resolve<PlayerTransforms>();
            origin = OriginOf(body);
            score.scoringForNoteStartedEvent += Started;
            score.scoringForNoteFinishedEvent += SwingOver;
            score.multiplierDidChangeEvent += (m, p) => { multiplier = m; progress = p; };
            c.Resolve<PlayerHeadAndObstacleInteraction>().headDidEnterObstacleEvent += InWall;
            tall = c.TryResolve<PlayerHeightDetector>();
            if (tall != null) tall.playerHeightDidChangeEvent += Grew;
        }

        About Describe()
        {
            if (recorder == null) return null;
            var setup = game.Resolve<GameplayCoreSceneSetupData>();
            var own = BeatSaberUI.DiContainer.Resolve<PlayerDataModel>().playerData.colorSchemesSettings.GetOverrideColorScheme();
            var level = map.Level;
            return new About
            {
                hash = map.Hash, difficulty = run.difficulty, mode = run.mode, environment = setup.targetEnvironmentInfo.serializedName, songName = level.songName,
                mapper = level.allMappers != null ? string.Join(", ", level.allMappers) : "", modifiers = run.noFail ? new List<string> { "NF" } : new List<string>(),
                colorLeft = own == null ? null : "#" + ColorUtility.ToHtmlStringRGB(own.saberAColor).ToLowerInvariant(), colorRight = own == null ? null : "#" + ColorUtility.ToHtmlStringRGB(own.saberBColor).ToLowerInvariant(),
                leftHanded = setup.playerSpecificSettings.leftHanded, height = tall != null ? tall.playerHeight : setup.playerSpecificSettings.playerHeight,
                jumpDistance = game.Resolve<IVariableMovementDataProvider>().jumpDistance, songTime = audio.songTime,
                tracking = XRSettings.loadedDeviceName, headset = InputDevices.GetDeviceAtXRNode(XRNode.Head).name, controller = InputDevices.GetDeviceAtXRNode(XRNode.RightHand).name,
            };
        }

        /// <summary>At the end of each frame.</summary>
        public void Frame()
        {
            if (!begun || over || audio == null) return;
            var t = audio.songTime;
            smooth.Add(Time.unscaledDeltaTime * 1000, t);
            if (neighbours != null && guard.Slow(Time.unscaledDeltaTime * 1000))
            {
                with += " until " + (int)t + " s";
                Alone();
                Plugin.Log.Warn("The headset did not keep up: the others are not shown any more in this song");
            }
            var still = audio.state == AudioTimeSyncController.State.Paused;
            if (still != paused)
            {
                // nothing should be able to do this; if something does it is written down
                paused = still;
                if (still) pauses++;
                recorder?.Add(new Pause { at = session.Clock.Server, time = t, paused = still });
            }
            if (recorder == null) return;
            if (recorder.Drawn(t) && !still)
                recorder.Add(new Frame
                {
                    time = t, fps = (int)(1 / Mathf.Max(0.001f, Time.unscaledDeltaTime) + 0.5f), head = At(body.headPseudoLocalPos, body.headPseudoLocalRot),
                    left = At(body.leftHandPseudoLocalPos, body.leftHandPseudoLocalRot), right = At(body.rightHandPseudoLocalPos, body.rightHandPseudoLocalRot),
                });
            Count(t);
        }

        void Count(float t) => recorder.Add(new Numbers
        {
            time = t, score = score.multipliedScore, maxSoFar = score.immediateMaxPossibleMultipliedScore, combo = combo, misses = misses,
            energy = energy.energy, multiplier = multiplier, progress = progress, failed = Failed,
        });

        void LastOf()
        {
            if (recorder == null) return;
            for (var i = 0; i < opened; i++) Good(open[i], openAt[i]);
            opened = 0;
            Count(audio.songTime);
        }

        static Place At(Vector3 p, Quaternion q) => new Place { x = p.x, y = p.y, z = p.z, qx = q.x, qy = q.y, qz = q.z, qw = q.w };

        void Combo(int c) => combo = c;

        void Missed(NoteController n)
        {
            if (n.noteData.colorType == ColorType.None) return;
            misses++;
            recorder?.Add(Of(n.noteData, Note.Miss, audio.songTime));
        }

        void Cut(NoteController n, in NoteCutInfo info)
        {
            var d = n.noteData;
            if (d.colorType == ColorType.None)
            {
                bombs++;
                recorder?.Add(Of(d, Note.Bomb, audio.songTime));
            }
            else if (!info.allIsOK)
            {
                misses++;
                recorder?.Add(Of(d, Note.Bad, audio.songTime, info, 0, 0));
            }
            // one the game gives no points for never gets to SwingOver
            else if (d.scoringType == NoteData.ScoringType.Ignore) recorder?.Add(Of(d, Note.Good, audio.songTime, info, 0, 0));
        }

        void Started(ScoringElement e)
        {
            if (!(e is GoodCutScoringElement g) || recorder == null) return;
            if (opened == open.Length) { Good(g, audio.songTime); return; }
            open[opened] = g;
            openAt[opened++] = audio.songTime;
        }

        void SwingOver(ScoringElement e)
        {
            for (var i = 0; i < opened; i++)
            {
                if (!ReferenceEquals(open[i], e)) continue;
                Good(open[i], openAt[i]);
                opened--;
                open[i] = open[opened];
                openAt[i] = openAt[opened];
                open[opened] = null;
                return;
            }
        }

        void Good(GoodCutScoringElement g, float t)
        {
            var b = g.cutScoreBuffer;
            recorder?.Add(Of(g.noteData, Note.Good, t, b.noteCutInfo, b.beforeCutSwingRating, b.afterCutSwingRating));
        }

        static Note Of(NoteData d, byte end, float t) => new Note
        {
            time = t, noteTime = d.time, end = end, color = (sbyte)d.colorType, scoring = (sbyte)d.scoringType, gameplay = (byte)d.gameplayType,
            line = (short)d.lineIndex, layer = (short)d.noteLineLayer, direction = (short)d.cutDirection,
        };

        Note Of(NoteData d, byte end, float t, in NoteCutInfo c, float before, float after)
        {
            var n = Of(d, end, t);
            Vector3 dir = c.saberDir, point = c.cutPoint, normal = c.cutNormal;
            if (origin != null) { dir = origin.InverseTransformDirection(dir); point = origin.InverseTransformPoint(point); normal = origin.InverseTransformDirection(normal); }
            n.saber = (byte)c.saberType;
            n.speedOk = c.speedOK; n.directionOk = c.directionOK; n.saberOk = c.saberTypeOK; n.tooSoon = c.wasCutTooSoon;
            n.speed = c.saberSpeed;
            n.dirX = dir.x; n.dirY = dir.y; n.dirZ = dir.z;
            n.timeDeviation = c.timeDeviation; n.directionDeviation = c.cutDirDeviation;
            n.pointX = point.x; n.pointY = point.y; n.pointZ = point.z;
            n.normalX = normal.x; n.normalY = normal.y; n.normalZ = normal.z;
            n.distance = c.cutDistanceToCenter; n.angle = c.cutAngle; n.before = before; n.after = after;
            return n;
        }

        void InWall(ObstacleController o)
        {
            walls++;
            var d = o.obstacleData;
            recorder?.Add(new Wall { time = audio.songTime, wallTime = d.time, duration = d.duration, line = (short)d.lineIndex, layer = (short)d.lineLayer, width = (short)d.width, height = (short)d.height, energy = energy.energy });
        }

        void Grew(float height)
        {
            if (begun) recorder?.Add(new Height { time = audio.songTime, height = height });
        }
    }
}
