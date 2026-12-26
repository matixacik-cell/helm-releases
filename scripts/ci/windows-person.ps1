# Plays the person at the computer for windows-abilities-check.mjs: mouse and keys that do not carry Helm's mark.
# Commands on stdin, one per line: click x y | wheel x y | move x y | down x y | up | key vk | where | quit. Each answers with one JSON line.
Add-Type -Name Hand -Namespace U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, int d, IntPtr e);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
[StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; }
[DllImport("user32.dll")] public static extern bool GetCursorPos(out P p);
'@
[void][U.Hand]::SetProcessDPIAware()
function Send-Mouse($f, $x, $y, $d) { [U.Hand]::mouse_event($f, $x, $y, $d, [IntPtr]::Zero) }
function Move-To($x, $y) {
  $w = [U.Hand]::GetSystemMetrics(0); $h = [U.Hand]::GetSystemMetrics(1)
  Send-Mouse 0x8001 ([int](([double]$x + 0.5) * 65536 / $w)) ([int](([double]$y + 0.5) * 65536 / $h)) 0
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $c = $line.Trim().Split(' ')
  switch ($c[0]) {
    'quit' { exit }
    'click' { Move-To $c[1] $c[2]; Send-Mouse 2 0 0 0; Send-Mouse 4 0 0 0 }
    'wheel' { Move-To $c[1] $c[2]; Send-Mouse 0x800 0 0 -120 }
    'move' { Move-To $c[1] $c[2] }
    'down' { Move-To $c[1] $c[2]; Send-Mouse 2 0 0 0 }
    'up' { Send-Mouse 4 0 0 0 }
    'key' { [U.Hand]::keybd_event([byte]$c[1], 0, 0, [IntPtr]::Zero); [U.Hand]::keybd_event([byte]$c[1], 0, 2, [IntPtr]::Zero) }
  }
  $p = New-Object U.Hand+P; [void][U.Hand]::GetCursorPos([ref]$p)
  [Console]::Out.WriteLine('{"x":' + $p.X + ',"y":' + $p.Y + '}'); [Console]::Out.Flush()
}
