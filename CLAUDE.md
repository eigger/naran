# CLAUDE.md

Naran(나란): "GitHub처럼 보이고, Beyond Compare처럼 일하는" Windows 11 전용 파일·폴더 비교 도구.
사용자와의 대화, 문서, 커밋 메시지 본문은 **한국어**로 씁니다. 코드 식별자와 코드 주석은 영어.

## 시작 전에 읽을 것

1. `docs/00-decisions.md`: 확정된 결정 (D-001 ~ D-012). 여기 있는 결정은 다시 논의하지 않습니다.
2. `docs/08-roadmap.md`: 초기 베타 준비 상태와 이후 할 일
3. 작업 영역에 맞는 문서: 아키텍처 `03`, UI `04`, 우클릭 메뉴 `05`, 비교 엔진 `06`, 설치·배포 `07`
4. `spikes/*/RESULT.md`: 기술 검증 결과. 아래 "검증에서 확정된 규칙"의 근거

## 기술 스택과 구조

Tauri 2 · Rust · TypeScript · React · CodeMirror 6 (`@codemirror/merge`) · C++ WRL (`IExplorerCommand`) · NSIS + Sparse Package

```
app/src-tauri/        Tauri 백엔드 (Rust): CLI, 단일 인스턴스, IPC
app/ui/               프론트엔드 (React + CodeMirror 6)
crates/naran-core/    비교 엔진 (UI와 무관한 Rust 라이브러리)
shell/NaranShell/     Windows 11 우클릭 메뉴 DLL (C++)
packaging/msix/       Sparse Package 매니페스트와 자산
packaging/certs/      공개 인증서 naran.cer만 (개인 키 금지)
scripts/              빌드·패키징 스크립트
spikes/               기술 검증 코드 (참고용, 제품 코드 아님)
```

제품 코드를 만들 때 spikes의 코드를 그대로 옮기지 말고 참고해서 다시 작성합니다. 특히 우클릭 DLL(`spikes/01-shell-menu/src`), 비교 화면 연결(`spikes/02-diff-perf/src`), 설치 훅(`spikes/03-installer/nsis`)이 출발점입니다.

## 검증에서 확정된 규칙

### 비교 엔진과 화면 (Spike 2)
- 줄 단위 비교는 **항상 Rust `imara-diff` (Histogram)**. 파일 크기 기준을 두지 않습니다.
- 단어 단위 강조는 화면에서 **변경된 구간에만** CodeMirror 내장 `diff`로 계산합니다.
- `MergeView`는 **반드시 `diffConfig.override`로 Rust 결과를 넣습니다.** 기본 설정(`scanLimit: 500`)은 큰 파일에서 문서 전체를 변경 하나로 묶는 틀린 결과를 오류 없이 냅니다.
- 성능 기준: 10만 줄 요청부터 화면까지 약 0.2초, 스크롤 60fps. 이보다 크게 느려지면 원인을 찾습니다.

### 우클릭 메뉴 (Spike 1)
- Sparse Package(패키지 ID) + `IExplorerCommand` DLL(COM surrogate, dllhost에서 실행).
- Windows 11 빌드 26300 이상에서는 기본적으로 "앱 확장" 하위 메뉴에 들어가고, 사용자가 설정에서 켜야 첫 메뉴에 나옵니다. **앱이 자동으로 켤 방법은 없습니다** (레지스트리 값은 효과 없음). 설치 마지막에 묻고 `ms-settings:personalization-contextmenu`를 엽니다 (D-008).
- 패키지 이름과 게시자(`CN=Naran`)를 바꾸면 사용자의 "앱 확장" 설정이 초기화됩니다. 바꾸지 않습니다.
- 셸 확장의 "왼쪽으로 선택" 상태는 `HKCU\Software\Naran`에 둡니다.
- 기존 메뉴("추가 옵션 표시")는 패키지 CLSID로는 표시되지 않습니다. HKCU `shell` 동사의 `ExplorerCommandHandler`에 **별도의 in-proc CLSID**(`HKCU\Software\Classes\CLSID\{...}\InprocServer32` → `NaranShell.dll`)를 써야 합니다 (D-012). 패키지 CLSID를 거기에 재사용하지 않습니다.
- 기존 메뉴용 CLSID(`{8FD5F688-...}`, `{F455B408-...}`)도 패키지용처럼 출시 후 **절대 바꾸지 않습니다**. 이 경로의 DLL은 explorer.exe 안에서 실행되므로 파일을 읽지 않고 모든 COM 진입점에서 예외를 잡는 규칙이 더 중요합니다.
- 관리자 권한으로 실행 중인 탐색기는 HKCU의 COM 등록을 무시합니다 (기존 메뉴가 안 보이면 먼저 확인).
- Claude의 도구(이 데스크톱 앱)가 하는 레지스트리 쓰기는 가상화될 수 있습니다. 셸 등록 테스트는 사용자의 실제 터미널에서 실행하게 안내합니다.

