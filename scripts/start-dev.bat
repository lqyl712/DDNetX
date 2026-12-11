@echo off
setlocal
cd /d "%~dp0.."
call corepack npm run dev
