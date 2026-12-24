using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using HarmonyLib;
using IPA;
using IPA.Loader;
using IPA.Utilities;
using UnityEngine;
using UnityEngine.XR;

namespace OneFifteen
{
    [Plugin(RuntimeOptions.SingleStartInit)]
    public sealed class Plugin
    {
        internal static Two Log;
        internal static Core.LogFile File_;
        internal static string Version;
        static string file;

        [Init]
        public Plugin(IPA.Logging.Logger log, PluginMetadata meta)
        {
            File_ = new Core.LogFile(Path.Combine(UnityGame.UserDataPath, "OneFifteen", "logs"));
            File_.Start();
            Log = new Two(log, File_);
            Version = meta.HVersion.ToString();
            file = meta.File?.FullName;
            Core.Log.Info = Log.Info;
            Core.Log.Warn = Log.Warn;
            Core.Log.Error = Log.Error;
            Told.Begin();
        }

        [OnStart]
        public void Start()
        {
            var dir = Path.Combine(UnityGame.UserDataPath, "OneFifteen");
            Directory.CreateDirectory(dir);
            // for testing against another server; players have no such file
            var other = Path.Combine(dir, "server.txt");
            var instead = File.Exists(other) ? new Uri(File.ReadAllText(other).Trim()) : null;
            new Harmony("dev.treyo.onefifteen").PatchAll(typeof(Plugin).Assembly);
            var host = new GameObject("One Fifteen");
            UnityEngine.Object.DontDestroyOnLoad(host);
            host.AddComponent<Host>().Begin(dir, instead, file);
        }

        [OnExit]
        public void Exit() { try { Host.Instance?.Quit(); } finally { File_.Close(); } }
    }

    /// <summary>What is said goes into the game's own log as always, and into ours.</summary>
    sealed class Two
    {
        readonly IPA.Logging.Logger game;
        readonly Core.LogFile file;
        public Two(IPA.Logging.Logger game, Core.LogFile file) { this.game = game; this.file = file; }
        public void Info(string s) { game.Info(s); file.Write("INFO", s); }
        public void Warn(string s) { game.Warn(s); file.Write("WARN", s); }
        public void Error(string s) { game.Error(s); file.Write("ERROR", s); }
        public void Warn(Exception e) => Warn(e.ToString());
        public void Error(Exception e) => Error(e.ToString());
    }

    /// <summary>What the log begins with, and what goes wrong in the game itself or in another mod.</summary>
    static class Told
    {
        static readonly HashSet<string> errors = new HashSet<string>();
        const int Most = 50;

        public static void Begin()
        {
            Plugin.Log.Info("One Fifteen " + Plugin.Version + " on Beat Saber " + UnityGame.GameVersion + ", PC (" + UnityGame.ReleaseType + ")");
            Application.logMessageReceivedThreaded += Heard;
        }

        // on any thread
        static void Heard(string what, string where, LogType kind)
        {
            if (kind != LogType.Exception) return;
            lock (errors)
            {
                if (errors.Count >= Most || !errors.Add(what + where)) return;
                Plugin.File_.Write("ERROR", "The game or a mod: " + what + "\n" + where + (errors.Count == Most ? "\n(no more of these are written down)" : ""));
            }
        }

        /// <summary>Once the menu is there: only then all of it is known.</summary>
        public static void Machine()
        {
            try
            {
                var head = InputDevices.GetDeviceAtXRNode(XRNode.Head);
                Plugin.Log.Info("Headset: " + (head.isValid ? head.name + " by " + head.manufacturer : "none") + ", through " + XRSettings.loadedDeviceName + ", " + XRDevice.refreshRate + " Hz, " + XRSettings.eyeTextureWidth + " x " + XRSettings.eyeTextureHeight
                    + "; controllers: " + InputDevices.GetDeviceAtXRNode(XRNode.LeftHand).name + ", " + InputDevices.GetDeviceAtXRNode(XRNode.RightHand).name);
                Plugin.Log.Info("Computer: " + SystemInfo.operatingSystem + "; " + SystemInfo.processorType + ", " + SystemInfo.processorCount + " threads; " + SystemInfo.systemMemorySize + " MB; "
                    + SystemInfo.graphicsDeviceName + ", " + SystemInfo.graphicsMemorySize + " MB, " + SystemInfo.graphicsDeviceVersion);
                Plugin.Log.Info("Mods: " + string.Join(", ", PluginManager.EnabledPlugins.Select(p => p.Name + " " + p.HVersion)));
                Plugin.Log.Info("Songs: " + (SongCore.Loader.AreSongsLoaded ? SongCore.Loader.CustomLevels.Count + " of the player's own" : "still loading"));
            }
            catch (Exception e) { Plugin.Log.Warn("Not everything about this computer is known: " + e.Message); }
        }
    }
}
