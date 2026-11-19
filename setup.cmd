@echo off
rem Setup for Windows: checks git and Node.js, installs dependencies,
rem writes .env, builds, runs the doctor and starts lazygit-ui.
setlocal
cd /d "%~dp0"

where git >nul 2>nul
if errorlevel 1 (
  call :offer "Git" "Git.Git"
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 goto neednode
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 goto neednode
goto deps

:neednode
call :offer "Node.js 22 or newer" "OpenJS.NodeJS.LTS"
exit /b 1

:deps
echo == Installing dependencies (npm ci)
call npm ci --no-audit --no-fund
if errorlevel 1 exit /b 1
call npm run --silent setup -- %*
exit /b %errorlevel%

:offer
where winget >nul 2>nul
if errorlevel 1 (
  echo %~1 is missing. Install it, then run setup.cmd again.
  exit /b 1
)
echo %~1 is missing. It can be installed with:
echo     winget install --id %~2 -e --source winget
choice /C YN /N /M "Run this command now? [Y/N] "
if errorlevel 2 (
  echo Install %~1, then run setup.cmd again.
  exit /b 1
)
winget install --id %~2 -e --source winget
if errorlevel 1 exit /b 1
echo Installed. Open a new terminal so PATH is refreshed, then run setup.cmd again.
exit /b 1
