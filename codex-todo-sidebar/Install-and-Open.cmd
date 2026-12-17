@echo off
setlocal
set "TODO_NODE=node.exe"
where.exe node.exe >nul 2>nul
if errorlevel 1 set "TODO_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
"%TODO_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0])>=24?0:1)" >nul 2>nul
if errorlevel 1 (
  echo Node.js 24 or later is required. Install it from nodejs.org and try again.
  pause
  exit /b 1
)
"%TODO_NODE%" "%~dp0scripts\sidebar.mjs" install-and-open
if errorlevel 1 (
  echo Check the message above. Keep one Codex window open, then try again.
  pause
  exit /b 1
)
endlocal
