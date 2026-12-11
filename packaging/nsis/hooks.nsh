; Naran NSIS installer hooks for Tauri 2 (bundle.windows.nsis.installerHooks).
;
; THIS FILE MUST STAY "UTF-8 with BOM": NSIS reads BOM-less files as ANSI and breaks the Korean text.
; (Windows PowerShell 5: Get-Content -Encoding UTF8; Set-Content -Encoding UTF8 keeps the BOM.)
;
; Install  : PREINSTALL  Windows 11 check, move a loaded NaranShell.dll aside
;            (Tauri copies the files)
;            POSTINSTALL classic menu (HKCU only, always) -> trust cert only if missing (elevated certutil)
;                        -> Add-AppxPackage (Windows 11 first menu)
;            PREFINISHPAGE adds a page "show Naran in the first context menu" (first install only, D-008)
; Uninstall: page "also remove the certificate" (checkbox, default OFF; skipped for upgrades)
;            PREUNINSTALL remove classic menu keys, unregister package (+ optional cert removal),
;            POSTUNINSTALL clean up (also deletes the classic menu HKCU keys again as a safety net)
; Update (/P /UPDATE) never needs administrator rights: the certificate is already trusted, and the
; classic menu is written to HKCU only.
;
; Classic menu (D-012, "Show more options"): NaranShell.dll is registered in-proc under HKCU, so
; explorer.exe itself (and any app's file dialog) loads it. That is why PREINSTALL/PREUNINSTALL rename
; a locked NaranShell.dll aside; the already loaded copy keeps running until Explorer restarts or the
; user signs out, the new DLL is picked up after that. The classic menu does not need the certificate or
; the package, so it is registered even when the package step fails or the certificate is declined.
;
; Helper script: naran-setup.ps1 (installed next to naran.exe). Log: %LOCALAPPDATA%\Naran\logs\setup.log
;
; Included by Tauri BEFORE its own Vars/pages are declared, so this file must not use $UpdateMode,
; $PassiveMode etc. inside Functions. Macros are fine (they expand later inside the template).

!include LogicLib.nsh
!include nsDialogs.nsh

Var NaranKo          ; 1 = Korean UI language
Var NaranRc          ; exit code of the last helper call
Var NaranTxt         ; text buffers
Var NaranTxt2
Var NaranTmp
Var NaranGuideShow   ; 1 = show the settings guide page
Var NaranGuideCheck  ; checkbox handle
Var NaranCertCheck   ; uninstall: checkbox handle
Var NaranCertRemove  ; uninstall: 1 = remove certificate
Var NaranBuild       ; Windows build number (RtlGetVersion)
Var NaranRuntimeLock ; Exclusive app runtime lock, held only during an in-app update
Var NaranUpg         ; uninstall: 1 = this uninstaller runs as the first half of an upgrade

!define NARAN_PS '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\naran-setup.ps1"'

; ---- language helpers -------------------------------------------------------------------

!macro NARAN_LANG
  System::Call 'kernel32::GetUserDefaultUILanguage() i .s'
  Pop $NaranTmp
  IntOp $NaranTmp $NaranTmp & 0x3FF
  ${If} $NaranTmp = 18          ; LANG_KOREAN
    StrCpy $NaranKo 1
  ${Else}
    StrCpy $NaranKo 0
  ${EndIf}
!macroend

!macro NARAN_TXT _VAR _KO _EN
  ${If} $NaranKo = 1
    StrCpy ${_VAR} "${_KO}"
  ${Else}
    StrCpy ${_VAR} "${_EN}"
  ${EndIf}
!macroend

; Uninstaller: sets $NaranUpg = 1 when this run is the uninstall step of an upgrade/reinstall.
; The installer runs the old "$INSTDIR\uninstall.exe" in place (_?=$INSTDIR), so $EXEDIR == $INSTDIR.
; A normal uninstall copies itself to %TEMP%\~nsuX.tmp first, so $EXEDIR differs. (NSIS strips the
; "_?=" switch from $CMDLINE, so it cannot be detected there.) /UPDATE is the updater's own marker.
!macro NARAN_DETECT_UPGRADE
  StrCpy $NaranUpg 0
  ${If} $EXEDIR == $INSTDIR
    StrCpy $NaranUpg 1
  ${EndIf}
  Push "/UPDATE"
  Call un.NaranCmdHas
  Pop $NaranTmp
  ${If} $NaranTmp = 1
    StrCpy $NaranUpg 1
  ${EndIf}
!macroend

; Returns 1 on the stack if $CMDLINE contains the needle (case-insensitive). Uninstaller only.
Function un.NaranCmdHas
  Exch $R0              ; needle
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  StrLen $R2 $R0
  StrLen $R3 $CMDLINE
  StrCpy $R1 0
  StrCpy $R4 0
  naran_loop:
    IntOp $R5 $R1 + $R2
    IntCmp $R5 $R3 naran_try naran_try naran_done
  naran_try:
    StrCpy $R5 $CMDLINE $R2 $R1
    StrCmp $R5 $R0 naran_found
    IntOp $R1 $R1 + 1
    Goto naran_loop
  naran_found:
    StrCpy $R4 1
  naran_done:
  StrCpy $R0 $R4
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

; ---- install: guide page (D-008) -------------------------------------------------------------

Function NaranGuidePageCreate
  ${If} $NaranGuideShow != 1
    Abort
  ${EndIf}
  !insertmacro NARAN_LANG
  !insertmacro NARAN_TXT $NaranTxt "탐색기 우클릭 메뉴" "Explorer context menu"
  !insertmacro NARAN_TXT $NaranTxt2 "Naran을 우클릭 첫 메뉴에 표시할 수 있습니다." "Naran can appear in the first right-click menu."
  !insertmacro MUI_HEADER_TEXT "$NaranTxt" "$NaranTxt2"

  nsDialogs::Create 1018
  Pop $NaranTmp
  ${If} $NaranTmp == error
    Abort
  ${EndIf}

  !insertmacro NARAN_TXT $NaranTxt "Windows 11은 앱의 우클릭 항목을 기본으로 '앱 확장' 하위 메뉴에 넣습니다. 첫 메뉴에 바로 표시하려면 Windows 설정에서 Naran을 켜야 합니다." "Windows 11 puts an app's right-click items in the 'App extensions' submenu by default. To show Naran in the first menu, turn it on in Windows Settings."
  ${NSD_CreateLabel} 0 0 100% 36u "$NaranTxt"
  Pop $NaranTmp

  !insertmacro NARAN_TXT $NaranTxt "탐색기 우클릭 첫 메뉴에 Naran 표시하기 (권장)" "Show Naran in the first right-click menu (recommended)"
  ${NSD_CreateCheckbox} 0 42u 100% 12u "$NaranTxt"
  Pop $NaranGuideCheck
  ${NSD_Check} $NaranGuideCheck

  !insertmacro NARAN_TXT $NaranTxt "다음을 누르면 Windows 설정이 열립니다.$\r$\n  1. '앱 확장'을 눌러 펼칩니다.$\r$\n  2. Naran을 켭니다.$\r$\n$\r$\n직접 찾기: 시작 → 설정 → 개인 설정 → 상황에 맞는 메뉴" "Windows Settings opens when you click Next.$\r$\n  1. Click 'App extensions' to expand it.$\r$\n  2. Turn Naran on.$\r$\n$\r$\nManual path: Start > Settings > Personalization > Context menu"
  ${NSD_CreateLabel} 12u 60u 95% 60u "$NaranTxt"
  Pop $NaranTmp

  nsDialogs::Show
FunctionEnd

Function NaranGuidePageLeave
  ${NSD_GetState} $NaranGuideCheck $NaranTmp
  ; Remember that the guide was shown: it is offered on the first install only.
  WriteRegDWORD HKCU "Software\Naran\Setup" "SettingsGuideShown" 1
  ${If} $NaranTmp = 1
    ExecShell "open" "ms-settings:personalization-contextmenu"
  ${EndIf}
FunctionEnd

; ---- uninstall: "also remove the certificate" page (default OFF) -----------------------------------
; Shown before the template's confirm page. Not shown for silent/passive/update runs, nor when the
; installer runs this uninstaller as part of an upgrade ($EXEDIR == $INSTDIR, see
; NARAN_DETECT_UPGRADE), so an upgrade can never remove the certificate (Spike 3, finding 2).

Function un.NaranCertPageCreate
  StrCpy $NaranCertRemove 0
  ${If} ${Silent}
    Abort
  ${EndIf}
  !insertmacro NARAN_DETECT_UPGRADE
  ${If} $NaranUpg = 1
    Abort
  ${EndIf}
  Push "/P"
  Call un.NaranCmdHas
  Pop $NaranTmp
  ${If} $NaranTmp = 1
    Abort
  ${EndIf}

  !insertmacro NARAN_LANG
  !insertmacro NARAN_TXT $NaranTxt "Naran 제거 옵션" "Naran uninstall options"
  !insertmacro NARAN_TXT $NaranTxt2 "필요하면 설치 때 등록한 인증서도 지울 수 있습니다." "You can also remove the certificate that was trusted at install time."
  !insertmacro MUI_HEADER_TEXT "$NaranTxt" "$NaranTxt2"

  nsDialogs::Create 1018
  Pop $NaranTmp
  ${If} $NaranTmp == error
    Abort
  ${EndIf}

  !insertmacro NARAN_TXT $NaranTxt "Naran 인증서는 Naran의 우클릭 메뉴를 등록하는 데 필요합니다. 나중에 Naran을 다시 설치할 계획이라면 그대로 두세요." "The Naran certificate is needed to register Naran's right-click menu. Leave it if you plan to reinstall Naran later."
  ${NSD_CreateLabel} 0 0 100% 30u "$NaranTxt"
  Pop $NaranTmp

  !insertmacro NARAN_TXT $NaranTxt "Naran 인증서도 신뢰 목록에서 제거 (관리자 확인이 필요합니다)" "Also remove the Naran certificate from the trusted list (administrator approval required)"
  ${NSD_CreateCheckbox} 0 36u 100% 24u "$NaranTxt"
  Pop $NaranCertCheck
  ; unchecked by default

  nsDialogs::Show
FunctionEnd

Function un.NaranCertPageLeave
  ${NSD_GetState} $NaranCertCheck $NaranCertRemove
FunctionEnd

; ---- hooks ------------------------------------------------------------------------------------------

!macro NSIS_HOOK_PREFINISHPAGE
  Page custom NaranGuidePageCreate NaranGuidePageLeave
!macroend

; Pages declared in the hook file come before the template's uninstall pages.
UninstPage custom un.NaranCertPageCreate un.NaranCertPageLeave

!macro NSIS_HOOK_PREINSTALL
  !insertmacro NARAN_LANG

  ; D-005: Windows 11 (22H2, build 22621) or later only.
  System::Alloc 276
  Pop $NaranTmp
  System::Call '*$NaranTmp(i 276)'
  System::Call 'ntdll::RtlGetVersion(p $NaranTmp)'
  System::Call '*$NaranTmp(i, i, i, i .s)'
  Pop $NaranBuild
  System::Free $NaranTmp
  ${If} $NaranBuild < 22621
    !insertmacro NARAN_TXT $NaranTxt "Naran은 Windows 11 (22H2 이상)에서만 설치할 수 있습니다.$\r$\n현재 Windows 빌드: $NaranBuild" "Naran can only be installed on Windows 11 (22H2 or later).$\r$\nCurrent Windows build: $NaranBuild"
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "$NaranTxt"
    ${EndIf}
    SetErrorLevel 3
    Abort
  ${EndIf}

  ; The updater starts this installer before its own process exits. Wait for its
  ; lock to close, but do not let the template stop a newly started comparison.
  ${If} $UpdateMode = 1
    CreateDirectory "$APPDATA\Naran"
    StrCpy $NaranRc 0
    ${Do}
      ; GENERIC_READ | GENERIC_WRITE, no sharing, OPEN_ALWAYS.
      System::Call 'kernel32::CreateFileW(w "$APPDATA\Naran\running.lock", i 0xC0000000, i 0, p 0, i 4, i 0x80, p 0) p .s'
      Pop $NaranRuntimeLock
      ${If} $NaranRuntimeLock != -1
        ${ExitDo}
      ${EndIf}
      Sleep 100
      IntOp $NaranRc $NaranRc + 1
    ${LoopUntil} $NaranRc >= 30
    ${If} $NaranRuntimeLock == -1
      !insertmacro NARAN_TXT $NaranTxt "업데이트를 계속할 수 없습니다. Naran 창을 모두 닫은 뒤 다시 시도하세요." "The update could not continue. Close all Naran windows and try again."
      MessageBox MB_ICONEXCLAMATION "$NaranTxt" /SD IDOK
      SetErrorLevel 4
      Abort
    ${EndIf}
  ${EndIf}

  ; Explorer runs the shell extension in a COM surrogate (dllhost.exe), and with the classic menu
  ; (D-012) explorer.exe itself loads it in-proc. Either may still have the old DLL loaded.
  ; A loaded DLL cannot be overwritten but it can be renamed. Old copies are removed here.
  Delete "$INSTDIR\NaranShell.dll.*.old"
  ${If} ${FileExists} "$INSTDIR\NaranShell.dll"
    System::Call 'kernel32::GetTickCount() i .s'
    Pop $NaranTmp
    Rename "$INSTDIR\NaranShell.dll" "$INSTDIR\NaranShell.dll.$NaranTmp.old"
    DetailPrint "Moved old shell extension aside: NaranShell.dll.$NaranTmp.old"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro NARAN_LANG
  StrCpy $NaranGuideShow 0

  ; Classic menu first: HKCU only, no certificate, no package, no administrator rights. A failure here
  ; must not stop the package registration below, so it is only reported in the install log.
  !insertmacro NARAN_TXT $NaranTxt "기존 우클릭 메뉴('추가 옵션 표시')에 등록합니다" "Registering the classic context menu ('Show more options')"
  DetailPrint "$NaranTxt"
  nsExec::ExecToLog '${NARAN_PS} classic-register'
  Pop $NaranRc
  ${If} $NaranRc != 0
    !insertmacro NARAN_TXT $NaranTxt "기존 우클릭 메뉴 등록에 실패했습니다 (로그: %LOCALAPPDATA%\Naran\logs\setup.log)" "Registering the classic context menu failed (log: %LOCALAPPDATA%\Naran\logs\setup.log)"
    DetailPrint "$NaranTxt"
  ${EndIf}

  nsExec::ExecToLog '${NARAN_PS} cert-check'
  Pop $NaranRc
  ${If} $NaranRc != 0
    ; Visible on the install page: the user must know the trust list is being changed.
    !insertmacro NARAN_TXT $NaranTxt "Naran 인증서를 신뢰 목록에 등록합니다 (관리자 확인이 필요할 수 있습니다)" "Registering the Naran certificate in the trusted list (administrator approval may be required)"
    DetailPrint "$NaranTxt"
    ExecShellWait "runas" "$SYSDIR\certutil.exe" '-addstore TrustedPeople "$INSTDIR\naran.cer"' SW_HIDE
    nsExec::ExecToLog '${NARAN_PS} cert-check'
    Pop $NaranRc
  ${Else}
    !insertmacro NARAN_TXT $NaranTxt "Naran 인증서가 이미 신뢰 목록에 있습니다" "The Naran certificate is already trusted"
    DetailPrint "$NaranTxt"
  ${EndIf}

  ${If} $NaranRc == 0
    !insertmacro NARAN_TXT $NaranTxt "탐색기 우클릭 메뉴를 등록합니다" "Registering the Explorer context menu"
    DetailPrint "$NaranTxt"
    nsExec::ExecToLog '${NARAN_PS} register'
    Pop $NaranRc
    ${If} $NaranRc != 0
      !insertmacro NARAN_TXT $NaranTxt "탐색기 우클릭 메뉴 등록에 실패했습니다.$\r$\n앱은 그대로 쓸 수 있습니다.$\r$\n로그: %LOCALAPPDATA%\Naran\logs\setup.log" "Registering the Explorer context menu failed.$\r$\nThe app itself still works.$\r$\nLog: %LOCALAPPDATA%\Naran\logs\setup.log"
      MessageBox MB_ICONEXCLAMATION "$NaranTxt" /SD IDOK
    ${Else}
      ; Offer the settings guide on the first interactive install only (D-008), and only on
      ; Windows builds >= 26300, where apps land in the "App extensions" submenu by default.
      ReadRegDWORD $NaranTmp HKCU "Software\Naran\Setup" "SettingsGuideShown"
      ${If} $NaranTmp != 1
      ${AndIf} $NaranBuild >= 26300
      ${AndIf} $UpdateMode <> 1
      ${AndIf} $PassiveMode <> 1
      ${AndIfNot} ${Silent}
        StrCpy $NaranGuideShow 1
      ${EndIf}
    ${EndIf}
  ${Else}
    !insertmacro NARAN_TXT $NaranTxt "인증서를 등록하지 않아 탐색기 우클릭 메뉴를 등록하지 못했습니다.$\r$\n앱은 그대로 쓸 수 있습니다. 설치 프로그램을 다시 실행하면 다시 시도합니다." "The certificate was not registered, so the Explorer context menu was not set up.$\r$\nThe app itself still works. Run the installer again to retry."
    DetailPrint "$NaranTxt"
    MessageBox MB_ICONINFORMATION "$NaranTxt" /SD IDOK
  ${EndIf}
  ${If} $UpdateMode = 1
    ; The template relaunches Naran after this hook returns.
    System::Call 'kernel32::CloseHandle(p $NaranRuntimeLock) i'
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Removes the context menu entries immediately: classic menu (HKCU) first, then the package.
  nsExec::ExecToLog '${NARAN_PS} classic-unregister'
  Pop $NaranRc
  nsExec::ExecToLog '${NARAN_PS} unregister'
  Pop $NaranRc

  !insertmacro NARAN_DETECT_UPGRADE

  ; Optional certificate removal (checkbox, default OFF; never during upgrades).
  ${If} $NaranCertRemove = 1
  ${AndIf} $NaranUpg <> 1
    nsExec::ExecToStack '${NARAN_PS} cert-thumb'
    Pop $NaranRc
    Pop $NaranTmp
    ${If} $NaranRc = 0
      StrCpy $NaranTmp $NaranTmp 40   ; SHA-1 thumbprint = 40 hex chars (drop the line break)
      ExecShellWait "runas" "$SYSDIR\certutil.exe" '-delstore TrustedPeople $NaranTmp' SW_HIDE
    ${EndIf}
  ${EndIf}

  ; If the COM surrogate still holds the DLL, rename it aside under a unique name. A loaded DLL can
  ; be renamed but not deleted. "Delete /REBOOTOK" does not work for a per-user installer (it needs
  ; administrator rights), so this leftover (NaranShell.dll.uninstall.<tick>.old, ~100 KB) stays in
  ; the install folder until the next install removes it (PREINSTALL) or the user deletes it.
  Delete "$INSTDIR\NaranShell.dll.*.old"
  Delete "$INSTDIR\NaranShell.dll"
  ${If} ${FileExists} "$INSTDIR\NaranShell.dll"
    System::Call 'kernel32::GetTickCount() i .s'
    Pop $NaranTmp
    Rename "$INSTDIR\NaranShell.dll" "$INSTDIR\NaranShell.dll.uninstall.$NaranTmp.old"
    DetailPrint "NaranShell.dll is in use; left as NaranShell.dll.uninstall.$NaranTmp.old"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro NARAN_DETECT_UPGRADE
  ${If} $UpdateMode <> 1
  ${AndIf} $NaranUpg <> 1
    ; Real uninstall (not the first half of an upgrade or reinstall).
    ; Safety net for the classic menu keys (normally removed by PREUNINSTALL already). The installer is a
    ; 32-bit process, so select the 64-bit registry view that the 64-bit explorer.exe reads.
    ; The key names below are Naran-only, so deleting them unconditionally is intended. This is only right
    ; for a real uninstall; with two side-by-side installs the other install would lose its keys too
    ; (accepted, side-by-side installs are not supported).
    SetRegView 64
    DeleteRegKey HKCU "Software\Classes\*\shell\NaranCompare"
    DeleteRegKey HKCU "Software\Classes\*\shell\NaranMenu"
    DeleteRegKey HKCU "Software\Classes\Directory\shell\NaranCompare"
    DeleteRegKey HKCU "Software\Classes\Directory\shell\NaranMenu"
    DeleteRegKey HKCU "Software\Classes\CLSID\{8FD5F688-9278-4FEB-93BC-952B72F6EC22}"
    DeleteRegKey HKCU "Software\Classes\CLSID\{F455B408-D37E-42EA-83B8-5287EFD266AD}"
    ; Shell extension state ("selected left") lives in HKCU\Software\Naran\Shell.
    DeleteRegKey HKCU "Software\Naran\Shell"
    SetShellVarContext current
    ; Logs are in %LOCALAPPDATA%\Naran\logs (the install folder is %LOCALAPPDATA%\Naran by default).
    RMDir /r "$LOCALAPPDATA\Naran\logs"
    ; Remove Sparse Package MRT assets staged alongside naran.exe before removing $INSTDIR.
    RMDir /r "$INSTDIR\Assets"
    RMDir "$INSTDIR"
    ${If} $DeleteAppDataCheckboxState = 1
      ; User data (settings) lives in %APPDATA%\Naran, separate from the install folder (CLAUDE.md).
      RMDir /r "$APPDATA\Naran"
      DeleteRegKey HKCU "Software\Naran\Setup"
    ${EndIf}
    DeleteRegKey /ifempty HKCU "Software\Naran"
  ${EndIf}
!macroend
