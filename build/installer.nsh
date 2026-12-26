; Additions to electron-builder's NSIS installer (`nsis.include`).
; A new install goes into Programs\Tinihero. An installed copy stays in its folder: the installer reads that from the
; registry first, and scheduled tasks and taskbar pins point there.
; Uninstall: remove the app's automations from Task Scheduler, so no orphan task keeps waking the computer. An
; auto-update also runs the old uninstaller: ${isUpdated} is set then, and the tasks stay.
!if "${PRODUCT_NAME}" == "Tinihero"
  !undef APP_FILENAME
  !define APP_FILENAME "Tinihero"
  ; Versions before the new name used the folder Helm.
  !define TASK_FOLDERS "'Tinihero','Helm'"
!else
  !define TASK_FOLDERS "'${PRODUCT_NAME}'"
!endif
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "foreach ($$f in ${TASK_FOLDERS}) { Get-ScheduledTask -TaskPath ('\' + $$f + '\') -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$$false; try { $$s = New-Object -ComObject Schedule.Service; $$s.Connect(); $$s.GetFolder('\').DeleteFolder($$f, 0) } catch {} }"`
    Pop $0
  ${endIf}
!macroend
