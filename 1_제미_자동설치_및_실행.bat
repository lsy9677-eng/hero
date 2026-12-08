@echo off
chcp 65001 >nul
title 제미(Gemi) 자동 설치 및 실행
cd /d "%~dp0"

echo ==================================================
echo   제미(Gemi) - Gemini Pro 개인 AI 비서 설치기
echo   제작/문의: sangmin640464@gmail.com
echo ==================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [안내] Node.js가 설치되어 있지 않습니다.
  echo 브라우저에서 Node.js 공식 다운로드 페이지를 엽니다. 설치 후 이 파일을 다시 실행해 주세요.
  start https://nodejs.org/
  pause
  exit /b 1
)

if not exist "%LOCALAPPDATA%\agy\bin\agy.exe" (
  echo [1/3] Antigravity CLI (agy) 설치 중...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://antigravity.google/cli/install.ps1 | iex"
  echo.
  echo [안내] 처음 설치하셨다면 새로 열린 창에서 구글(Gemini Pro) 계정 로그인을 완료해 주세요.
  "%LOCALAPPDATA%\agy\bin\agy.exe" --version >nul 2>&1
) else (
  echo [1/3] Antigravity CLI 확인 완료!
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo [2/3] 제미 실행 패키지 설치 중 (최초 1회, 약 20초 소요)...
  call npm.cmd install --no-audit --no-fund
) else (
  echo [2/3] 실행 패키지 확인 완료!
)

echo [3/3] 제미(Gemi)를 시작합니다! (바탕화면 바로가기 및 Alt+Q 단축키 자동 등록)
set ELECTRON_RUN_AS_NODE=
start "" "node_modules\electron\dist\electron.exe" .
exit /b 0
