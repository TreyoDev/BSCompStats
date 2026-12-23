using System;
using System.IO;
using HarmonyLib;
using IPA;
using IPA.Loader;
using IPA.Utilities;
using UnityEngine;

namespace OneFifteen
{
    [Plugin(RuntimeOptions.SingleStartInit)]
    public sealed class Plugin
    {
        internal static IPA.Logging.Logger Log;
        internal static string Version;

        [Init]
        public Plugin(IPA.Logging.Logger log, PluginMetadata meta)
        {
            Log = log;
            Version = meta.HVersion.ToString();
            Core.Log.Info = log.Info;
            Core.Log.Warn = log.Warn;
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
            host.AddComponent<Host>().Begin(dir, instead);
        }

        [OnExit]
        public void Exit() => Host.Instance?.Quit();
    }
}
