@echo off
rem Windows wrapper so the tool works as a plain command (cmd / PowerShell). Runs Helm's native
rem binary (HELM_TOOLS_BIN) when it is there, else the .mjs on Helm's own Electron as Node
rem (HELM_KNOWLEDGE_NODE), else node on PATH.
setlocal
set HELM_NATIVE=
if defined HELM_TOOLS_BIN if exist "%HELM_TOOLS_BIN%" set HELM_NATIVE=1
set ELECTRON_RUN_AS_NODE=1
if defined HELM_NATIVE (
  "%HELM_TOOLS_BIN%" knowledge %*
) else if defined HELM_KNOWLEDGE_NODE (
  "%HELM_KNOWLEDGE_NODE%" "%~dp0helm-knowledge.mjs" %*
) else (
  node "%~dp0helm-knowledge.mjs" %*
)
exit /b %ERRORLEVEL%
