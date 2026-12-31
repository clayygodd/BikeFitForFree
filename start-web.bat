@echo off
cd /d "%~dp0"
echo Starting BikeFitForFree (Zero-Install Web App) at http://127.0.0.1:8080 ...
start "" http://127.0.0.1:8080
py -m http.server 8080 --bind 127.0.0.1 --directory src
pause
