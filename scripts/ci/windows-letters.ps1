# What a text field in the front window says about its letters, for windows-abilities-check.mjs: at each of the first
# places the words before it, the letter there and where that is. Reads only.
param([string]$Name)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$A = [System.Windows.Automation.AutomationElement]; $T = [System.Windows.Automation.TextPattern]
$S = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start; $E = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End; $C = [System.Windows.Automation.Text.TextUnit]::Character
$el = $A::RootElement.FindFirst('Descendants', (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, $Name)))
$p = $el.GetCurrentPattern($T::Pattern); $all = $p.DocumentRange; $chosen = $p.GetSelection()[0]
$caret = $all.Clone(); $caret.MoveEndpointByRange($E, $chosen, $S)
# Which place the app names for the middle of a letter.
function Named($r) {
  $b = @($r.GetBoundingRectangles())[-1]; if (!$b) { return -1 }
  $hit = $p.RangeFromPoint((New-Object System.Windows.Point(($b.X + 30), ($b.Y + $b.Height / 2)))); $h = $all.Clone(); $h.MoveEndpointByRange($E, $hit, $S); $h.GetText(-1).Length
}
$rows = foreach ($n in 12..38) {
  $r = $all.Clone(); $r.MoveEndpointByRange($E, $all, $S); $moved = $r.Move($C, $n)
  $head = $all.Clone(); $head.MoveEndpointByRange($E, $r, $S); $rest = $all.Clone(); $rest.MoveEndpointByRange($S, $r, $S)
  $r.ExpandToEnclosingUnit($C)
  [pscustomobject]@{ n = $n; moved = $moved; before = $head.GetText(-1).Length; behind = $rest.GetText(-1).Length; letter = $r.GetText(-1); boxes = @($r.GetBoundingRectangles() | ForEach-Object { "$_" }); named = Named $r }
}
@{ text = $all.GetText(-1); caret = $caret.GetText(-1).Length; chosen = $chosen.GetText(-1); rows = $rows } | ConvertTo-Json -Depth 5 -Compress
