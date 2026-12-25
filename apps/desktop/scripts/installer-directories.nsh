!include "LogicLib.nsh"

Var orsusFinalDirectory
Var orsusNewDirectory
Var orsusOldDirectory
Var orsusOldMoved
Var orsusNewMoved
Var orsusDirectoryError
Var orsusDirectorySource
Var orsusDirectoryDestination
Var orsusRestoreError
Var orsusDirectoryLogDirectory
Var orsusRecoveryStopped

; MoveFileEx preserves the destination and exposes the Windows error before rollback changes it.
; Open files inside a directory can make its rename return access denied (5).
!macro orsusDirectoryOperation SOURCE DESTINATION RESULT PHASE
  Push $0
  Push $1
  Push $2
  StrCpy $0 0
  ${Do}
    ${If} "${DESTINATION}" == ""
      System::Call 'kernel32::RemoveDirectoryW(w "${SOURCE}") i.r1 ?e'
    ${Else}
      System::Call 'kernel32::MoveFileExW(w "${SOURCE}", w "${DESTINATION}", i 0) i.r1 ?e'
    ${EndIf}
    Pop ${RESULT}
    ${If} "${DESTINATION}" == ""
      ${If} ${RESULT} == 2
      ${OrIf} ${RESULT} == 3
        StrCpy $1 1
      ${EndIf}
    ${EndIf}
    ${If} $1 != 0
      StrCpy ${RESULT} 0
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $2 "$PLUGINSDIR\directory-operations.log" a
    ${IfNot} ${Errors}
      FileSeek $2 0 END
      FileWrite $2 "${PHASE}: Windows error: ${RESULT}$\r$\n"
      FileClose $2
    ${EndIf}
    ${If} ${RESULT} != 5
    ${AndIf} ${RESULT} != 32
    ${AndIf} ${RESULT} != 33
      ${ExitDo}
    ${EndIf}
    IntOp $0 $0 + 1
    ${If} $0 >= 10
      ${ExitDo}
    ${EndIf}
    IntOp $1 $0 * 250
    Sleep $1
  ${Loop}
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro orsusReportDirectoryFailure
  ${If} $orsusRestoreError != 0
    StrCpy $orsusRecoveryStopped "1"
  ${EndIf}
  !ifmacrodef customInstallerDirectoryFailed
    !insertmacro customInstallerDirectoryFailed
  !else
    DetailPrint "Directory operation failed ($orsusDirectoryError): $orsusDirectorySource -> $orsusDirectoryDestination; restore error: $orsusRestoreError"
  !endif
!macroend

!macro orsusExtractPayload FILE
  !ifmacrodef customInstallerExtract
    !insertmacro customInstallerExtract "${FILE}"
  !else
    nsExec::ExecToStack '"$PLUGINSDIR\orsus-7za.exe" x -y -bd -bb0 "-o$INSTDIR" "${FILE}"'
    Pop $R0
    Pop $R1
  !endif
  ${If} $R0 != 0
    DetailPrint $R1
    Call orsusRollbackDirectories
    !ifmacrodef customInstallerExtractFailed
      !insertmacro customInstallerExtractFailed "${FILE}"
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
    !endif
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro orsusStageApplication
  !ifdef ORSUS_INSTALLER_LOG_DIR
    ; electron-builder defines the cache name after including our function bodies, before this section expands.
    StrCpy $orsusDirectoryLogDirectory "${ORSUS_INSTALLER_LOG_DIR}"
  !endif
  StrCpy $orsusFinalDirectory $INSTDIR
  System::Call 'ole32::CoCreateGuid(g .r0) i .r1'
  ${If} $1 != 0
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $orsusNewDirectory "$INSTDIR.new-$0"
  StrCpy $orsusOldDirectory "$INSTDIR.old-$0"
  StrCpy $orsusOldMoved ""
  StrCpy $orsusNewMoved ""
  StrCpy $orsusDirectoryError 0
  StrCpy $orsusRestoreError 0
  StrCpy $orsusRecoveryStopped ""
  ClearErrors
  CreateDirectory $orsusNewDirectory
  ${If} ${Errors}
    SetErrorLevel 2
    Quit
  ${EndIf}
  File /oname=$PLUGINSDIR\orsus-7za.exe "${ORSUS_SEVENZIP_PATH}"
  StrCpy $INSTDIR $orsusNewDirectory
  SetOutPath $INSTDIR
  !insertmacro installApplicationFiles
  !ifdef ORSUS_SEVENZIP_LICENSE_DIR
    File /oname=7zip-installer-LICENSE.txt "${ORSUS_SEVENZIP_LICENSE_DIR}\LICENSE.txt"
    File /oname=7zip-installer-COPYING.txt "${ORSUS_SEVENZIP_LICENSE_DIR}\COPYING"
  !endif
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif
  StrCpy $INSTDIR $orsusFinalDirectory
  SetOutPath $PLUGINSDIR
