@echo off
setlocal DisableDelayedExpansion
set "signTool=%ORSUS_DESKTOP_WINDOWS_SIGNTOOL%"
set "certificateFile=%ORSUS_DESKTOP_WINDOWS_CER_FILE%"
set "tokenPin=%ORSUS_DESKTOP_WINDOWS_TOKEN_PIN%"
set "keyContainer=%ORSUS_DESKTOP_WINDOWS_KEY_CONTAINER%"
set "targetFile=%ORSUS_DESKTOP_WINDOWS_SIGN_TARGET%"
set "appendSignature="
if "%ORSUS_DESKTOP_WINDOWS_SIGN_APPEND%"=="1" set "appendSignature=/as"
set "ORSUS_DESKTOP_WINDOWS_SIGNTOOL="
set "ORSUS_DESKTOP_WINDOWS_CER_FILE="
set "ORSUS_DESKTOP_WINDOWS_TOKEN_PIN="
set "ORSUS_DESKTOP_WINDOWS_KEY_CONTAINER="
set "ORSUS_DESKTOP_WINDOWS_SIGN_TARGET="
set "ORSUS_DESKTOP_WINDOWS_SIGN_APPEND="
set "signTool=" & set "certificateFile=" & set "tokenPin=" & set "keyContainer=" & set "targetFile=" & set "appendSignature=" & "%signTool%" sign /v /fd sha256 /f "%certificateFile%" /kc "[{{%tokenPin%}}]=%keyContainer%" /csp "eToken Base Cryptographic Provider" %appendSignature% "%targetFile%"
exit /b %errorlevel%
