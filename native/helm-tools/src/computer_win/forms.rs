//! Filling a saved login or the user's details on Windows: src/main/computer/native/forms.swift for UI Automation.
//!
//! The Mac types letter by letter into the app's own keyboard queue. Windows has no such queue: keys go to whatever
//! window is in front at that instant. So the text is handed to the checked field itself (its value), which cannot land
//! anywhere else, and only Return goes through the keyboard. A private batch gives back no diff, no snapshot, no click
//! record and no value.

use super::*;
use crate::win_rules::LoginPlace;

const WRONG_PLACE: &str = "WRONG_PLACE: I couldn’t verify the password field and its destination.";

fn wrong_place<T>() -> R<T> {
    say(WRONG_PLACE)
}

fn program_of(pid: u32) -> Option<String> {
    let id = describe_process(pid).bundle_id;
    (!id.is_empty()).then(|| format!("{id}.exe"))
}

/// The text a private step carries. None: nothing Helm may fill.
fn private_text(a: &Value) -> R<&str> {
    match a["text"].as_str() {
        Some(t) if a["do"].as_str() == Some("type") && !t.is_empty() && !t.chars().any(char::is_control) => {
            if looks_like_card(t) {
                say("CARD_NUMBER")
            } else {
                Ok(t)
            }
        }
        _ => wrong_place(),
    }
}

impl Ui {
    /// Where a field really is, asked upwards from the field: the nearest page (an embedded frame can be another site's),
    /// else its app. Not knowing is never proof of a plain app window.
    fn login_place(&self, field: &IUIAutomationElement, pid: u32) -> R<LoginPlace> {
        let Some((mut cur, a)) = self.fresh(field) else { return wrong_place() };
        let password = is_secure(&a);
        let from_page = |el: &IUIAutomationElement| bstr(unsafe { el.CachedFrameworkId() }).is_some_and(|f| is_web_page(&f));
        let mut page = from_page(&cur);
        for _ in 0..80 {
            let Ok(parent) = (unsafe { self.parents.GetParentElement(&cur) }) else { break };
            let Some((c, a)) = self.fresh(&parent) else { break };
            cur = c;
            if a.role == "AXWebArea" {
                return Ok(LoginPlace { web: true, address: a.address, program: None, password });
            }
            page |= from_page(&cur);
            if !page && matches!(a.role.as_str(), "AXWindow" | "AXDialog") {
                return Ok(LoginPlace { web: false, address: None, program: program_of(pid), password });
            }
        }
        wrong_place()
    }

    /// Some(false): something else has the keyboard. None: no answer yet.
    fn has_keyboard(&self, field: &IUIAutomationElement, pid: u32) -> Option<bool> {
        if foreground_pid() != pid {
            return Some(false);
        }
        let now = unsafe { self.auto.GetFocusedElement() }.ok()?;
        unsafe { self.auto.CompareElements(&now, field) }.ok().map(|same| same.as_bool())
    }

    fn take_keyboard(&self, field: &IUIAutomationElement, pid: u32, job: &Job) -> R<()> {
        activate(pid, job)?;
        let _ = unsafe { field.SetFocus() };
        let end = Instant::now() + Duration::from_millis(500);
        while self.has_keyboard(field, pid) != Some(true) {
            if Instant::now() > end {
                return say("NO_FIELD_FOCUS");
            }
            job.sleep(12.0)?;
        }
        Ok(())
    }

