; Update in place. If KelvinRGB is running, ask it to quit cleanly (KelvinRGB.exe --quit reaches the running
; copy), so its sensor service hands every fan back to the BIOS before files are replaced. If it is still
; running after 10 s it is force-closed, without /T: the sidecar must outlive it to hand the fans back, and
; either way the installer waits for the sidecar to finish (up to 20 s). If it is not running, nothing is started.
; The extra outer quotes matter: cmd /c drops the first and last quote of a line that starts with one, and without
; them the check always said "not running" (1.2.22 and earlier).
!macro customCheckAppRunning
  StrCpy $R1 0
  nsExec::Exec '"$SYSDIR\cmd.exe" /c ""$SYSDIR\tasklist.exe" /FI "IMAGENAME eq KelvinRGB.exe" /NH | "$SYSDIR\find.exe" /I "KelvinRGB.exe""'
  Pop $R0
  StrCmp $R0 0 0 kelvin_done
  StrCpy $R2 "$INSTDIR\KelvinRGB.exe"
  IfFileExists $R2 +2 0
    StrCpy $R2 "$PROGRAMFILES64\KelvinRGB\KelvinRGB.exe"
  IfFileExists $R2 0 kelvin_wait
    Exec '"$R2" --quit'
  kelvin_wait:
    Sleep 500
    nsExec::Exec '"$SYSDIR\cmd.exe" /c ""$SYSDIR\tasklist.exe" /FI "IMAGENAME eq KelvinRGB.exe" /NH | "$SYSDIR\find.exe" /I "KelvinRGB.exe""'
    Pop $R0
    StrCmp $R0 0 0 kelvin_left
    IntOp $R1 $R1 + 1
    IntCmp $R1 20 0 kelvin_wait
    nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM KelvinRGB.exe'
  kelvin_left:
    StrCpy $R1 0
  kelvin_gone:
    Sleep 500
    nsExec::Exec '"$SYSDIR\cmd.exe" /c ""$SYSDIR\tasklist.exe" /NH | "$SYSDIR\findstr.exe" /B /I "KelvinRGB.exe sidecar.exe""'
    Pop $R0
    StrCmp $R0 0 0 kelvin_done
    IntOp $R1 $R1 + 1
    IntCmp $R1 40 0 kelvin_gone
  kelvin_done:
!macroend

; Uninstall removes the "Start with Windows" logon task KelvinRGB created (main.js TASK). Skipped during an update,
; when the old copy's uninstaller runs before the new one installs, so autostart survives updates.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$SYSDIR\schtasks.exe" /Delete /TN KelvinRGB /F'
  ${endIf}
!macroend
