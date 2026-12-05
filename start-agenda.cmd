@echo off
setlocal
cd /d "%~dp0"

rem Prefer the Node bundled with DSH; fall back to node on PATH.
set "NODE_BIN=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%NODE_BIN%" goto run

where node >nul 2>nul
if not errorlevel 1 (
  set "NODE_BIN=node"
  goto run
)

echo Node.js not found.
echo Expected: %NODE_BIN%
echo Install Node.js 24+ or edit NODE_BIN in this file.
pause
exit /b 1

:run
"%NODE_BIN%" src\main.ts
if errorlevel 1 pause
