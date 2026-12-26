@echo off
rem Windows wrapper so the tool works as a plain command (cmd / PowerShell). Runs the
rem .mjs on Helm's own Electron as Node (HELM_SITES_NODE), else node on PATH.
setlocal
set ELECTRON_RUN_AS_NODE=1
if defined HELM_SITES_NODE (
  "%HELM_SITES_NODE%" "%~dp0helm-sites-mcp.mjs" %*
) else (
  node "%~dp0helm-sites-mcp.mjs" %*
)
exit /b %ERRORLEVEL%
