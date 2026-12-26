//! Finding anything in an app's window: which names lead to another part of it, which do something instead, and every
//! page of the Windows Settings app. No Win32 here.

/// Never a place to look into, wherever it stands: these do something.
pub fn does_something(label: &str) -> bool {
    const DOES: [&str; 28] = ["delete", "remove", "erase", "reset", "buy", "upgrade", "pay", "subscribe", "new", "create", "add", "invite", "download", "install", "uninstall", "update now", "restart", "shut down", "quit", "exit", "leave", "cancel", "send", "share", "start", "stop", "close", "print"];
    let l = label.trim().to_lowercase();
    let word = |w: &str| l.strip_prefix(w).is_some_and(|rest| !rest.starts_with(|c: char| c.is_alphanumeric() || c == '_'));
    DOES.iter().any(|w| word(w)) || ["log", "sign"].iter().any(|a| ["out", "off", "in", "up"].iter().any(|b| word(&format!("{a}{b}")) || word(&format!("{a} {b}"))))
}

/// A menu item's or button's name as it reads: without the mark of its shortcut letter and the shortcut itself.
pub fn menu_name(raw: &str) -> String {
    raw.split('\t').next().unwrap_or("").replace("&&", "\u{1}").replace('&', "").replace('\u{1}', "&").trim().to_string()
}

/// The command that opens an app's own settings.
pub fn opens_settings(name: &str) -> bool {
    matches!(menu_name(name).to_lowercase().trim_end_matches(['.', '…']).trim(), "settings" | "options" | "preferences")
}

/// A field to look for something in this window, by its name or its programmer's name.
pub fn is_search(name: &str, id: &str) -> bool {
    let n = name.to_lowercase();
    n.split(|c: char| !c.is_alphanumeric()).any(|w| w == "search") || n.starts_with("find a ") || id.to_lowercase().contains("search")
}

/// Web address in three parts: site, page, spot in the page.
pub fn address_parts(url: &str) -> (&str, &str, &str) {
    let (rest, spot) = url.split_once('#').unwrap_or((url, ""));
    let rest = rest.split('?').next().unwrap_or(rest);
    let from = rest.find("://").map_or(0, |i| i + 3);
    let cut = rest[from..].find('/').map_or(rest.len(), |i| from + i);
    (&rest[..cut], &rest[cut..], spot)
}

const SCHEME: &str = "ms-settings:";

