@echo off
rem Windows wrapper so the tool works as a plain command (cmd / PowerShell). Runs the
rem .mjs on Helm's own Electron as Node (HELM_KNOWLEDGE_NODE), else node on PATH.
setlocal
set ELECTRON_RUN_AS_NODE=1
if defined HELM_KNOWLEDGE_NODE (
  "%HELM_KNOWLEDGE_NODE%" "%~dp0helm-knowledge-mcp.mjs" %*
) else (
  node "%~dp0helm-knowledge-mcp.mjs" %*
)
exit /b %ERRORLEVEL%
