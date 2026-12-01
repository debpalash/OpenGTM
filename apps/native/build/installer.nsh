; Additions to the NSIS installer that electron-builder generates (nsis.include in package.json).

; The published 0.1.20 installer carries Android build output below app.asar.unpacked\node_modules\@capacitor.
; Before the new files are copied, the installer runs the installed version's uninstaller, which renames every
; file into a temporary directory. Some of those names are longer there than Windows accepts, so the old
; uninstaller exits 2 and the upgrade stops. The desktop app never reads these files. Remove them first, only
; from a directory that the registry records as an OpenGTM installation and that holds the app.
!macro removeUnusedMobileFiles ROOT_KEY
  ReadRegStr $0 ${ROOT_KEY} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} $0 != ""
  ${andIf} ${FileExists} "$0\${APP_EXECUTABLE_FILENAME}"
  ${andIf} ${FileExists} "$0\resources\app.asar.unpacked\node_modules\@capacitor\*.*"
    ; The \\?\ prefix also reaches names that are already too long where they are.
    nsExec::Exec '"$SYSDIR\cmd.exe" /D /C rd /s /q "\\?\$0\resources\app.asar.unpacked\node_modules\@capacitor"'
    Pop $1
  ${endIf}
!macroend

!macro customInit
  Push $0
  Push $1
  !insertmacro removeUnusedMobileFiles HKCU
  !insertmacro removeUnusedMobileFiles HKLM
  Pop $1
  Pop $0
!macroend

; electron-builder reports a failed uninstall of the previous version with a message box that has no silent
; default, so `/S` waits for a click that an unattended machine never gets. Exit with code 2 there instead.
!macro reportFailedUninstall
  ${if} ${Errors}
    DetailPrint "Uninstall was not successful. Not able to launch uninstaller!"
  ${elseif} $R0 != 0
    DetailPrint "Uninstall was not successful. Uninstaller error code: $R0."
    SetErrorLevel 2
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    Quit
  ${endIf}
!macroend

!macro customUnInstallCheck
  !insertmacro reportFailedUninstall
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro reportFailedUninstall
!macroend
