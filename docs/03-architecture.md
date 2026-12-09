# 03. 아키텍처 (Architecture)

## 기술 스택

| 영역 | 선택 | 이유 |
|---|---|---|
| 앱 셸 | **Tauri 2** | 설치 크기가 작고(수 MB), WebView2로 GitHub 스타일 UI를 만들기 쉬움 |
| 백엔드 / 엔진 | **Rust** | 빠른 diff와 폴더 스캔, 메모리 안전성 |
| 프론트엔드 | **TypeScript + React + Vite** | 생태계와 레퍼런스가 많음 ([D-002](00-decisions.md#d-002-프론트엔드-react)) |
| 텍스트 편집기 | **CodeMirror 6** + `@codemirror/merge` | 가볍고 대용량에 강하며 diff 뷰를 기본 지원 |
| 탐색기 우클릭 메뉴 | **C++ / C++/WinRT DLL** (`IExplorerCommand`) | 탐색기 프로세스에 로드되므로 네이티브만 가능 |
| 설치 | **NSIS setup.exe + Sparse Package** | GitHub Releases 배포, 새 메뉴 등록에 필요한 패키지 ID 획득 ([D-006](00-decisions.md#d-006-설치-방식-setupexe--sparse-package)) |
| 자동 업데이트 | **Tauri updater** | GitHub Releases의 `latest.json` 사용 |
| 대상 OS | **Windows 11 22H2 이상 전용** | [D-005](00-decisions.md#d-005-windows-11-전용) |

## 전체 구성

```
┌──────────────────────── Windows 탐색기 (explorer.exe) ─────────────────────────┐
│  NaranShell.dll  (IExplorerCommand)                                          │
│   - 선택 항목 수에 따라 메뉴 문구와 표시 여부 결정                                    │
│   - "왼쪽으로 선택" 상태 보관                                                     │
│   - naran.exe 실행 (인자로 경로 전달)                                            │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ CreateProcess: naran.exe compare <L> <R>
                                ▼
┌──────────────────────────── naran.exe (Tauri) ───────────────────────────────┐
│  ┌──────────────── Rust 백엔드 (app/src-tauri) ────────────────┐             │
│  │  CLI 파싱 · 단일 인스턴스 · 창/탭 관리 · 설정 저장             │             │
│  │  Tauri commands (IPC)                                      │             │
│  └─────────────┬──────────────────────────────────────────────┘             │
│                │ 함수 호출                                                    │
│  ┌─────────────▼───────── naran-core (crates/naran-core) ────────┐           │
│  │  파일 읽기·인코딩 감지 · 텍스트 diff · 폴더 비교 · 파일 감시      │           │
│  │  (UI와 무관한 순수 라이브러리, 단위 테스트 대상)                  │           │
│  └───────────────────────────────────────────────────────────────┘           │
│                ▲ IPC (invoke / event)                                        │
│  ┌─────────────┴──────── 프론트엔드 (app/ui, WebView2) ─────────┐             │
│  │  React + CodeMirror 6 · 파일 비교 / 폴더 비교 / 설정 화면       │             │
│  └──────────────────────────────────────────────────────────────┘             │
└──────────────────────────────────────────────────────────────────────────────┘
```

## 모듈별 책임

### naran-core (Rust 라이브러리)
UI와 완전히 분리된 엔진입니다. 나중에 CLI 전용 도구나 다른 UI에서도 재사용할 수 있습니다.

| 모듈 | 역할 |
|---|---|
| `io` | 파일 읽기/쓰기, 인코딩·BOM·줄바꿈 감지와 보존, 바이너리 판정 |
| `text_diff` | 줄 단위 diff, 단어 단위 세부 diff, 비교 옵션(공백·대소문자 무시) |
| `merge` | 3-way 병합, 충돌 영역 계산 (P1) |
| `folder` | 폴더 스캔, 항목 짝짓기, 상태 판정, 필터, 진행률 이벤트 |
| `watch` | 파일 변경 감시 (P1) |

### app/src-tauri (Rust, Tauri 백엔드)
- CLI 인자 파싱 → 어떤 화면을 열지 결정
- 기본 창의 단일 인스턴스 처리: 후속 파일 비교 요청은 기본 창에 전달하고, 후속 폴더 비교 요청은 별도 프로세스로 실행
- 프론트엔드에 노출할 **Tauri commands** 정의
- 설정, 최근 기록 저장

### app/ui (프론트엔드)
- 탭 기반 화면: 파일 비교, 폴더 비교, 설정
- CodeMirror 6로 편집과 diff 표시
- 상세 화면 설계는 [04. UI 설계](04-ui-design.md) 참고

### shell/NaranShell (C++ DLL)
- Windows 11 우클릭 메뉴 담당
- **최소 로직 원칙**: 메뉴 표시와 exe 실행만 담당하고, 무거운 작업은 절대 하지 않음
- 상세 내용은 [05. 탐색기 통합](05-shell-integration.md) 참고

## IPC 설계 (프론트엔드 ↔ 백엔드)

### Commands (프론트 → 백엔드, 요청/응답)

| 명령 | 입력 | 출력 |
|---|---|---|
| `open_file` | path | 내용, 인코딩, 줄바꿈, 바이너리 여부 |
| `save_file` | path, 내용, 인코딩, 줄바꿈 | 결과 |
| `open_compare` | left 경로, right 경로, 옵션 | 양쪽 내용, 인코딩, 줄바꿈, 줄 단위 hunk 목록 (`[a_start, a_end, b_start, b_end, …]`) |
| `compare_folders` | left, right, 옵션 | 작업 ID (결과는 이벤트로 전달) |
| `cancel_job` | 작업 ID | 결과 |
| `get_settings` / `set_settings` | 설정 | 설정 |
| `get_recent` | - | 최근 비교 목록 (존재 여부는 `paths_exist`로 따로 확인해 느린 드라이브가 목록을 막지 않음) |
| `record_recent` / `remove_recent` | 종류, left, right | - |
| `clear_recent` | - | - |
| `paths_exist` | 경로 목록 | 경로별 존재 여부 (병렬, 1.5초 제한. 응답 없는 경로는 존재로 간주) |

### Events (백엔드 → 프론트, 알림)

| 이벤트 | 내용 |
|---|---|
| `open-request` | 새 비교 요청 (단일 인스턴스로 전달된 인자) |
| `folder-progress` | 폴더 비교 진행률 |
| `folder-result` | 폴더 비교 결과 (배치 단위 스트리밍) |
| `file-changed` | 외부에서 파일이 변경됨 (P1) |

> **결정 사항** ([Spike 2](../spikes/02-diff-perf/RESULT.md) 결과 반영):
> - 파일을 열 때 **줄 단위 비교는 항상 `naran-core`(Rust, `imara-diff` Histogram)**가 하고, 내용과 변경 범위를 함께 화면에 넘깁니다. 10만 줄 기준 Rust 비교 13ms.
> - 화면은 **변경된 구간에서만** CodeMirror 내장 비교로 단어 단위 강조를 계산하고, `MergeView`의 `diffConfig.override`로 넣습니다.
> - 편집 중 재비교는 CodeMirror가 바뀐 주변 영역만 다시 계산합니다 (IPC 왕복 없음, 편집 반영 10~30ms).
> - `MergeView` 기본 설정(`scanLimit: 500`)은 큰 파일에서 문서 전체를 변경 하나로 묶는 틀린 결과를 내므로 쓰지 않습니다.

## 실행 흐름 예시

### 탐색기에서 파일 2개 비교
1. 사용자가 파일 2개를 선택하고 우클릭
2. `NaranShell.dll`이 선택 개수(2)를 보고 "Naran으로 비교"를 표시
3. 클릭 → `naran.exe compare "C:\a.txt" "C:\b.txt"` 실행
4. 이미 실행 중이면 → 파일 비교 요청은 기본 창에서 새 탭으로 열고, 폴더 비교 요청은 별도 프로세스의 창으로 열기
5. 처음 실행이면 → 창 생성 → 파일 비교 탭 열기

### 폴더 비교
1. `compare_folders` 호출 → 백그라운드 작업 시작
2. 1단계: 크기·수정 시간으로 빠르게 판정해 결과를 즉시 표시
3. 2단계: 내용 비교가 필요한 항목을 해시로 검증하고 결과를 갱신
4. 진행률과 결과를 이벤트로 나눠 전달하므로 UI가 멈추지 않음

## 데이터 저장 위치

| 데이터 | 위치 |
|---|---|
| 설정 | `%APPDATA%\Naran\settings.json` (Sparse Package + `win32App` 동작이라 경로 가상화 없음) |
| 최근 비교 기록 | `%APPDATA%\Naran\recent.json` (설정과 같은 폴더, 원자적 쓰기, 최대 20개. 이 PC 밖으로 보내지 않음. `recent.lock`으로 프로세스 간 직렬화. 경로는 끝 구분자와 `\\?\` 접두사를 정리해 저장하고 Windows에서는 대소문자 무시로 비교. 깨졌거나 읽을 수 없는 항목뿐인 파일은 `recent.json.bak`에 한 번 복사하고 빈 목록으로 시작, 그 밖의 읽기 오류(공유 위반 등)는 덮어쓰지 않음) |

> 설치 폴더가 `%LOCALAPPDATA%\Naran`(Tauri 기본)이므로, 사용자 데이터는 설치 폴더와 섞이지 않게 `%APPDATA%\Naran`에 둡니다 ([Spike 3](../spikes/03-installer/RESULT.md)).
| 셸 확장 상태 (왼쪽 선택) | 셸 확장 자체에서 관리 ([05 문서](05-shell-integration.md#왼쪽-선택-상태-저장) 참고) |

## 확정된 결정

모든 결정과 근거는 [00. 결정 기록](00-decisions.md)에 있습니다.

| 항목 | 결정 |
|---|---|
| 프론트엔드 프레임워크 | React |
| 라이선스 | MIT (GPL 코드는 참고만 하고 가져오지 않음) |
| 배포 채널 | GitHub Releases 설치본 |
| 최소 지원 OS | Windows 11 22H2 이상 |
| 코드 서명 | 자체 서명 인증서, 키는 GitHub Secrets + 오프라인 백업 ([D-007](00-decisions.md#d-007-코드-서명-자체-서명-인증서)) |
