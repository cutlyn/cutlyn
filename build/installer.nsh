; Cutlyn for Windows: voice separation and Whisper captions need the Microsoft Visual C++ runtime (2015-2022, x64).
; Install the bundled copy only if this PC doesn't have it, or has a version older than 14.44.
!macro customInstall
  SetRegView 64
  ClearErrors
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  ReadRegDWORD $1 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Minor"
  ${If} $0 != 1
  ${OrIf} $1 < 44
    DetailPrint "Installing the Microsoft Visual C++ runtime..."
    ExecShellWait "open" "$INSTDIR\resources\bin\vc_redist.x64.exe" "/install /quiet /norestart" SW_HIDE
  ${EndIf}
  SetRegView lastused
!macroend
