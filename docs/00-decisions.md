# 00. 결정 기록 (Decision Log)

확정된 설계 결정을 기록합니다. 결정을 바꿀 때는 기존 항목을 지우지 말고 "대체됨"으로 표시한 뒤 새 항목을 추가합니다.

| ID | 날짜 | 결정 | 상태 |
|---|---|---|---|
| D-001 | 2026-12-09 | 이름: **Naran (나란)**, 저장소 폴더는 소문자 `naran` | 확정 |
| D-002 | 2026-12-09 | 프론트엔드: **React + TypeScript + Vite** | 확정 |
| D-003 | 2026-12-09 | 라이선스: **MIT** | 확정 |
| D-004 | 2026-12-09 | 배포: **GitHub Releases 설치본** (Microsoft Store 사용 안 함) | 확정 |
| D-005 | 2026-12-09 | 최소 지원 OS: **Windows 11 전용** (22H2 이상) | 일부 대체됨 (D-009) |
| D-006 | 2026-12-09 | 설치 방식: **설치 프로그램(setup.exe) + Sparse Package로 패키지 ID 부여** | 확정 (D-004에서 파생) |
| D-007 | 2026-12-09 | 코드 서명: **자체 서명 인증서**, 키는 **GitHub Secrets + 오프라인 백업** | 확정 |
| D-008 | 2026-12-09 | "앱 확장" 첫 메뉴 표시: **자동으로 켜지 않고, 설치 마지막에 물어본 뒤 Windows 설정 페이지를 열어 안내** | 확정 |
| D-009 | 2026-12-09 | Linux·macOS 빌드 지원 시작 (1단계): Windows 11이 주 플랫폼, 나머지는 앱 자체의 빌드·실행만 | 일부 대체됨 (D-010), macOS 파일 관리자 통합은 D-011로 확정, Linux는 결정 대기 |
| D-011 | 2026-12-09 | macOS Finder 통합: **Automator 빠른 동작(Quick Action)**, 앱 설정에서 `~/Library/Services`에 설치 | 확정 |
| D-010 | 2026-12-09 | macOS·Linux 배포(2단계): 같은 GitHub Release에 올리고, 실기기 사전 검증과 Spike 4는 하지 않음, 공증 안 함 | 확정 |

---

## D-002. 프론트엔드: React

- **이유**: 자료와 예제가 가장 많고, CodeMirror 6를 React에서 쓴 사례가 풍부합니다.
- **영향**: 번들 크기가 Svelte보다 조금 큽니다. 설치 크기 목표(20MB)에는 영향이 미미합니다.
- **보조 선택**: 상태 관리는 Zustand, 스타일은 CSS Modules + CSS 변수(디자인 토큰)로 시작합니다.

## D-003. 라이선스: MIT

- **이유**: 가장 단순하고 자유롭습니다. 다른 사람이 가져다 쓰기 쉽고, 나중에 유료판을 따로 만들 여지도 남습니다.
- **영향**: **GPL 코드(WinMerge, Meld, KDiff3 등)는 가져오지 않습니다.** 구조와 동작만 참고합니다.
- 의존성은 MIT / Apache-2.0 / BSD / Zlib 계열만 허용합니다. CI에서 `cargo-deny`와 `license-checker`로 검사합니다.

## D-004. 배포: GitHub Releases 설치본

- **이유**: Store 심사 없이 빠르게 배포하고, 오픈소스 프로젝트와 잘 어울립니다.
- **영향**:
  - Store가 대신 해주던 **코드 서명**과 **자동 업데이트**를 직접 해결해야 합니다 → D-007, [07 문서](07-packaging.md)
  - MSIX 단독 배포 대신 **setup.exe 설치 프로그램**을 주 배포물로 합니다 → D-006
- winget 등록은 서명 문제가 해결된 뒤 선택 사항으로 둡니다.

## D-005. Windows 11 전용

- **이유**: 테스트 범위가 줄고 Mica, 새 우클릭 메뉴, Segoe UI Variable 등 Windows 11 기능을 마음껏 쓸 수 있습니다.
- **최소 버전**: Windows 11 22H2 (빌드 22621). 21H2는 지원이 종료되어 제외합니다.
- **영향**:
  - Windows 10용 기존 메뉴 대응(이전 F4.5)은 제거합니다.
  - 설치 프로그램은 Windows 10에서 실행되면 안내 문구를 띄우고 종료합니다.
  - WebView2는 Windows 11에 기본 포함되어 있으므로 별도 설치 처리가 필요 없습니다.
