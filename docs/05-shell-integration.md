# 05. 탐색기 우클릭 메뉴 통합 (Shell Integration)

## 목표

Windows 11 탐색기에서 우클릭했을 때 **처음 뜨는 새 메뉴**에 Naran 항목이 바로 보여야 합니다. "추가 옵션 표시"를 눌러야 보이는 기존 메뉴만으로는 부족합니다.

## 배경: Windows 11 메뉴의 두 단계

| 메뉴 | 등록 방법 | Naran 대응 |
|---|---|---|
| 새 메뉴 (첫 화면) | `IExplorerCommand` COM 객체 **+ 패키지 ID** | **필수 (주 경로)** |
| 기존 메뉴 ("추가 옵션 표시") | 레지스트리 `shell` 동사 + `ExplorerCommandHandler`(in-proc CLSID) 또는 `IContextMenu` | **지원 ([D-012](00-decisions.md#d-012-기존-우클릭-메뉴추가-옵션-표시-hkcu-in-proc-clsid)).** 패키지 매니페스트로 등록한 확장은 기존 메뉴에 **표시되지 않으므로** HKCU에 따로 등록 |

레지스트리만으로는 새 메뉴에 절대 올라가지 않습니다. 따라서 Naran은 setup.exe 설치 시 **Sparse Package**를 등록해 패키지 ID를 얻습니다 ([D-006](00-decisions.md#d-006-설치-방식-setupexe--sparse-package), [07 문서](07-packaging.md)).

## 구성 요소

```
shell/NaranShell/
 ├─ NaranShell.dll        IExplorerCommand 구현 (C++/WinRT)
 │   ├─ NaranCompareCommand      최상위 "Naran으로 비교" 항목 (하위 메뉴 보유)
 │   ├─ SelectLeftCommand        "왼쪽으로 선택"
 │   ├─ CompareWithLeftCommand   "'파일명'과 비교"
 │   ├─ CompareSelectedCommand   "선택한 2개 비교"
 │   └─ MergeThreeCommand        "3-way 병합" (P1)
 └─ (AppxManifest.xml에서 등록)
```

## 검증 결과 (Spike 1)

[spikes/01-shell-menu/RESULT.md](../spikes/01-shell-menu/RESULT.md)에서 이 설계대로 동작하는 것을 확인했습니다.

- 구현은 C++/WinRT 대신 Windows SDK에 기본 포함된 **WRL**로 충분했습니다 (외부 의존성 없음).
- **최신 Windows 11(빌드 26300)은 패키지 앱의 우클릭 항목을 기본으로 "앱 확장" 하위 메뉴 안에 묶어서 보여줍니다.**
  - Windows 설정의 "앱 확장" 페이지에서 앱별 스위치를 켜면 첫 메뉴에 바로 표시됩니다 (기본값은 꺼짐).
  - 이 설정은 앱이 쓸 수 있는 레지스트리에 없어서 **자동으로 켤 수 없습니다** (검증함). Naran도 대신 바꾸지 않습니다.
  - 설치 마지막 화면에서 물어보고, 원하면 `ms-settings:personalization-contextmenu`(개인 설정 > 상황에 맞는 메뉴)를 열어 안내합니다. 앱 설정 화면에도 같은 버튼을 둡니다. → [D-008](00-decisions.md#d-008-앱-확장-첫-메뉴-표시-물어보고-설정-페이지를-연다)
  - 아래 표의 메뉴는 기본 상태에서는 `앱 확장 ▸` 안에, 스위치를 켜면 첫 메뉴에 표시됩니다.

## 기존 메뉴("추가 옵션 표시") 등록

[D-012](00-decisions.md#d-012-기존-우클릭-메뉴추가-옵션-표시-hkcu-in-proc-clsid)에 따라 같은 `NaranShell.dll`을 HKCU에 한 번 더 등록합니다. 설치·업데이트 때 `naran-setup.ps1 classic-register`가 쓰고, 제거 때 `classic-unregister`가 지웁니다 (관리자 권한 불필요, 인증서·패키지와 무관).

| 키 | 값 |
|---|---|
| `HKCU\Software\Classes\*\shell\NaranCompare`, `...\Directory\shell\NaranCompare` | `ExplorerCommandHandler` = `{8FD5F688-9278-4FEB-93BC-952B72F6EC22}`, `MultiSelectModel` = `Player` |
| `HKCU\Software\Classes\*\shell\NaranMenu`, `...\Directory\shell\NaranMenu` | `ExplorerCommandHandler` = `{F455B408-D37E-42EA-83B8-5287EFD266AD}`, `MultiSelectModel` = `Player` |
| `HKCU\Software\Classes\CLSID\{위 CLSID}\InprocServer32` | 기본값 = `NaranShell.dll` 전체 경로, `ThreadingModel` = `Apartment` |

- `DllGetClassObject`가 `{8FD5F688-...}`는 `CompareTwoCommand`로, `{F455B408-...}`는 `NaranMenuCommand`로 연결합니다. 패키지 CLSID(`AD28503F-...`, `10EBCFCB-...`)는 그대로입니다. 두 벌 모두 절대 바꾸지 않습니다.
- 이 경로의 DLL은 **탐색기 프로세스 안에서(in-proc)** 실행됩니다. 아래 안정성 원칙이 그대로, 더 엄격하게 적용됩니다.
- 설치 프로그램은 32비트 프로세스이므로 스크립트는 항상 **64비트 레지스트리 뷰**(`RegistryView.Registry64`)에 씁니다. 64비트 탐색기는 `Wow6432Node`를 읽지 않습니다.
- 새 메뉴(첫 화면)에서는 HKCU `shell` 동사가 표시되지 않으므로 항목이 중복되지 않습니다.

### 검증 결과 (Windows 11 빌드 26300, 관리자 권한이 아닌 탐색기)

| 시도 | 결과 |
|---|---|
| 패키지 `IExplorerCommand` 동사 | 기존 메뉴에 **안 보임** |
| HKCU `shell` 동사 + `ExplorerCommandHandler` = 패키지 CLSID | **안 보임** (기존 메뉴는 패키지 dllhost 클래스를 쓰지 않음) |
| HKCU `shell` 동사 + `ExplorerCommandHandler` = 새 in-proc CLSID (`InprocServer32`) | **표시됨.** 동적 제목과 하위 메뉴 정상, 실행 시 `naran.exe`가 올바르게 시작 |

### 문제 해결

- **탐색기가 관리자 권한으로 실행 중이면 메뉴가 안 보입니다.** 상승된 `explorer.exe`는 HKCU의 COM 등록을 무시합니다 (테스트 중 확인). 일반 권한 탐색기에서 확인합니다.
- 업데이트 직후 이전 메뉴가 보이면 탐색기가 이전 DLL을 잡고 있는 것입니다. 탐색기를 다시 시작하거나 로그오프합니다.
- **v1.3.2 이하에서 앱 안 업데이트를 한 뒤 기존 메뉴가 안 보이면** 설치 프로그램을 한 번 직접 실행합니다. v1.3.2 이하의 `naran.exe`는 레지스트리 쓰기 가상화가 꺼져 있지 않아(v1.3.3, PR #50에서 추가), 업데이트가 띄운 설치 프로그램의 PowerShell이 HKCU 키를 패키지의 가상화된 hive에 쓸 수 있고 탐색기는 그것을 보지 못합니다. 앱 쪽 자동 복구 코드는 두지 않습니다. 등록 여부는 64비트 `reg`로 확인합니다.
  ```
  reg query "HKCU\Software\Classes\CLSID\{8FD5F688-9278-4FEB-93BC-952B72F6EC22}\InprocServer32"
  ```
  키가 없거나 경로가 설치 폴더의 `NaranShell.dll`이 아니면 등록되지 않은 것입니다.
- **알려진 위험 (미검증): 32비트 앱의 파일 대화상자.** `*\shell` 동사 키는 32비트 프로세스와 공유되지만 CLSID는 64비트 뷰에만 등록하고 DLL도 x64라서, 32비트 앱의 대화상자는 핸들러를 만들 수 없습니다. 항목이 조용히 빠지는 것은 예상된 동작입니다. 동사 이름(`NaranCompare` 등)이 그대로 보이는 경우가 있다면 알려진 문제이며 나중에 고칩니다. 코드는 바꾸지 않았습니다.
- 로그: `%LOCALAPPDATA%\Naran\logs\setup.log`(등록), `shell.log`(메뉴 동작).

## 메뉴 동작 규칙

| 선택 상태 | 표시되는 메뉴 |
|---|---|
| 1개 선택, 저장된 왼쪽 없음 | **Naran** ▸ 왼쪽으로 선택 |
| 1개 선택, 저장된 왼쪽 있음 (같은 종류: 파일↔파일, 폴더↔폴더) | **Naran** ▸ 'report_v1.txt'와 비교 / 왼쪽으로 다시 선택 / 선택 지우기 |
| 2개 선택 (같은 종류) | **Naran으로 비교** (하위 메뉴 없이 바로 실행) |
| 3개 선택 (파일) | **Naran** ▸ 3-way 병합… (P1) |
| 파일 + 폴더 혼합, 4개 이상 | 표시하지 않음 (`ECS_HIDDEN`) |

- 메뉴 문구는 `IExplorerCommand::GetTitle`에서 동적으로 만듭니다.
- 표시 여부는 `IExplorerCommand::GetState`에서 결정합니다.
- 하위 메뉴는 `ECF_HASSUBCOMMANDS` + `IEnumExplorerCommand`로 구현합니다.
- 아이콘은 `GetIcon`에서 exe 내 아이콘 리소스 경로를 반환합니다.

## 왼쪽 선택 상태 저장

**배경**: Sparse Package는 기본적으로 `%APPDATA%`와 `HKCU` 쓰기를 가상화(`LocalCache\Roaming\Naran`)합니다. 직접 실행한 Naran과 탐색기 우클릭으로 실행한 Naran이 서로 다른 `settings.json`을 보지 않도록 `packaging/msix/AppxManifest.xml`에서 `unvirtualizedResources`와 `desktop6:FileSystemWriteVirtualization=disabled` · `desktop6:RegistryWriteVirtualization=disabled`로 쓰기 가상화를 끕니다. 또한 구버전에서 가상화 경로에 남아 있는 `settings.json`·`recent.json`·`window-state.json`은 시작 시 `%APPDATA%\Naran`으로 1회 자동 이관합니다. 다만 셸 확장은 탐색기 프로세스 안에서 돌기 때문에, 왼쪽 선택 상태는 앱과 공유하기보다 셸 확장이 독립적으로 관리하는 편이 단순하고 안전합니다.

**결정**: "왼쪽 선택" 상태는 **셸 확장이 혼자 쓰고 혼자 읽습니다.** 앱에는 최종 실행 시 경로 2개를 인자로만 넘깁니다.

- 저장 위치: `HKCU\Software\Naran\Shell` → `PendingLeft` (REG_SZ), `PendingLeftTime` (만료 판정용)
- 만료: 저장 후 24시간이 지나면 무시
- 비교를 실행하면 상태를 비움

> 구현 단계에서 탐색기 내 패키지 DLL의 레지스트리 접근이 실제로 가상화되지 않는지 검증이 필요합니다. 문제가 있으면 `%APPDATA%\Naran\shell-state.json`(셸 확장 전용)으로 대체합니다.

## 앱 실행 규약

셸 확장은 `naran.exe`를 다음 형식으로 실행합니다.

```
naran.exe compare "<왼쪽 경로>" "<오른쪽 경로>"
naran.exe merge   "<base>" "<local>" "<remote>"      (P1)
```

- exe 위치: 셸 확장 DLL과 같은 패키지 폴더에서 찾음 (`GetModuleFileName` 기준 상대 경로)
- 실행: `ShellExecuteEx` 또는 `CreateProcess`. 실패하면 조용히 무시하고 탐색기에는 영향을 주지 않음

## 안정성 원칙 (탐색기를 죽이지 않기)

1. 셸 확장 안에서는 **파일을 읽지 않습니다** (경로 문자열만 다룸). 기존 메뉴 경로에서는 DLL이 explorer.exe와 다른 앱의 파일 대화상자 안에서 실행되므로 특히 중요합니다
2. 모든 COM 메서드는 `try/catch`로 감싸고, 예외를 밖으로 던지지 않음
3. 네트워크 경로나 느린 드라이브에 대해 속성 조회를 최소화합니다 (파일/폴더 구분만)
4. 외부 의존성 없이 C++/WinRT와 Win32만 사용
5. 디버그 빌드에서는 `OutputDebugString`으로 로그 출력

## 매니페스트 등록 (초안, Sparse Package 매니페스트에 포함)

```xml
<Extensions>
  <desktop4:Extension Category="windows.fileExplorerContextMenus">
    <desktop4:FileExplorerContextMenus>
      <desktop5:ItemType Type="*">
        <desktop5:Verb Id="NaranCompare" Clsid="{GUID-TBD}" />
      </desktop5:ItemType>
      <desktop5:ItemType Type="Directory">
        <desktop5:Verb Id="NaranCompareDir" Clsid="{GUID-TBD}" />
      </desktop5:ItemType>
    </desktop4:FileExplorerContextMenus>
  </desktop4:Extension>

  <com:Extension Category="windows.comServer">
    <com:ComServer>
      <com:SurrogateServer DisplayName="Naran Shell Extension">
        <com:Class Id="{GUID-TBD}" Path="NaranShell.dll" ThreadingModel="STA" />
      </com:SurrogateServer>
    </com:ComServer>
  </com:Extension>
</Extensions>
```

CLSID는 구현 단계에서 생성해 고정하고, 이후에는 절대 바꾸지 않습니다.

## 포터블 버전

- 포터블 ZIP은 Sparse Package를 등록하지 않으므로 새 메뉴에 나오지 않습니다.
- 설정에서 "기존 메뉴에 등록" 버튼을 제공해 위의 [기존 메뉴 등록](#기존-메뉴추가-옵션-표시-등록)과 같은 HKCU 키를 쓰는 것을 검토합니다 (관리자 권한 불필요, "추가 옵션 표시" 안에만 표시). `InprocServer32`는 포터블 폴더의 `NaranShell.dll`을 가리키므로 폴더를 옮기면 다시 등록해야 합니다.

## macOS: Finder 빠른 동작

[D-011](00-decisions.md#d-011-macos-finder-통합-빠른-동작)에 따라 Automator **빠른 동작(Quick Action)**으로 통합합니다. 위의 Windows 구성(Sparse Package, `IExplorerCommand`)과는 무관합니다.

### 메뉴

- 우클릭 → **빠른 동작** → **Naran으로 비교** (영어: **Compare with Naran**). 첫 메뉴에는 나오지 않습니다.
- 빠른 동작의 이름은 고정이라 Windows의 `IExplorerCommand`처럼 상황에 따라 바꿀 수 없습니다. 항목은 하나뿐입니다.

### 동작 규칙

| 선택 | 동작 |
|---|---|
| 같은 종류(파일끼리 또는 폴더끼리) 2개 | 바로 비교 |
| 1개 | 왼쪽으로 기억하고 알림 표시. 같은 종류의 다른 항목에서 다시 실행하면 비교 |
| 종류가 다른 2개 | 비교하지 않음 |

- 상태는 `~/Library/Application Support/Naran/finder-left.json`에 저장합니다. 24시간이 지나면 만료되고, 비교하면 지웁니다 (Windows와 같은 규칙).
- 워크플로는 `<Naran 실행 파일> --finder <경로...>`를 실행합니다. 실행 파일 경로는 설치할 때 기록합니다.

### 설치와 제거

- 앱의 **설정 → Finder 통합**에서 설치하고 제거합니다. 설치하면 `~/Library/Services`에 워크플로를 만듭니다. 관리자 권한은 필요 없습니다.
- 앱을 다른 위치로 옮기면 경로가 어긋나므로 다시 설치합니다.

### 메뉴가 보이지 않을 때

- 시스템 설정 → 개인정보 보호 및 보안 → 확장 프로그램 → Finder에서 Naran 항목을 켭니다.
- 또는 시스템 설정 → 키보드 → 키보드 단축키 → 서비스에서 켭니다.

## 참고 자료

- Microsoft Docs: *Integrate a packaged desktop app with File Explorer*
- Microsoft Docs: *Grant package identity by packaging with external location* (Sparse Package)
- PowerToys의 `PowerRename`, `ImageResizer` 셸 확장 구현 (MIT 라이선스, 구조 참고용)
