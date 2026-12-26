@echo off
rem Windows wrapper so another program can start the computer tool's MCP server (Antigravity CLI, Copilot CLI).
rem Runs the .mjs on Helm's own Electron as Node (HELM_COMPUTER_NODE), else node on PATH.
setlocal
set ELECTRON_RUN_AS_NODE=1
if defined HELM_COMPUTER_NODE (
  "%HELM_COMPUTER_NODE%" "%~dp0helm-computer-mcp.mjs" %*
) else (
  node "%~dp0helm-computer-mcp.mjs" %*
)
exit /b %ERRORLEVEL%
