@echo off
rem Windows wrapper so the tool works as a plain command (cmd / PowerShell). Runs the
rem .mjs on Helm's own Electron as Node (HELM_PLAN_NODE), else node on PATH.
setlocal
set ELECTRON_RUN_AS_NODE=1
if defined HELM_PLAN_NODE (
  "%HELM_PLAN_NODE%" "%~dp0helm-plan.mjs" %*
) else (
  node "%~dp0helm-plan.mjs" %*
)
exit /b %ERRORLEVEL%
