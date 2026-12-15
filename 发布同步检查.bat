@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo   鲸喜AI写作 · 发布同步检查
echo   检查三台服务器 + 官网，版本是否和安装包对齐
echo ============================================================
echo.

set PY=
where python >nul 2>nul && set PY=python
if "%PY%"=="" (where py >nul 2>nul && set PY=py)

if "%PY%"=="" (
  echo [错误] 没有找到 Python，无法自动检查。
  echo 请告诉助手，让助手在对话里直接帮你查。
  echo.
  pause
  exit /b 1
)

%PY% scripts\release-sync.py --check-only

echo.
echo 上面每一项都显示 [OK]，才说明网页和安装包已经对齐。
echo 出现 [FAIL] 就不要对外发公告，先让助手补齐。
echo.
pause