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
        const string Server = "wss://bs.treyo.dev/mod/ws";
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
            var server = File.Exists(other) ? File.ReadAllText(other).Trim() : Server;
            new Harmony("dev.treyo.onefifteen").PatchAll(typeof(Plugin).Assembly);
            var host = new GameObject("One Fifteen");
            UnityEngine.Object.DontDestroyOnLoad(host);
            host.AddComponent<Host>().Begin(dir, new Uri(server));
        }

        [OnExit]
        public void Exit() => Host.Instance?.Session?.Stop();
    }
}