- **D-009로 일부 대체됨**: "Windows 11 전용"은 더 이상 유지하지 않습니다. 앱 자체는 macOS와 Linux에서도 빌드·실행합니다. 다만 우클릭 메뉴와 설치 방식 등 Windows 11 셸 통합은 여전히 Windows 11 전용이고, 최소 버전(22H2)도 그대로입니다.

## D-006. 설치 방식: setup.exe + Sparse Package

Windows 11 새 우클릭 메뉴에는 **패키지 ID**가 필요합니다. Store나 MSIX 단독 배포를 하지 않으므로, 일반 설치 프로그램에 **Sparse Package(외부 위치 패키지)**를 함께 등록해 패키지 ID를 얻습니다.

```
Naran-Setup-x.y.z.exe  (Tauri NSIS 설치 프로그램)
 ├─ 파일 설치: naran.exe, NaranShell.dll → %LOCALAPPDATA%\Naran
 ├─ Sparse Package 등록: NaranIdentity.msix (파일 없이 매니페스트만 담은 작은 패키지)
 │    → naran.exe와 NaranShell.dll에 패키지 ID 부여
 │    → 매니페스트의 우클릭 메뉴 확장이 Windows 11 새 메뉴에 등록됨
 └─ 삭제 시: Sparse Package 등록 해제 + 파일 삭제
```

- **장점**: 익숙한 setup.exe 경험, Tauri 자동 업데이트(updater 플러그인)를 그대로 사용 가능
- **주의**: Sparse Package도 **사용자 PC가 신뢰하는 인증서로 서명**되어 있어야 등록됩니다 → D-007

## D-007. 코드 서명: 자체 서명 인증서

Store를 쓰지 않으므로 서명을 직접 해결합니다. 인증서를 사지 않고 **자체 서명 인증서**를 만들어 사용합니다.

### 왜 서명이 필요한가

| 대상 | 서명이 없으면 |
|---|---|
| setup.exe | SmartScreen 경고가 뜨지만 "추가 정보 → 실행"으로 넘어갈 수 있음 |
| 우클릭 메뉴용 Sparse Package | **등록 자체가 실패** (넘어갈 방법 없음) → 새 메뉴 불가 |

### 방식

1. 자체 서명 코드 서명 인증서를 한 번 만듭니다 (주체 `CN=Naran`, 유효기간 20년).
2. 모든 배포물(naran.exe, NaranShell.dll, Sparse Package, setup.exe)을 이 인증서로 서명합니다.
3. 설치 프로그램은 **공개 인증서(.cer)**를 사용자 PC의 `LocalMachine\TrustedPeople` 저장소에 등록합니다. 관리자 권한이 필요한 단계는 이것뿐입니다.

### 사용자 경험

| 상황 | SmartScreen | UAC |
|---|---|---|
| 처음 설치 | 뜸 (1회) | 일반 사용자 계정: 관리자 비밀번호 1회. 관리자 계정(UAC 기본값): 확인 창 없음 ([Spike 3](../spikes/03-installer/RESULT.md)) |
| 앱 실행, 우클릭 메뉴 사용 | 안 뜸 | 안 뜸 |
| 자동 업데이트 | 안 뜸 | 안 뜸 (같은 인증서라 재등록 불필요) |
| 직접 받은 새 설치본으로 업그레이드 | 뜸 | 안 뜸 (인증서 제거 체크박스 기본 끔) |
| 삭제 | 안 뜸 | "인증서도 제거"를 체크했을 때만 |

- UAC를 거절하면: 앱은 그대로 설치하고, 우클릭 메뉴는 기존 메뉴("추가 옵션 표시")에만 등록한 뒤 안내합니다. 설정 화면에서 나중에 다시 시도할 수 있습니다.

### 키 관리

| 항목 | 보관 위치 | 공개 여부 |
|---|---|---|
| 개인 키 인증서 (`.pfx`) | GitHub Secret `SIGNING_PFX_BASE64` | 비공개 |
| `.pfx` 비밀번호 | GitHub Secret `SIGNING_PFX_PASSWORD` | 비공개 |
| 공개 인증서 (`.cer`) | 저장소 `packaging/certs/naran.cer`에 커밋, 설치 프로그램에 포함 | 공개 |
| Tauri 업데이트 서명 키 | GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 비공개 |

