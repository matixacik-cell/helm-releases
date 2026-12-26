@echo off
rem Claude Code's headersHelper on Windows: helm-mcp-headers.cmd <Helm's Node runner> <file>. One plain
rem command, so it works whether Claude runs it through cmd or Git Bash.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~1" "%~dp0helm-mcp-headers.mjs" "%~2"
exit /b %ERRORLEVEL%
