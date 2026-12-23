using System;
using System.IO;
using System.IO.Compression;
using System.Linq;

namespace OneFifteen.Core
{
    /// <summary>Files as a server gives them. Not every site is ours: none may fill the player's disk or memory, or reach out of its folder.</summary>
    public static class Taken
    {
        /// <summary>No map is larger, packed or unpacked, nor any file in one; and all of one together.</summary>
        public const long MostFile = 200L * 1024 * 1024, MostAll = 500L * 1024 * 1024;
        /// <summary>A picture as it comes, and how many points it has when it is opened.</summary>
        public const int MostPicture = 8 * 1024 * 1024, MostPoints = 4096 * 4096;

        /// <summary>One file out of a zip, as far as `most` bytes: what the zip says of its size need not be so. Throws when it is larger.</summary>
        public static long Copy(ZipArchiveEntry e, Stream to, long most)
        {
            var buffer = new byte[64 * 1024];
            long all = 0;
            using (var from = e.Open())
                for (int n; (n = from.Read(buffer, 0, buffer.Length)) > 0; to.Write(buffer, 0, n))
                    if ((all += n) > most) throw new InvalidDataException("the map is too large");
            return all;
        }

        /// <summary>A map's files into `folder`; the zip is gone afterwards, whatever came of it.</summary>
        public static void Unpack(string zip, string folder, long mostFile = MostFile, long mostAll = MostAll)
        {
            // beside its place first, so a crash never leaves half a map where the game looks
            var part = Path.Combine(Path.GetTempPath(), "onefifteen-" + Guid.NewGuid().ToString("N"));
            try
            {
                Directory.CreateDirectory(part);
                long all = 0;
                using (var a = ZipFile.OpenRead(zip))
                    foreach (var e in a.Entries)
                    {
                        // maps are flat; a name with a path in it has no business here
                        if (e.FullName.Trim('.', ' ') == "" || e.FullName.IndexOfAny(Odd) >= 0) continue;
                        using (var f = new FileStream(Path.Combine(part, e.FullName), FileMode.Create, FileAccess.Write)) all += Copy(e, f, Math.Min(mostFile, mostAll - all));
                    }
                Directory.CreateDirectory(folder);
                // Info.dat last: without it a folder is not a map, to the game and to us
                foreach (var f in Directory.GetFiles(part).OrderBy(f => Path.GetFileName(f).Equals("Info.dat", StringComparison.OrdinalIgnoreCase))) File.Copy(f, Path.Combine(folder, Path.GetFileName(f)), true);
            }
            finally
            {
                if (Directory.Exists(part)) Directory.Delete(part, true);
                File.Delete(zip);
            }
        }
        static readonly char[] Odd = Path.GetInvalidFileNameChars().Concat("/\\:").ToArray();

        /// <summary>
        /// Whether a picture may be opened: a PNG or a JPEG, by what it is and not by what it is called, and not so large that it would take all
        /// memory. A small file can say it is a hundred thousand points wide.
        /// </summary>
        public static bool Fits(byte[] b)
        {
            if (b == null || b.Length > MostPicture || b.Length < 24) return false;
            int At(int o) => b[o] << 8 | b[o + 1];
            bool Good(long w, long h) => w > 0 && h > 0 && w * h <= MostPoints;
            if (At(0) == 0x8950 && At(2) == 0x4e47) return At(16) < 0x8000 && At(20) < 0x8000 && Good((long)At(16) << 16 | (uint)At(18), (long)At(20) << 16 | (uint)At(22));
            if (At(0) != 0xffd8) return false;
            // one part after the other, until the one that says how large it is
            for (var o = 2; o + 9 <= b.Length && b[o] == 0xff;)
            {
                int kind = b[o + 1];
                if (kind == 0xff) { o++; continue; }
                if (kind >= 0xc0 && kind <= 0xcf && kind != 0xc4 && kind != 0xc8 && kind != 0xcc) return Good(At(o + 7), At(o + 5));
                o += 2 + At(o + 2);
            }
            return false;
        }
    }
}