**반드시 지킬 규칙**

1. **오프라인 백업 필수**: GitHub Secrets는 넣은 뒤 다시 꺼내 볼 수 없습니다(쓰기 전용). 원본 `.pfx`와 비밀번호, Tauri 키를 비밀번호 관리자나 별도 저장 매체에 따로 보관합니다. 잃어버리면 같은 인증서로 서명할 수 없고, 모든 사용자가 다시 UAC를 거쳐야 합니다. Tauri 키를 잃어버리면 기존 사용자의 자동 업데이트가 끊깁니다.
2. **릴리스 작업에서만 사용**: Secret은 GitHub Environment `release`에 묶고, 태그 푸시로 실행되는 릴리스 워크플로에서만 접근합니다.
3. **개인 키는 배포물·저장소에 절대 포함하지 않음**: 빌드 중 임시 파일로 복원하고 서명 직후 삭제합니다. `.gitignore`에 `*.pfx`가 들어 있습니다.
4. **포크 PR 빌드는 서명하지 않음**: GitHub가 포크 PR에는 Secret을 주지 않으므로, PR 빌드는 테스트만 합니다.

### 나중에 바꿀 수 있는 경로

사용자가 늘어 SmartScreen 경고나 UAC가 부담이 되면 **SignPath Foundation**(오픈소스 무료 서명)이나 Azure Trusted Signing으로 바꿉니다. 이때는 인증서 주체가 바뀌므로 Sparse Package의 `Publisher`도 바뀌고, 기존 사용자는 한 번 다시 설치(업데이트)하는 과정이 필요합니다. 설치 프로그램 구조는 그대로 유지됩니다.

## D-008. "앱 확장" 첫 메뉴 표시: 물어보고 설정 페이지를 연다

최신 Windows 11은 패키지 앱의 우클릭 항목을 기본으로 "앱 확장" 하위 메뉴에 묶고, 사용자가 Windows 설정에서 앱별로 첫 메뉴에 올릴 수 있게 합니다 ([Spike 1 결과](../spikes/01-shell-menu/RESULT.md)).

- **자동으로 켜지 않습니다.** 공식 방법이 없고, 확인해 보니 이 설정은 앱이 쓸 수 있는 레지스트리에 있지 않습니다. 내부 저장소를 억지로 바꾸는 방식은 업데이트마다 깨질 수 있고, Windows가 사용자에게 맡긴 선택을 앱이 가로채는 일이기도 합니다.
- **설치 마지막 화면에서 물어봅니다.**
  ```
  ☑ 탐색기 우클릭 첫 메뉴에 Naran 표시하기 (권장)
     설치를 마치면 Windows 설정이 열립니다. "앱 확장"을 펼치고 Naran을 켜 주세요.
  ```
  체크하면 `ms-settings:personalization-contextmenu`를 열고, 짧은 안내 창(스크린샷 포함)을 함께 띄웁니다.
- 페이지가 열릴 때 "앱 확장" 카드는 접혀 있으므로, 안내에 "앱 확장을 눌러 펼친 뒤 Naran 켜기"를 명확히 적습니다. 주소를 열 수 없는 경우를 대비해 직접 찾아가는 경로(시작 → 설정 → 개인 설정 → 상황에 맞는 메뉴)도 함께 적습니다.
- **앱 설정 화면**(탐색기 통합)에도 같은 안내와 "Windows 설정 열기" 버튼을 둡니다.
- 이 설정 페이지가 없는 빌드에서는 안내만 하고 페이지는 열지 않습니다 (빌드별 동작은 추가 확인 필요).

## D-009. Linux·macOS 빌드 지원 시작 (1단계)

D-005를 일부 대체합니다. 지원 범위를 단계로 나누어 넓힙니다.