/// Only a page of Windows Settings, and nothing that could mean more to the program that opens it.
pub fn is_settings_link(link: &str) -> bool {
    link.strip_prefix(SCHEME).is_some_and(|p| p.len() < 80 && p.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'))
}

/// Pages of Windows Settings (Microsoft's "Launch Windows Settings", current Windows 11 names) with what is on them.
pub const PAGES: &[(&str, &str, &[&str])] = &[
    ("display", "Display", &["Brightness", "Scale", "Display resolution", "Display orientation", "Multiple displays", "HDR"]),
    ("nightlight", "Night light", &["Strength", "Schedule night light"]),
    ("display-advanced", "Advanced display", &["Refresh rate"]),
    ("display-advancedgraphics", "Graphics", &["Graphics performance per app"]),
    ("sound", "Sound", &["Volume", "Output device", "Input device", "Mono audio"]),
    ("apps-volume", "Volume mixer", &["Volume per app"]),
    ("notifications", "Notifications", &["Do not disturb", "Notifications from apps"]),
    ("quiethours", "Focus", &["Focus session"]),
    ("powersleep", "Power & battery", &["Screen and sleep timeouts", "Power mode", "Energy saver"]),
    ("storagesense", "Storage", &["Storage Sense", "Cleanup recommendations"]),
    ("multitasking", "Multitasking", &["Snap windows", "Desktops", "Alt + Tab"]),
    ("activation", "Activation", &["Product key"]),
    ("troubleshoot", "Troubleshoot", &["Other troubleshooters"]),
    ("recovery", "Recovery", &["Advanced startup", "Go back"]),
    ("project", "Projecting to this PC", &[]),
    ("remotedesktop", "Remote Desktop", &[]),
    ("clipboard", "Clipboard", &["Clipboard history", "Clipboard across your devices"]),
    ("about", "About", &["Device specifications", "Windows specifications", "Rename this PC"]),
    ("bluetooth", "Bluetooth", &["Bluetooth on or off"]),
    ("connecteddevices", "Devices", &["Paired devices"]),
    ("printers", "Printers & scanners", &["Default printer"]),
    ("mobile-devices", "Mobile devices", &["Phone Link"]),
    ("camera", "Cameras", &[]),
    ("mousetouchpad", "Mouse", &["Mouse pointer speed", "Primary mouse button", "Lines to scroll at a time"]),
    ("devices-touchpad", "Touchpad", &["Touchpad gestures", "Taps"]),
    ("pen", "Pen & Windows Ink", &["Pen shortcuts"]),
    ("autoplay", "AutoPlay", &[]),
    ("usb", "USB", &["USB notifications"]),
    ("network-status", "Network & internet", &["Network status"]),
    ("network-wifi", "Wi-Fi", &["Wi-Fi on or off"]),
    ("network-wifisettings", "Manage known networks", &[]),
    ("network-ethernet", "Ethernet", &["DNS server assignment", "IP assignment"]),
    ("network-vpn", "VPN", &[]),
    ("network-mobilehotspot", "Mobile hotspot", &[]),
    ("network-airplanemode", "Airplane mode", &[]),
    ("network-proxy", "Proxy", &[]),
    ("network-advancedsettings", "Advanced network settings", &["Network reset"]),
    ("personalization", "Personalization", &["Select a theme"]),
    ("personalization-background", "Background", &["Desktop background"]),
    ("personalization-colors", "Colors", &["Dark mode", "Light mode", "Accent color", "Transparency effects"]),
    ("themes", "Themes", &["Desktop icon settings", "Contrast themes"]),
    ("lockscreen", "Lock screen", &["Lock screen status", "Screen saver"]),
    ("personalization-touchkeyboard", "Text input", &["Touch keyboard"]),
    ("personalization-start", "Start", &["Show recently added apps"]),
    ("taskbar", "Taskbar", &["Taskbar alignment", "Automatically hide the taskbar", "System tray icons"]),
    ("fonts", "Fonts", &[]),
    ("appsfeatures", "Installed apps", &["Uninstall an app"]),
    ("defaultapps", "Default apps", &["Default browser", "Default app for a file type"]),
    ("optionalfeatures", "Optional features", &[]),
    ("startupapps", "Startup apps", &["Apps that start when you sign in"]),
    ("videoplayback", "Video playback", &[]),
    ("yourinfo", "Your info", &["Account picture"]),
    ("emailandaccounts", "Email & accounts", &[]),
    ("signinoptions", "Sign-in options", &["PIN", "Fingerprint", "Password", "Dynamic lock"]),
    ("otherusers", "Other users", &["Family"]),
    ("backup", "Windows Backup", &["Remember my preferences"]),
    ("workplace", "Access work or school", &[]),
    ("dateandtime", "Date & time", &["Time zone", "Set time automatically", "Sync now"]),
    ("regionlanguage", "Language & region", &["Windows display language", "Preferred languages", "Keyboard layout"]),
    ("regionformatting", "Region", &["Country or region", "Regional format", "First day of week"]),
    ("typing", "Typing", &["Autocorrect misspelled words", "Text suggestions"]),
    ("speech", "Speech", &["Microphone setup"]),
    ("gaming-gamebar", "Game Bar", &[]),
    ("gaming-gamedvr", "Captures", &["Record what happened", "Where captures are saved"]),
    ("gaming-gamemode", "Game Mode", &[]),
    ("easeofaccess-display", "Text size", &["Make text bigger"]),
    ("easeofaccess-visualeffects", "Visual effects", &["Animation effects", "Always show scrollbars"]),
    ("easeofaccess-mousepointer", "Mouse pointer and touch", &["Mouse pointer size", "Mouse pointer style"]),
    ("easeofaccess-cursor", "Text cursor", &["Text cursor indicator", "Text cursor thickness"]),
    ("easeofaccess-magnifier", "Magnifier", &["Zoom level"]),
    ("easeofaccess-colorfilter", "Color filters", &["Grayscale"]),
    ("easeofaccess-highcontrast", "Contrast themes", &["High contrast"]),
    ("easeofaccess-narrator", "Narrator", &["Screen reader"]),
    ("easeofaccess-audio", "Accessibility audio", &["Flash my screen during audio notifications"]),
    ("easeofaccess-closedcaptioning", "Captions", &["Live captions", "Caption style"]),
    ("easeofaccess-speechrecognition", "Accessibility speech", &["Voice access", "Voice typing"]),
    ("easeofaccess-keyboard", "Accessibility keyboard", &["Sticky keys", "Filter keys", "On-screen keyboard"]),
    ("easeofaccess-mouse", "Accessibility mouse", &["Mouse keys"]),
    ("privacy-general", "Privacy general", &["Advertising ID", "Personalized ads"]),
    ("privacy-speech", "Online speech recognition", &[]),
    ("privacy-feedback", "Diagnostics & feedback", &["Diagnostic data", "Feedback frequency"]),
    ("privacy-activityhistory", "Activity history", &["Clear history"]),
    ("privacy-location", "Location", &["Location services", "Let apps access your location"]),
    ("privacy-webcam", "Camera permissions", &["Camera access", "Let apps access your camera"]),
    ("privacy-microphone", "Microphone permissions", &["Microphone access", "Let apps access your microphone"]),
    ("search-permissions", "Search permissions", &["SafeSearch", "Search history"]),
    ("windowsdefender", "Windows Security", &["Virus & threat protection", "Firewall"]),
    ("findmydevice", "Find my device", &[]),
    ("deviceencryption", "Device encryption", &["BitLocker"]),
    ("developers", "For developers", &["Developer Mode"]),
    ("windowsupdate", "Windows Update", &["Check for updates", "Pause updates"]),
    ("windowsupdate-history", "Update history", &["Uninstall updates"]),
    ("windowsupdate-options", "Advanced options for updates", &["Active hours", "Get me up to date"]),
    ("windowsupdate-optionalupdates", "Optional updates", &["Driver updates"]),
    ("delivery-optimization", "Delivery Optimization", &["Allow downloads from other PCs"]),
];

pub fn link_of(page: &str) -> String {
    format!("{SCHEME}{page}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_leads_somewhere_and_does_nothing() {
        for l in ["Sign out", "Log in", "Delete all", "Update now", "New tab", "Close", "Uninstall"] {
            assert!(does_something(l), "{l}");
        }
        for l in ["Display", "News", "Starters", "Signature", "Updates", "Address book", "Printers & scanners"] {
            assert!(!does_something(l), "{l}");
        }
    }

    #[test]
    fn names_as_they_read() {
        assert_eq!(menu_name("&Find...\tCtrl+F"), "Find...");
        assert_eq!(menu_name("Drag && drop"), "Drag & drop");
        assert!(opens_settings("&Options...") && opens_settings("Settings") && opens_settings("Preferences…"));
        assert!(!opens_settings("Settings for red") && !opens_settings("Page setup..."));
        assert!(is_search("Search red list", "") && is_search("Find a setting", "") && is_search("", "SearchTextBox") && !is_search("Research", "Name"));
    }

    #[test]
    fn addresses_in_parts() {
        assert_eq!(address_parts("https://red.example/a/b?x=1#top"), ("https://red.example", "/a/b", "top"));
        assert_eq!(address_parts("https://red.example"), ("https://red.example", "", ""));
    }

    #[test]
    fn only_settings_pages_open() {
        assert!(PAGES.iter().all(|(id, name, _)| is_settings_link(&link_of(id)) && !name.is_empty()));
        for bad in ["https://red.example", "ms-settings:display?x=1", "ms-settings:a b", "calc.exe", "ms-settings:..\\x", "MS-SETTINGS:display"] {
            assert!(!is_settings_link(bad), "{bad}");
        }
        let mut ids: Vec<&str> = PAGES.iter().map(|p| p.0).collect();
        let mut names: Vec<&str> = PAGES.iter().map(|p| p.1).collect();
        for list in [&mut ids, &mut names] {
            let n = list.len();
            list.sort_unstable();
            list.dedup();
            assert_eq!(list.len(), n, "a page is there twice");
        }
    }
}
