; Spike 3 install hooks, included by Tauri's NSIS template (bundle.windows.nsis.installerHooks).
; build.ps1 copies this file to out\stage\hooks.nsh and replaces __CERT_THUMB__.
;
; Install:   move a loaded shell DLL aside -> files copied by Tauri -> trust cert (UAC only
;            if not trusted yet) -> register sparse package -> offer the settings page (first
;            install only)
; Uninstall: unregister package -> remove files -> optionally remove cert (UAC)

!define NARAN_CERT_THUMB "__CERT_THUMB__"

!macro NARAN_PS ACTION
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\naran-setup.ps1" ${ACTION}'
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Explorer runs the shell extension in a COM surrogate (dllhost.exe) that may still have
  ; the old DLL loaded. A loaded DLL cannot be overwritten, but it can be renamed.
  Push $R9
  Delete "$INSTDIR\NaranShell3.dll.*.old"
  ${If} ${FileExists} "$INSTDIR\NaranShell3.dll"
    System::Call 'kernel32::GetTickCount() i .R9'
    Rename "$INSTDIR\NaranShell3.dll" "$INSTDIR\NaranShell3.dll.$R9.old"
    DetailPrint "Moved old shell extension aside: NaranShell3.dll.$R9.old"
  ${EndIf}
  Pop $R9
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $R8
  !insertmacro NARAN_PS "cert-check"
  Pop $R8
  ${If} $R8 != 0
    DetailPrint "Trusting the Naran certificate (administrator approval required)"
    ExecShellWait "runas" "$SYSDIR\certutil.exe" '-addstore TrustedPeople "$INSTDIR\naran.cer"' SW_HIDE
    !insertmacro NARAN_PS "cert-check"
    Pop $R8
  ${EndIf}

  ${If} $R8 == 0
    DetailPrint "Registering the Explorer context menu"
    !insertmacro NARAN_PS "register"
    Pop $R8
    ${If} $R8 != 0
      MessageBox MB_ICONEXCLAMATION "탐색기 우클릭 메뉴 등록에 실패했습니다.$\n로그: %TEMP%\naran-spike3-setup.log" /SD IDOK
    ${ElseIf} $UpdateMode <> 1
    ${AndIfNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION "탐색기 우클릭 첫 메뉴에 NaranSpike3을 표시할까요?$\n$\n설정 창이 열리면 '앱 확장'을 눌러 펼친 뒤 NaranSpike3을 켜세요.$\n(직접 찾기: 시작 → 설정 → 개인 설정 → 상황에 맞는 메뉴)" IDNO +2
      ExecShell "open" "ms-settings:personalization-contextmenu"
    ${EndIf}
  ${Else}
    MessageBox MB_ICONINFORMATION "인증서를 등록하지 않아 탐색기 우클릭 메뉴를 등록하지 못했습니다.$\n앱은 그대로 쓸 수 있습니다. 다시 설치하면 다시 물어봅니다." /SD IDOK
  ${EndIf}
  Pop $R8
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Push $R8
  !insertmacro NARAN_PS "unregister"
  Pop $R8
  Pop $R8
  ; If the surrogate still holds the DLL, delete it at next sign-in/reboot.
  Delete "$INSTDIR\NaranShell3.dll.*.old"
  Delete "$INSTDIR\NaranShell3.dll"
  ${If} ${FileExists} "$INSTDIR\NaranShell3.dll"
    Delete /REBOOTOK "$INSTDIR\NaranShell3.dll"
    DetailPrint "NaranShell3.dll is in use; it will be removed after restart"
  ${EndIf}
  DeleteRegKey HKCU "Software\Naran\Spike3"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON1 "Naran 인증서도 제거할까요? (관리자 확인이 필요합니다)" /SD IDNO IDNO +2
    ExecShellWait "runas" "$SYSDIR\certutil.exe" '-delstore TrustedPeople ${NARAN_CERT_THUMB}' SW_HIDE
  ${EndIf}
!macroend
