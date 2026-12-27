!macro customInstall
  IfFileExists "$APPDATA\${APP_PACKAGE_NAME}\auto-start-preference.json" 0 jarvisAutoStartCreate
  FileOpen $1 "$APPDATA\${APP_PACKAGE_NAME}\auto-start-preference.json" r
  IfErrors jarvisAutoStartCreate
  FileRead $1 $2
  FileClose $1
  StrCpy $3 $2 17
  StrCmp $3 '{"enabled":false}' jarvisAutoStartSkip jarvisAutoStartCreate

  jarvisAutoStartCreate:
  UserInfo::GetName
  Pop $6
  ReadEnvStr $7 "USERDOMAIN"
  StrCmp $6 "" jarvisAutoStartUserUnavailable
  StrCpy $8 "$6"
  StrCmp $7 "" jarvisAutoStartUserReady
  StrCpy $8 "$7\$6"

  jarvisAutoStartUserReady:
  StrCpy $4 "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" --startup"
  StrLen $5 $4
  IntCmp $5 261 jarvisAutoStartRunTaskReady jarvisAutoStartRunTaskReady jarvisAutoStartRunTaskTooLong

  jarvisAutoStartRunTaskReady:
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Create /TN "JarvisAutoStart" /TR "$4" /SC ONLOGON /RU "$8" /RL HIGHEST /F'
  Pop $0
  StrCmp $0 0 jarvisAutoStartCreated
  DetailPrint "Unable to register Jarvis to start at sign-in (schtasks exit code: $0)."
  Goto jarvisAutoStartDone

  jarvisAutoStartUserUnavailable:
  DetailPrint "Unable to register Jarvis to start at sign-in because the current Windows account could not be determined."
  Goto jarvisAutoStartDone

  jarvisAutoStartRunTaskTooLong:
  DetailPrint "Unable to register Jarvis to start at sign-in because the task run command exceeds 261 characters."
  Goto jarvisAutoStartDone

  jarvisAutoStartCreated:
  Goto jarvisAutoStartDone

  jarvisAutoStartSkip:
  DetailPrint "Jarvis auto-start was previously disabled and will remain disabled."

  jarvisAutoStartDone:
!macroend

!macro customUnInstall
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "JarvisAutoStart" /F'
  Pop $0
  StrCmp $0 0 jarvisAutoStartRemoved
  DetailPrint "JarvisAutoStart could not be removed (schtasks exit code: $0)."
  jarvisAutoStartRemoved:
!macroend