!macroend

Function .onGUIEnd
  Call orsusCleanupDirectories
FunctionEnd

Function orsusCleanupDirectories
  ${If} $orsusRecoveryStopped == "1"
    Return
  ${EndIf}
  ${If} $orsusFinalDirectory != ""
    Call orsusRollbackDirectories
  ${EndIf}
FunctionEnd

; Only directories created or renamed by this installer are removed during rollback.
Function orsusRollbackDirectories
  SetOutPath $PLUGINSDIR
  ${If} $orsusNewMoved == "1"
    RMDir /r "\\?\$orsusFinalDirectory"
    StrCpy $orsusNewMoved ""
  ${EndIf}
  ${If} $orsusOldMoved == "1"
    !insertmacro orsusDirectoryOperation "$orsusOldDirectory" "$orsusFinalDirectory" $orsusRestoreError "restore"
    ${If} $orsusRestoreError != 0
      ; Leave the complete backup in place if another process prevents restoration.
      DetailPrint $orsusOldDirectory
      RMDir /r "\\?\$orsusNewDirectory"
      Return
    ${EndIf}
    StrCpy $orsusOldMoved ""
  ${EndIf}
  ${If} $orsusNewDirectory != ""
    RMDir /r "\\?\$orsusNewDirectory"
  ${EndIf}
  StrCpy $INSTDIR $orsusFinalDirectory
FunctionEnd

Function orsusPromoteDirectories
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 2
  !endif
  ; SetOutPath opens a directory handle; release it before either rename.
  SetOutPath $PLUGINSDIR
  ClearErrors
  ${If} ${FileExists} "$orsusFinalDirectory\*.*"
    StrCpy $orsusDirectorySource $orsusFinalDirectory
    StrCpy $orsusDirectoryDestination $orsusOldDirectory
    !insertmacro orsusDirectoryOperation "$orsusDirectorySource" "$orsusDirectoryDestination" $orsusDirectoryError "backup"
    ${If} $orsusDirectoryError != 0
      Call orsusRollbackDirectories
      !insertmacro orsusReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
    StrCpy $orsusOldMoved "1"
  ${Else}
    ; NSIS can create the destination before the install section starts.
    StrCpy $orsusDirectorySource $orsusFinalDirectory
    StrCpy $orsusDirectoryDestination ""
    !insertmacro orsusDirectoryOperation "$orsusDirectorySource" "" $orsusDirectoryError "remove-empty"
    ${If} $orsusDirectoryError != 0
      Call orsusRollbackDirectories
      !insertmacro orsusReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
  ${EndIf}
  ClearErrors
  StrCpy $orsusDirectorySource $orsusNewDirectory
  StrCpy $orsusDirectoryDestination $orsusFinalDirectory
  !insertmacro orsusDirectoryOperation "$orsusDirectorySource" "$orsusDirectoryDestination" $orsusDirectoryError "promote"
  ${If} $orsusDirectoryError != 0
    Call orsusRollbackDirectories
    !insertmacro orsusReportDirectoryFailure
    SetErrors
    Return
  ${EndIf}
  StrCpy $orsusNewMoved "1"
  SetOutPath $orsusFinalDirectory
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 3
  !endif
  ClearErrors
FunctionEnd

!macro orsusFinishDirectories
  StrCpy $orsusNewMoved ""
  ${If} $orsusOldMoved == "1"
    RMDir /r "\\?\$orsusOldDirectory"
    StrCpy $orsusOldMoved ""
  ${EndIf}
!macroend
