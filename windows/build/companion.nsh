; "Sende Camera" is there right after installing, so browsers that are opened later find it at once.
!macro customInstall
  nsExec::Exec '"$INSTDIR\resources\companion\camera\out\64\feeder.exe" --register "$INSTDIR\resources\companion\camera\out\64\sendecamera.dll" "$INSTDIR\resources\companion\camera\out\32\sendecamera.dll"'
!macroend

; Takes "Sende Camera" out of Windows again.
!macro customUnInstall
  ; It doesn't start with Windows any more. An update keeps the choice.
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Sende"
  ${endIf}
  nsExec::Exec '"$INSTDIR\resources\companion\camera\out\64\feeder.exe" --unregister'
!macroend