    fn give_value(&self, field: &IUIAutomationElement, text: &str) -> R<IUIAutomationValuePattern> {
        unsafe {
            let value = field.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).map_err(|_| Fail::Say("VALUE_REFUSED".into()))?;
            value.SetValue(&BSTR::from(text)).map_err(|_| Fail::Say("VALUE_REFUSED".into()))?;
            Ok(value)
        }
    }

    /// One password into one checked field, then Return. Nothing about the place may have changed in between.
    pub(super) fn secure_batch(&self, list: &[Value], app: Option<&str>, job: &Job) -> R<Value> {
        let [a] = list else { return wrong_place() };
        let text = private_text(a)?;
        let Some(Ok((field, pid))) = a["id"].as_str().map(|id| self.element(id)) else { return wrong_place() };
        if a["secure"].as_bool() != Some(true) || app != Some(pid.to_string().as_str()) || is_helm(pid) {
            return wrong_place();
        }
        let original = self.login_place(&field, pid)?;
        if !original.takes_password(&a["expect"]) {
            return wrong_place();
        }
        self.take_keyboard(&field, pid, job)?;
        // Coming to the front takes time, and a page can use it to become another one.
        let still = || -> R<()> {
            job.check()?;
            if self.has_keyboard(&field, pid) == Some(false) {
                return say("NO_FIELD_FOCUS");
            }
            if self.login_place(&field, pid)? != original {
                return wrong_place();
            }
            Ok(())
        };
        still()?;
        let value = self.give_value(&field, text)?;
        // A page shows one dot per letter. A plain Windows box refuses to say anything, and that is fine.
        let count = text.chars().count();
        let end = Instant::now() + Duration::from_millis(750);
        loop {
            match unsafe { value.CurrentValue() }.map(|v| v.to_string()) {
                Ok(dots) if dots.chars().count() == count || dots.encode_utf16().count() == text.encode_utf16().count() => break,
                Err(_) if !original.web => break,
                _ if Instant::now() > end => return say("VALUE_PENDING"),
                _ => job.sleep(12.0)?,
            }
        }
        let mut out = json!({"typed": true, "characters": count});
        if a["submit"].as_bool() == Some(true) {
            still()?;
            if self.has_keyboard(&field, pid) != Some(true) {
                self.take_keyboard(&field, pid, job)?;
                still()?;
            }
            press_key(VK_RETURN, &[], Some(pid))?;
            out["submitted"] = json!(true);
        }
        Ok(out)
    }

    /// The user's details, or a username: only into empty, ordinary fields of the page or app that was checked.
    pub(super) fn fill_fields(&self, list: &[Value], form: &Value, app: Option<&str>, job: &Job) -> R<Value> {
        let Some(pid) = app.and_then(|a| a.parse::<u32>().ok()).filter(|p| *p != 0 && !is_helm(*p)) else { return wrong_place() };
        activate(pid, job)?;
        for a in list {
            job.check()?;
            let text = private_text(a)?;
            let Some(Ok((field, owner))) = a["id"].as_str().map(|id| self.element(id)) else { return wrong_place() };
            if owner != pid {
                return wrong_place();
            }
            let Some((_, now)) = self.fresh(&field) else { return say("FIELD_CHANGED") };
            let words: Vec<String> = [label_of(&now), self.field_name(&field, &now)].into_iter().flatten().filter(|w| !w.is_empty()).collect();
            if !now.enabled || is_secure(&now) || !is_field(&now.role) || now.value.as_deref().is_some_and(|v| !v.is_empty()) || a["words"] != json!(words) {
                return say("FIELD_CHANGED");
            }
            if !self.login_place(&field, pid)?.takes_details(form) {
                return wrong_place();
            }
            let value = self.give_value(&field, text)?;
            let end = Instant::now() + Duration::from_millis(750);
            while !unsafe { value.CurrentValue() }.is_ok_and(|v| v.to_string() == text) {
                if Instant::now() > end {
                    return say("VALUE_PENDING");
                }
                job.sleep(12.0)?;
            }
        }
        Ok(json!({"done": list.len()}))
    }

    /// A page field's id in its code, as the Mac reads it. Only the few fields of a form are asked.
    pub(super) fn field_name(&self, el: &IUIAutomationElement, a: &Attrs<El>) -> Option<String> {
        is_field(&a.role).then(|| bstr(unsafe { el.CurrentAutomationId() })).flatten()
    }
}

fn is_field(role: &str) -> bool {
    matches!(role, "AXTextField" | "AXTextArea" | "AXComboBox")
}
