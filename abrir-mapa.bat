@echo off
rem Abre el mapa de rutas en http://localhost:8000
rem Deja abierta la ventana negra del servidor mientras uses el mapa; ciérrala para pararlo.
cd /d "%~dp0web"
set PY=python
where python >nul 2>nul || set PY=py
start "Servidor del mapa - cierra esta ventana para pararlo" %PY% -m http.server 8000
timeout /t 2 /nobreak >nul
start "" http://localhost:8000
