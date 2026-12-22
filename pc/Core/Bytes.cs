using System;
using System.Runtime.InteropServices;
using System.Text;

namespace OneFifteen.Core
{
    /// <summary>Little-endian numbers into a buffer. What is not a number goes in as 0.</summary>
    public sealed class Bytes
    {
        [StructLayout(LayoutKind.Explicit)]
        struct Same { [FieldOffset(0)] public float f; [FieldOffset(0)] public int i; }

        public byte[] Buffer;
        public int At;
        public Bytes(int size) => Buffer = new byte[size];

        /// <summary>Room for `n` more, in a larger buffer if need be. Batches never need it.</summary>
        public void Room(int n) { if (At + n > Buffer.Length) Array.Resize(ref Buffer, Math.Max(Buffer.Length * 2, At + n)); }

        public void U8(int v) => Buffer[At++] = (byte)v;
        public void Bool(bool v) => U8(v ? 1 : 0);
        public void I16(int v) { U8(v); U8(v >> 8); }
        public void I32(int v) { I16(v); I16(v >> 16); }
        public void I64(long v) { I32((int)v); I32((int)(v >> 32)); }
        public void F32(float v) => I32(float.IsNaN(v) || float.IsInfinity(v) ? 0 : new Same { f = v }.i);
        public void F64(double v) => I64(BitConverter.DoubleToInt64Bits(v));
        public void Zeros(int n) { while (n-- > 0) U8(0); }
        public void Raw(byte[] b) { System.Buffer.BlockCopy(b, 0, Buffer, At, b.Length); At += b.Length; }
        public void Text(string s)
        {
            var b = Encoding.UTF8.GetBytes(s ?? "");
            Room(4 + b.Length);
            I32(b.Length);
            Raw(b);
        }

        public static int Round(double v, int low, int high) => double.IsNaN(v) ? 0 : (int)Math.Min(high, Math.Max(low, Math.Floor(v + 0.5)));
    }
}
