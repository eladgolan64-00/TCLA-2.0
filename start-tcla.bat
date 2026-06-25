@echo off
setlocal

:: Project root = folder containing this .bat file
set "ROOT=%~dp0"
set "FRONTEND=%ROOT%frontend"

echo.
echo  Starting TCLA 2.0...
echo  Backend:   %ROOT%
echo  Frontend:  %FRONTEND%
echo.

:: Open backend in its own CMD window
start "TCLA Backend" cmd /k "cd /d "%ROOT%" && title TCLA Backend && echo [TCLA Backend] Starting... && npm run dev"

:: Open frontend in its own CMD window
start "TCLA Frontend" cmd /k "cd /d "%FRONTEND%" && title TCLA Frontend && echo [TCLA Frontend] Starting... && npm run dev"

:: Wait 5 seconds then open browser
timeout /t 5 /nobreak >nul
start "" "http://localhost:5173"

endlocal