### 설치·업데이트 (Spike 3)
- Tauri NSIS `currentUser` 설치, 위치 `%LOCALAPPDATA%\Naran`. 사용자 데이터는 `%APPDATA%\Naran` (설치 폴더와 섞지 않음).
- 설치 훅 순서: 잠긴 `NaranShell.dll` 이름 바꾸기 → 파일 복사 → 기존 메뉴 HKCU 등록(`classic-register`, 인증서·패키지 불필요) → 인증서 신뢰(없을 때만, `certutil` 상승 실행) → `Add-AppxPackage -ExternalLocation ... -ForceUpdateFromAnyVersion` → 첫 설치일 때만 설정 안내.
- 업데이트(`/P /UPDATE`)에는 관리자 권한이 필요 없어야 합니다.
- 인증서 제거는 질문 창이 아니라 **기본값이 꺼진 체크박스**로 묻습니다 (새 설치본을 직접 실행하면 이전 버전 제거 프로그램이 일반 제거처럼 실행되기 때문).
- 관리자 계정 + UAC 기본값에서는 인증서 등록 때 확인 창이 뜨지 않습니다. 설치 화면에 등록 사실을 문구로 보여 줍니다.

## 빌드할 때 주의

- **Windows PowerShell 5 인코딩**: `Get-Content`는 기본이 ANSI라 한글 파일이 깨집니다. 항상 `-Encoding UTF8`. `Set-Content -Encoding UTF8`은 BOM을 붙이므로 BOM이 안 되는 파일(`latest.json` 등)은 `[IO.File]::WriteAllText(..., (New-Object Text.UTF8Encoding $false))`.
- `cargo build`로 Tauri 앱을 직접 빌드하면 `--features tauri/custom-protocol`이 필요합니다 (빠뜨리면 개발 서버 주소를 열어 빈 화면). 배포 빌드는 `tauri build`.
- C++ 빌드 스크립트는 `vcvars64.bat`를 부르는 `cmd`의 stderr를 `2>&1`로 받으면 PowerShell이 오류로 처리합니다. 자식 프로세스로 실행하고 로그 파일로 받습니다.
- `makeappx pack`은 Sparse Package라서 `/nv`가 필요합니다.
- 빌드 출력 폴더(`target\...`) 안에 셸의 현재 폴더를 두지 않습니다. Tauri 번들러가 폴더를 지우지 못해 "파일 사용 중"으로 실패합니다.
- 개발 PC: Visual Studio 2026 C++ 도구, Windows SDK 10.0.26100, Rust, Node 24가 설치되어 있습니다.

## 보안 규칙

- **개인 키(`.pfx`, Tauri 업데이트 키)는 절대 커밋하지 않습니다.** 공개 인증서 `naran.cer`만 `packaging/certs/`에 둡니다.
- 정식 서명 키는 GitHub Environment `release`의 Secret에만 두고, 오프라인 백업을 따로 보관합니다 (D-007).
- 개발 중에는 버려도 되는 개발용 인증서(각 `out\` 폴더)를 씁니다.
- 인증서 신뢰 저장소(`LocalMachine\TrustedPeople`)나 시스템 설정을 바꾸기 전에는 사용자에게 먼저 묻습니다.
- 탐색기 우클릭 테스트는 사용자가 직접 해야 합니다 (자동화 도구로 우클릭 불가). 테스트 방법을 단계별로 안내하고 결과는 로그로 확인합니다.