- **Windows 11은 계속 주 플랫폼**입니다. 우클릭 메뉴, Sparse Package, 설치 프로그램, 자동 업데이트는 지금처럼 Windows 11만 지원합니다 (D-006, D-007, D-008은 그대로).
- **1단계 범위**: macOS와 Linux에서 앱 자체(비교 엔진, UI, CLI)가 빌드되고 실행되게 합니다. CI(`ci.yml`)가 Windows, macOS, Ubuntu 22.04를 모두 검사합니다.
- **기준 환경**: Linux는 Ubuntu 22.04 / Debian 12, x86_64, WebKitGTK 4.1. macOS는 최신 안정 버전.
- **이 결정에 포함하지 않는 것**: 설치 파일, 서명, 업데이트, 파일 관리자 통합. 1단계 결과를 보고 따로 정합니다 (설치 파일·서명·업데이트는 D-010에서 확정).

### 결정 대기

| 항목 | 후보 |
|---|---|
| ~~macOS 파일 관리자 통합~~ | ~~Services / Quick Action~~ → [D-011](#d-011-macos-finder-통합-빠른-동작)에서 빠른 동작으로 확정 |
| Linux 파일 관리자 통합 | Nautilus, Dolphin 확장 |

배포, 서명, 자동 업데이트는 [D-010](#d-010-macoslinux-배포-2단계)에서 확정했습니다.

### 열린 위험 (D-010으로 대체됨)

~~WebKit 성능을 Spike 4로 재측정한다.~~ D-010에서 Spike 4를 하지 않기로 했습니다. 이유는 D-010을 참고합니다.

## D-010. macOS·Linux 배포(2단계)

D-009의 "결정 대기" 중 배포 항목을 확정하고, Spike 4를 취소합니다.

### 같은 Release로 배포하고, 사전 실기기 검증은 하지 않는다

- macOS와 Linux는 Windows와 같은 GitHub Release에 올립니다. 출시 전 실기기 검증은 하지 않고, 문제는 이슈로 제보받아 고칩니다.
- Apple 공증은 하지 않습니다 (Apple Developer ID 없음).
- 처음에는 "미리 보기"로 표시하기로 했으나 2026-12-09에 그 표기를 뺐습니다. 지금은 사용자가 본인뿐이라 macOS·Linux도 지원 플랫폼으로 둡니다.
- **Spike 4(WebKit 성능 측정)는 하지 않습니다.** 측정 결과가 어떻게 나와도 구조(Tauri + CodeMirror, Rust diff)를 바꾸지 않을 것이고, 출시 전에 확인할 Mac·Linux 기기도 없습니다.
- Windows는 탐색기 우클릭 통합까지 지원합니다(macOS·Linux에는 없음). Windows 배포는 바뀌는 것이 없습니다 (D-004, D-006, D-007).

### 배포 설계

Windows와 같은 GitHub Release에 올립니다 (D-004).

| 플랫폼 | 배포물 | 자동 업데이트 |
|---|---|---|
| macOS | Universal `.dmg` 하나, ad-hoc 서명, **공증 안 함** (Apple Developer ID 없음) | `.app.tar.gz` |
| Linux x86_64 (Ubuntu 22.04에서 빌드) | AppImage, `.deb`, `.rpm` | AppImage만. deb/rpm은 앱이 안내 문구와 릴리스 페이지 링크를 보여 줌 |

- **지원 기준**: Ubuntu 22.04 / Debian 12 이상 (WebKitGTK 4.1).
- 서명은 Tauri 업데이트 키만 사용합니다. 코드 서명 인증서는 없습니다.
- macOS는 공증을 하지 않으므로 처음 실행할 때 Gatekeeper 경고가 뜹니다. README에 우회 방법을 안내합니다.

### 여전히 결정 대기

macOS 파일 관리자 통합은 [D-011](#d-011-macos-finder-통합-빠른-동작)에서 확정했습니다. Linux 파일 관리자 통합(3단계)은 D-009의 결정 대기 표를 따릅니다.

## D-011. macOS Finder 통합: 빠른 동작

D-009의 "결정 대기" 중 macOS 파일 관리자 통합을 확정합니다.

- **방식**: Automator **빠른 동작(Quick Action)**을 앱 설정에서 `~/Library/Services`에 설치합니다.
- **이유**: Apple Developer ID가 없습니다. Finder Sync 확장(첫 메뉴에 표시)은 샌드박스 앱 확장이 필요하고, Tauri가 지원하지 않는 별도 번들링과 안정적인 서명이 있어야 합니다. NSServices는 같은 하위 메뉴 위치를 주지만 Objective-C 브리지와 새 crate 등 코드가 더 많이 듭니다.
- **결과**: 메뉴는 우클릭 → **빠른 동작** 아래에 표시됩니다 (Windows의 "앱 확장" 기본 상태와 비슷합니다). 동작 규칙은 [05 문서](05-shell-integration.md#macos-finder-빠른-동작)를 따릅니다.
- **다시 검토할 조건**: Developer ID를 구입하면 Finder Sync를 다시 검토합니다.
- **Linux 파일 관리자 통합**은 계속 결정 대기입니다 (필요할 때 정합니다).

## D-012. 기존 우클릭 메뉴("추가 옵션 표시"): HKCU in-proc CLSID

Windows 11의 첫 메뉴는 Sparse Package의 `IExplorerCommand`로 이미 지원합니다 (D-006). 여기에 **"추가 옵션 표시"(Shift+F10) 기존 메뉴에도** 같은 동적 메뉴를 표시합니다.

- **방식**: `HKCU\Software\Classes\{*, Directory}\shell\{NaranCompare, NaranMenu}`에 `ExplorerCommandHandler`(새 CLSID)와 `MultiSelectModel=Player`를 쓰고, 그 CLSID를 `HKCU\Software\Classes\CLSID\{...}\InprocServer32`(기본값 = 설치 폴더의 `NaranShell.dll`, `ThreadingModel=Apartment`)로 등록합니다. `DllGetClassObject`가 새 CLSID 두 개를 기존 `CompareTwoCommand`, `NaranMenuCommand`에 연결하므로 구현은 하나입니다.
- **고정 CLSID** (패키지용 CLSID처럼 출시 후 절대 바꾸지 않음): `{8FD5F688-9278-4FEB-93BC-952B72F6EC22}` → `CompareTwoCommand`, `{F455B408-D37E-42EA-83B8-5287EFD266AD}` → `NaranMenuCommand`.
- **패키지 CLSID를 재사용할 수 없는 이유**: 패키지 CLSID는 매니페스트의 COM surrogate(dllhost)로만 활성화됩니다. 기존 메뉴 동사의 `ExplorerCommandHandler`에 그 CLSID를 넣어도 표시되지 않는 것을 Windows 11 빌드 26300에서 확인했습니다. 패키지 `IExplorerCommand` 동사 자체도 기존 메뉴에는 나오지 않습니다.
- **이 방식의 장점**: HKCU만 쓰므로 관리자 권한, 인증서, 패키지 ID가 필요 없습니다. 패키지 등록이 실패하거나 인증서를 거절해도 기존 메뉴는 동작합니다. 새 메뉴에서는 HKCU `shell` 동사가 표시되지 않으므로 항목이 중복되지 않습니다.
- **감수하는 비용**: 이 경로에서는 DLL이 **탐색기(explorer.exe) 프로세스 안**과 다른 앱의 파일 열기·저장 대화상자 안에서 실행됩니다 (패키지 경로는 dllhost). 그래서 [05 문서의 안정성 원칙](05-shell-integration.md#안정성-원칙-탐색기를-죽이지-않기)(파일 읽지 않기, 모든 COM 진입점 예외 처리)이 더 중요해집니다. 탐색기가 DLL을 잡고 있으면 덮어쓸 수 없으므로 설치 훅이 이름을 바꿔 치우는 기존 방식으로 처리하고, 새 DLL은 탐색기를 다시 시작하거나 로그오프한 뒤 적용됩니다.
- **검토했지만 쓰지 않은 대안**:
  - 정적 `shell` 동사(`command` 값만 사용): 제목이 고정이라 "왼쪽으로 선택" 같은 동적 제목과 하위 메뉴를 만들 수 없어 품질이 낮아 제외했습니다.
  - 기존 `IContextMenu`: 동작은 확인했지만 두 번째 메뉴 구현을 따로 유지해야 해서 제외했습니다.
- **직접 확인한 결과(빌드 26300, 관리자 권한이 아닌 탐색기)**: 새 CLSID를 `ExplorerCommandHandler`로 쓴 경우 동적 제목과 하위 메뉴가 표시되고 실행도 정상이었습니다. 상세는 [05 문서](05-shell-integration.md#기존-메뉴추가-옵션-표시-등록)를 따릅니다.
