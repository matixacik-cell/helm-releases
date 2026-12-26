@echo off
rem Windows wrapper so the tool works as a plain command (cmd / PowerShell). Runs the
rem .mjs on Helm's own Electron as Node (HELM_BROWSER_NODE), else node on PATH.
setlocal
set ELECTRON_RUN_AS_NODE=1
if defined HELM_BROWSER_NODE (
  "%HELM_BROWSER_NODE%" "%~dp0helm-browser-mcp.mjs" %*
) else (
  node "%~dp0helm-browser-mcp.mjs" %*
)
exit /b %ERRORLEVEL%
