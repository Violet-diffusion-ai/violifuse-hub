; installer.nsh -- Violifuse Hub installer customisation (same pattern as Violineer and VIOLINET OS).
; electron-builder's built-in "is the app running" check can hang a /S silent install on its retry loop.
; Replaced with a silent taskkill of the Hub's own exe. User data (models, pictures, settings) is kept:
; deleteAppDataOnUninstall is false.
!macro customCheckAppRunning
  nsExec::ExecToLog 'taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $0
  Sleep 500
!macroend
