@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\..\..\..\Orsus.exe" --expose-internals "%~dp0..\..\..\app.asar\orsus\node_modules\@moonweaveai\orsus-desktop-host\lib\cli.js" %*
exit /b %errorlevel%
