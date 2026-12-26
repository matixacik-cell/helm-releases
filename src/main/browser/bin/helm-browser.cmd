@echo off
rem Windows wrapper so the tool works as a plain command (cmd / PowerShell). Runs Helm's native
rem binary (HELM_TOOLS_BIN) when it is there, else the .mjs on Helm's own Electron as Node
rem (HELM_BROWSER_NODE), else node on PATH. The native binary only gets the commands it knows.
setlocal
set HELM_NATIVE=
if defined HELM_TOOLS_BIN if exist "%HELM_TOOLS_BIN%" for %%c in (navigate open goto snapshot page-text page_text text read click type fill press scroll screenshot console network-errors network_errors wait-for wait_for back forward reload status) do if /i "%~1"=="%%c" set HELM_NATIVE=1
set ELECTRON_RUN_AS_NODE=1
if defined HELM_NATIVE (
  "%HELM_TOOLS_BIN%" browser %*
) else if defined HELM_BROWSER_NODE (
  "%HELM_BROWSER_NODE%" "%~dp0helm-browser.mjs" %*
) else (
  node "%~dp0helm-browser.mjs" %*
)
exit /b %ERRORLEVEL%
