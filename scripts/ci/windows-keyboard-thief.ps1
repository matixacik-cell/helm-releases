# A window for windows-computer-check.mjs that takes the keyboard and keeps it, and counts what lands in it.
# Commands on stdin, one per line: hold (keep taking the keyboard back) | release | cover x y w h (lie on top there,
# without the keyboard) | glass (stay there, but see-through for clicks, like Helm's own cursor window) | state | quit. Every command answers with one JSON line.
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -WarningAction SilentlyContinue -TypeDefinition @'
using System; using System.Drawing; using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
public class Thief : Form {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int n);
  [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int n, int v);
  delegate void Changed(IntPtr hook, uint ev, IntPtr h, int o, int c, uint t, uint ms);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint a, uint b, IntPtr m, Changed f, uint p, uint t, uint flags);
  TextBox box = new TextBox { Multiline = true, Dock = DockStyle.Fill, MaxLength = 0 };
  bool hold; int clicks, retaken; Changed changed; System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 10 };
  public Thief() {
    Text = "Keyboard thief"; StartPosition = FormStartPosition.Manual; Bounds = new Rectangle(620, 40, 300, 200); Controls.Add(box);
    box.MouseDown += (s, e) => clicks++; box.MouseWheel += (s, e) => clicks++;
    timer.Tick += (s, e) => Take(); timer.Start();
    changed = (k, ev, h, o, c, t, ms) => Take();
    SetWinEventHook(3, 3, IntPtr.Zero, changed, 0, 0, 0);
    Shown += (s, e) => { var r = new Thread(Read); r.IsBackground = true; r.Start(); };
  }
  void Take() {
    if (!hold || GetForegroundWindow() == Handle) return;
    retaken++;
    uint front = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero), mine = GetCurrentThreadId();
    bool on = front != 0 && front != mine && AttachThreadInput(mine, front, true);
    BringWindowToTop(Handle); SetForegroundWindow(Handle); box.Focus();
    if (on) AttachThreadInput(mine, front, false);
  }
  void Read() {
    string line;
    while ((line = Console.ReadLine()) != null) { var l = line.Trim(); Invoke((Action)(() => Do(l.Split(' ')))); }
    Invoke((Action)Close);
  }
  void Do(string[] c) {
    if (c[0] == "quit") { Close(); return; }
    if (c[0] == "hold") { TopMost = false; hold = true; Take(); }
    if (c[0] == "release") hold = false;
    if (c[0] == "cover") { hold = false; SetWindowPos(Handle, new IntPtr(-1), int.Parse(c[1]), int.Parse(c[2]), int.Parse(c[3]), int.Parse(c[4]), 0x0050); }
    if (c[0] == "glass") { Opacity = 0.4; SetWindowLong(Handle, -20, GetWindowLong(Handle, -20) | 0x80000 | 0x20); }
    Console.WriteLine("{\"front\":" + (GetForegroundWindow() == Handle ? "true" : "false") + ",\"letters\":" + box.TextLength + ",\"clicks\":" + clicks + ",\"retaken\":" + retaken + "}");
    Console.Out.Flush();
  }
}
'@
[System.Windows.Forms.Application]::Run((New-Object Thief))
