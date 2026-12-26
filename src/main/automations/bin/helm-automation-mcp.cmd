@echo off
rem Windows wrapper so the tool works as a plain command (cmd / PowerShell). Runs the
rem .mjs on Helm's own Node runner (HELM_AUTOMATION_NODE), else node on PATH.
setlocal
set ELECTRON_RUN_AS_NODE=1
if defined HELM_AUTOMATION_NODE (
  "%HELM_AUTOMATION_NODE%" "%~dp0helm-automation-mcp.mjs" %*
) else (
  node "%~dp0helm-automation-mcp.mjs" %*
)
exit /b %ERRORLEVEL%
