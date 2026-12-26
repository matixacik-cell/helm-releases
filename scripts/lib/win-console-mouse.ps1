# A program that takes the mouse the old Windows way (ReadConsoleInput), like Far Manager. Writes one line per mouse
# event to the given file: x y buttons flags. q ends it. Used by scripts/lib/terminal-programs.mjs.
param([string]$Log)
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
public static class ConsoleMouse {
  [StructLayout(LayoutKind.Explicit, Size = 20)]
  public struct Record {
    [FieldOffset(0)] public ushort Type;
    [FieldOffset(4)] public int KeyDown;
    [FieldOffset(14)] public ushort Char;
    [FieldOffset(4)] public short X;
    [FieldOffset(6)] public short Y;
    [FieldOffset(8)] public int Buttons;
    [FieldOffset(16)] public uint Flags;
  }
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h, uint mode);
  [DllImport("kernel32.dll", EntryPoint = "ReadConsoleInputW")] static extern bool ReadConsoleInput(IntPtr h, out Record r, uint n, out uint got);
  public static void Run(string log) {
    IntPtr h = GetStdHandle(-10);
    uint old;
    GetConsoleMode(h, out old);
    // Extended flags with quick edit off, window and mouse events on.
    SetConsoleMode(h, 0x80 | 0x10 | 0x8);
    Console.WriteLine("NATIVE-READY");
    Record r;
    uint got;
    while (ReadConsoleInput(h, out r, 1, out got)) {
      if (r.Type == 1 && r.KeyDown != 0 && r.Char == 'q') break;
      if (r.Type == 2) File.AppendAllText(log, r.X + " " + r.Y + " " + r.Buttons + " " + r.Flags + "\r\n");
    }
    SetConsoleMode(h, old | 0x80);
  }
}
'@
Clear-Host
[ConsoleMouse]::Run($Log)
