import { botSvg, escapeMarkup, type StartInfo } from './start-page'

/** One shell session per Dot. All generated configuration lives in that Dot's private home. */
export const DESKTOP_SETUP = `
D="$HOME/.helm-desktop"
mkdir -p "$D" "$D/start" "$HOME/files"
cd "$HOME/files"
export DISPLAY=":$N" XAUTHORITY="$XA"
export GTK_THEME=Adwaita:dark
export DBUS_SESSION_BUS_ADDRESS="unix:path=$D/bus"
rm -f "$D/bus"
dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --nofork >/dev/null 2>&1 &
DP=$!
OB="$HOME/.themes/Helm/openbox-3"
mkdir -p "$OB"
cat > "$OB/themerc" <<'OPENBOX'
border.width: 1
padding.width: 7
padding.height: 5
window.handle.width: 0
window.label.text.justify: center
window.active.border.color: #43506a
window.inactive.border.color: #2f3542
window.*.client.color: #20232b
window.*.title.bg: flat
window.active.title.bg.color: #2a3241
window.inactive.title.bg.color: #222630
window.*.label.bg: parentrelative
window.active.label.text.color: #edf1fb
window.inactive.label.text.color: #a6b0c1
window.*.button.*.bg: parentrelative
window.active.button.*.image.color: #ccd6e8
window.inactive.button.*.image.color: #8d98ac
window.*.button.*.hover.image.color: #ffffff
window.*.button.*.pressed.image.color: #8baeff
menu.border.width: 1
menu.border.color: #455066
menu.separator.color: #394257
menu.items.bg: flat
menu.items.bg.color: #252b36
menu.items.text.color: #e0e7f2
menu.items.active.bg: flat
menu.items.active.bg.color: #394c71
menu.items.active.text.color: #ffffff
menu.items.disabled.text.color: #838d9f
menu.title.bg: flat
menu.title.bg.color: #2c3546
menu.title.text.color: #e0e7f2
osd.bg: flat
osd.bg.color: #252b36
osd.label.text.color: #e0e7f2
OPENBOX
sed 's|<name>Clearlooks</name>|<name>Tinihero</name>|; s|<name>sans</name>|<name>Inter</name>|' /etc/xdg/openbox/rc.xml > "$D/openbox.xml"
openbox --config-file "$D/openbox.xml" >/dev/null 2>&1 &
WP=$!
printf '%s' "$ART" | rsvg-convert -o "$D/wallpaper.png" &&
  feh --no-fehbg --bg-fill "$D/wallpaper.png" >/dev/null 2>&1
printf '%s' "$MANIFEST" > "$D/start/manifest.json"
printf '%s' "$HOME_PAGE" > "$D/start/home.html"
printf '%s' "$HOME_SCRIPT" > "$D/start/home.js"
for gtk in gtk-3.0 gtk-4.0; do
  mkdir -p "$HOME/.config/$gtk"
  cat > "$HOME/.config/$gtk/settings.ini" <<'GTK'
[Settings]
gtk-theme-name=Adwaita-dark
gtk-application-prefer-dark-theme=1
gtk-font-name=Inter 10
GTK
done
mkdir -p "$HOME/.config/xfce4/terminal"
cat > "$HOME/.config/xfce4/terminal/terminalrc" <<'TERMINAL'
[Configuration]
FontName=DejaVu Sans Mono 11
ColorForeground=#e5ebf5
ColorBackground=#14171d
ColorCursor=#8baeff
MiscMenubarDefault=FALSE
MiscDefaultGeometry=100x29
TERMINAL
if command -v picom >/dev/null; then
  cat > "$D/compositor" <<'PICOM'
backend = "xrender";
vsync = false;
fading = true;
fade-delta = 10;
fade-in-step = 0.13;
fade-out-step = 0.17;
no-fading-destroyed-argb = true;
shadow = true;
shadow-radius = 15;
shadow-opacity = 0.30;
shadow-offset-x = -12;
shadow-offset-y = -8;
wintypes:
{
  dock = { shadow = true; fade = false; };
  tooltip = { shadow = true; fade = false; };
  desktop = { shadow = false; fade = false; };
};
PICOM
  picom --config "$D/compositor" >/dev/null 2>&1 &
  MP=$!
fi
printf 'path, rect, circle, polygon { fill: #dce5f6 !important; }\n' > "$D/icons.css"
launcher() {
  path="/usr/share/icons/Adwaita/symbolic/$4-symbolic.svg"
  icon="$D/$1.png"
  if ! rsvg-convert --stylesheet "$D/icons.css" -w 40 -h 40 -o "$icon" "$path" 2>/dev/null; then
    icon="\${4##*/}-symbolic"
  fi
  printf '[Desktop Entry]\\nType=Application\\nName=%s\\nExec=%s\\nIcon=%s\\n' "$2" "$3" "$icon" > "$D/$1.desktop"
}
printf '#!/bin/sh\nwmctrl -xa chromium || wmctrl -xa google-chrome || exec "%s" --user-data-dir="%s" --no-sandbox "%s"\n' "$CHROME" "$PROFILE" "$HOME_URL" > "$D/browser"
cat > "$D/terminal" <<'TERM'
#!/bin/sh
cd "$HOME/files"
if command -v xfce4-terminal >/dev/null; then
  exec xfce4-terminal --disable-server --command=/bin/bash
fi
exec xterm -fa monospace -fs 12 -bg rgb:19/1c/24 -fg rgb:e2/e8/f4 -e /bin/bash
TERM
chmod 700 "$D/browser" "$D/terminal"
launcher browser Chromium "$D/browser" legacy/web-browser
launcher terminal Terminal "$D/terminal" legacy/utilities-terminal
launcher files Files "/usr/bin/pcmanfm $HOME/files" legacy/system-file-manager
launcher editor 'Text Editor' /usr/bin/mousepad legacy/accessories-text-editor
launcher images 'Image Viewer' /usr/bin/ristretto categories/applications-graphics
PW=$((W * 3 / 5))
[ "$PW" -gt 780 ] && PW=780
[ "$PW" -lt 540 ] && PW=540
cat > "$D/panel" <<PANEL
rounded = 17
background_color = #222832 88
border_width = 1
border_color = #8d9eb9 24
rounded = 11
background_color = #6489f4 34
border_width = 1
border_color = #95b0fc 40
rounded = 9
background_color = #343b48 98
border_width = 1
border_color = #8d9eb9 34
panel_items = LTC
panel_position = bottom center horizontal
panel_size = $PW 60
panel_margin = 0 15
panel_padding = 10 5 5
panel_layer = top
panel_monitor = all
panel_dock = 0
strut_policy = follow_size
panel_background_id = 1
launcher_icon_size = 34
launcher_icon_theme = Adwaita
launcher_tooltip = 1
launcher_padding = 2 2 6
launcher_item_app = $D/browser.desktop
launcher_item_app = $D/terminal.desktop
launcher_item_app = $D/files.desktop
launcher_item_app = $D/editor.desktop
launcher_item_app = $D/images.desktop
taskbar_mode = single_desktop
taskbar_padding = 7 3 6
task_icon = 1
task_text = 1
task_centered = 1
task_padding = 7 3 6
task_maximum_size = 146 42
task_font = Inter 9
task_font_color = #b1bbcd 100
task_active_font_color = #f0f3ff 100
task_active_background_id = 2
time1_format = %H:%M
time1_font = Inter 10
clock_font_color = #dee6f4 100
clock_padding = 8 2
tooltip_show_timeout = 0.30
tooltip_hide_timeout = 0.12
tooltip_font = Inter 10
tooltip_font_color = #edf1ff 100
tooltip_background_id = 3
PANEL
if command -v libreoffice >/dev/null; then
  launcher office 'LibreOffice Writer' 'libreoffice --writer' mimetypes/x-office-document
  printf 'launcher_item_app = %s/office.desktop\\n' "$D" >> "$D/panel"
fi
tint2 -c "$D/panel" >/dev/null 2>&1 &
PP=$!
`

export function wallpaper({ name, look }: StartInfo): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900" viewBox="0 0 1440 900">
<defs><radialGradient id="light"><stop stop-color="#292f3b"/><stop offset="1" stop-color="#101216"/></radialGradient></defs>
<rect width="1440" height="900" fill="#101216"/>
<ellipse cx="720" cy="404" rx="720" ry="454" fill="url(#light)"/>
<g transform="translate(446 131)" opacity=".37">${botSvg(look, 548)}</g>
<text x="720" y="730" text-anchor="middle" fill="#a8b2c7" font-family="Inter,sans-serif" font-size="17" font-weight="500">${escapeMarkup(name)}</text>
</svg>`
}
