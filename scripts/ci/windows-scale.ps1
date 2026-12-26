# Sets the size of text and apps of the main display (100, 125, 150 ...) at once, as Settings > Display > Scale does.
# For windows-overlay-check.mjs, on GitHub's machine only. Prints the scale it has now.
param([int]$Percent)
if ($env:GITHUB_ACTIONS -ne 'true') { Write-Error 'This changes the screen. GitHub only.'; exit 2 }
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Scale {
  [StructLayout(LayoutKind.Sequential)] public struct Luid { public uint Low; public int High; }
  [StructLayout(LayoutKind.Sequential)] public struct Head { public int Type; public uint Size; public Luid Adapter; public uint Id; }
  [StructLayout(LayoutKind.Sequential)] public struct Get { public Head H; public int Min, Now, Max; }
  [StructLayout(LayoutKind.Sequential)] public struct Set { public Head H; public int Rel; }
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint f, out uint p, out uint m);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint f, ref uint p, byte[] paths, ref uint m, byte[] modes, IntPtr t);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref Get g);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(ref Set s);
  static readonly int[] Steps = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };
  public static int To(int percent) {
    uint p, m; int e = GetDisplayConfigBufferSizes(2, out p, out m); if (e != 0) throw new Exception("sizes " + e);
    var paths = new byte[p * 72]; var modes = new byte[m * 64];
    e = QueryDisplayConfig(2, ref p, paths, ref m, modes, IntPtr.Zero); if (e != 0 || p == 0) throw new Exception("query " + e);
    var a = new Luid { Low = BitConverter.ToUInt32(paths, 0), High = BitConverter.ToInt32(paths, 4) }; uint id = BitConverter.ToUInt32(paths, 8);
    var g = new Get { H = new Head { Type = -3, Size = 32, Adapter = a, Id = id } };
    e = DisplayConfigGetDeviceInfo(ref g); if (e != 0) throw new Exception("get " + e);
    if (percent > 0) {
      var s = new Set { H = new Head { Type = -4, Size = 24, Adapter = a, Id = id }, Rel = Array.IndexOf(Steps, percent) + g.Min };
      e = DisplayConfigSetDeviceInfo(ref s); if (e != 0) throw new Exception("set " + e + " range " + g.Min + ".." + g.Max);
      DisplayConfigGetDeviceInfo(ref g);
    }
    return Steps[g.Now - g.Min];
  }
}
'@
[Scale]::To($Percent)
