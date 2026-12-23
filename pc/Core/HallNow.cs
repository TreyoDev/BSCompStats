using System.Collections.Generic;

namespace OneFifteen.Core
{
    /// <summary>From where the players in a map are seen: all of them from behind, or one from behind, over the shoulder, from the side, from where they stand, or through their eyes.</summary>
    public enum Seen { All, Behind, Shoulder, Side, Place, Eyes }

    /// <summary>What the desk in front of the viewer shows while they are in the map.</summary>
    public sealed class HallNow
    {
        public const int Most = 4;
        /// <summary>In the order they stand, from the left.</summary>
        public List<WatchPlayer> players = new List<WatchPlayer>();
        public string song;
        public Seen seen;
        public int who;
        /// <summary>Live: the time is not the viewer's to change.</summary>
        public bool live, still;
        /// <summary>In seconds.</summary>
        public double time, length;
        /// <summary>"Waiting", "Reconnecting", "Over", or nothing.</summary>
        public string status;
    }

    public interface IDesk
    {
        void Look(Seen how);
        void Look(int who);
        void Hold();
        void Wind(double by);
        void Leave();
    }
}
