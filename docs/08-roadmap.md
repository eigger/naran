# 08. 로드맵 (Roadmap)

## 마일스톤

### M0. 설계와 검증 (완료)
- [x] 이름 확정: Naran (나란)
- [x] UI 방향 확정: GitHub 스타일 + 편집·병합 기능
- [x] 설계 문서 초안 (이 폴더)
- [x] 결정 대기 항목 확정: React, MIT, GitHub Releases, Windows 11 전용 ([00 결정 기록](00-decisions.md))
- [x] 코드 서명 방법 결정: 자체 서명 + GitHub Secrets ([D-007](00-decisions.md#d-007-코드-서명-자체-서명-인증서))
- [x] **기술 검증(Spike) 1**: 최소 `IExplorerCommand` DLL + 자체 서명 Sparse Package를 등록해 Windows 11 새 메뉴에 항목이 뜨는지 확인 → **성공**. 기본은 "앱 확장" 하위 메뉴 안에 표시되고, Windows 설정에서 켜면 첫 메뉴에 표시 ([결과](../spikes/01-shell-menu/RESULT.md))
- [x] **기술 검증(Spike) 2**: Tauri + CodeMirror merge로 10만 줄 파일 비교 시 성능 측정 → **성공**. Rust 줄 단위 비교 + CodeMirror 화면으로 10만 줄 약 0.2초, 30만 줄 약 0.6초 ([결과](../spikes/02-diff-perf/RESULT.md))
- [x] **기술 검증(Spike) 3**: NSIS 설치 프로그램에서 인증서 신뢰 등록, Sparse Package 등록·해제, Tauri updater 업데이트 후 UAC 없이 재등록되는지 확인 → **성공**. 업데이트 후에도 "앱 확장" 켜짐 유지. 업그레이드 중 인증서 제거 질문이 뜨는 문제는 제품 설치본에서 체크박스로 해결 ([결과](../spikes/03-installer/RESULT.md))

> 가장 위험한 부분은 우클릭 메뉴입니다. 그래서 Spike 1을 가장 먼저 진행합니다.

### M1. 초기 베타 (0.1, 완료)
- 텍스트 파일 비교: Split/Unified, 단어 단위 강조, 접기, 미니맵
- 편집, 블록 복사, Undo/Redo, 저장 (인코딩·줄바꿈 유지)
- 폴더 비교: 빠른 판정과 내용 검증, 상태별 표시 필터, 더블클릭으로 파일 비교
- 우클릭 메뉴: 2개 선택 비교, 왼쪽 선택 → 비교
- CLI `naran compare`, 단일 인스턴스 탭
- 라이트/다크 테마, 한국어/영어
- 배포 전 확인
  - [x] 배포용 공개 인증서 준비와 `release` 환경 서명 자격 증명 등록
  - [x] 깨끗한 Windows 11 x64에서 설치, 탐색기로 비교 열기, 제거 확인
  - [x] GitHub Releases에 `v0.1.0` 프리릴리스 배포

### M2. 1.0 출시 (완료)
- 외부에서 수정된 파일 저장 시 충돌 확인
- 현재 버전 표시, 정식 버전 확인 및 서명 검증을 거친 업데이트 설치

### M3. 이후
- [x] 비교 옵션 (공백·대소문자·빈 줄 무시) (완료)
- [x] 문법 강조 (파일 확장자·shebang으로 언어 감지, 언어별 지연 로딩, 표시 옵션 > 문법 강조, 큰 파일에서는 자동 끔) (완료)
- 폴더 작업: 복사, 휴지통으로 삭제, 동기화
- 3-way 병합과 Git mergetool 연동
- [x] 파일 변경 감시 (완료)
  - [x] 파일 비교 탭에 열린 파일이 디스크에서 바뀌거나 삭제되거나 교체 저장되면 감지
  - [x] 잃을 것이 없으면 자동으로 다시 불러와 재비교, 편집이나 실행 취소 기록이 있으면 배너로 확인
  - [x] Naran 자신의 저장은 지문(fingerprint) 비교로 무시
  - 폴더 비교 탭은 이번 범위에서 제외
- 설정 화면 완성
- [x] 최근 비교 기록 (완료)
  - [x] 파일·폴더 비교를 열 때마다 기록 (폴더 비교 안에서 파일을 여는 것은 제외, 최대 20개, 같은 쌍은 하나로 합침)
  - [x] 시작 화면에서 한 번에 다시 열기, 없어진 경로는 비활성 표시, 항목 제거와 모두 지우기
  - [x] 기록은 이 PC의 `recent.json`에만 저장
- (선택) SignPath 무료 서명 전환 검토 → 이후 winget 등록
- 이미지 비교 (나란히, 오버레이, 차이 강조)
- 16진수(Hex) 비교
- JSON / XML 구조 비교
- CSV / Excel 표 비교
- 원격 비교 (SFTP, 클라우드 저장소)
- 비교 세션 저장과 불러오기
- ARM64 정식 지원, 포터블 버전

### M4. 크로스 플랫폼 (macOS, Linux)

[D-009](00-decisions.md#d-009-linuxmacos-빌드-지원-시작-1단계)에 따라 단계로 나눕니다. Windows 11이 주 플랫폼인 것은 그대로입니다.

- **1단계. 빌드 이식과 CI** (완료, PR #17)
  - [x] macOS와 Linux에서 앱이 빌드되고 실행됨 (비교 엔진, UI, CLI, 단일 인스턴스)
  - [x] CI가 Windows, macOS, Ubuntu 22.04에서 clippy와 테스트 실행
- **Spike 4(WebKit 성능 측정)는 하지 않습니다.** 결과와 상관없이 구조(Tauri + CodeMirror, Rust diff)를 바꾸지 않고, 사전 확인할 Mac·Linux 기기도 없습니다 ([D-010](00-decisions.md#d-010-macoslinux-배포-2단계)).
- **2단계. 배포** (완료, PR #18, v1.1.0)
  - [x] macOS: Universal `.dmg` 하나, ad-hoc 서명, 공증 안 함, `.app.tar.gz`로 자동 업데이트
  - [x] Linux x86_64 (Ubuntu 22.04 빌드): AppImage(자동 업데이트), `.deb`, `.rpm`(자동 업데이트 없음, 앱이 릴리스 페이지 안내)
  - [x] `latest.json`에 `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64` 항목 추가
  - [x] README 설치 안내(Gatekeeper 우회, AppImage 실행, NVIDIA 흰 화면)와 이슈 템플릿
  - 지원 기준: Ubuntu 22.04 / Debian 12 이상 (WebKitGTK 4.1)
  - **운영**: 출시 전 실기기 검증 없이 공개하고, 문제는 사용하면서 고칩니다. 이슈에는 OS, 배포판, GPU 정보를 받습니다.
- **3단계. 파일 관리자 통합**
  - [x] macOS: Finder 빠른 동작 ([D-011](00-decisions.md#d-011-macos-finder-통합-빠른-동작), PR #20, v1.1.1). 앱 설정에서 설치
  - [ ] Linux: Nautilus, Dolphin (결정 대기)

## 위험 요소

| 위험 | 영향 | 대응 |
|---|---|---|
| Windows 11 새 메뉴 등록이 예상보다 까다로움 | 핵심 차별점 상실 | Spike 1로 검증 완료 (등록과 실행 모두 성공) |
| 최신 Windows가 타사 항목을 기본으로 "앱 확장" 하위 메뉴에 묶음 | 기본 상태에서 클릭 1회 증가 | 자동으로 켤 수 없음(검증함). 설치 마지막에 물어보고 설정 페이지를 바로 열어 안내 (D-008) |
| 셸 확장 버그로 탐색기 충돌 | 사용자 신뢰 하락 | 최소 로직, 예외 차단, 별도 테스트 체크리스트 |
| WebView2 기반이라 대용량 파일이 느림 | 성능 목표 미달 | Spike 2로 해소: 줄 비교는 Rust, 화면은 CodeMirror. 10만 줄 약 0.2초 |
| CodeMirror `MergeView` 기본 설정이 큰 파일에서 조용히 틀린 결과를 냄 | 잘못된 비교 결과 | 기본 설정 사용 금지, 항상 `diffConfig.override`로 Rust 결과 사용 (Spike 2에서 발견) |
| 자체 서명이라 첫 설치 시 SmartScreen 경고와 UAC | 처음 보는 사용자가 불안해함 | README에 설치 안내 스크린샷, 사용자가 늘면 SignPath 전환 |
| 서명 키 분실 | 같은 인증서로 서명 불가, 전체 사용자 재설치 필요 | 오프라인 백업 필수, Secret은 쓰기 전용임을 인지 |
| Sparse Package 등록 실패 (인증서 신뢰 문제) | 새 우클릭 메뉴 불가 | Spike 1·3으로 조기 검증, 실패 시 기존 메뉴로 대체하고 안내 |
| 프론트엔드 diff와 엔진 diff 결과 불일치 | 혼란스러운 결과 | 공통 fixture로 교차 테스트 |
| WebKitGTK(Linux)와 WKWebView(macOS)에서 대용량 비교가 WebView2보다 느릴 수 있음 | 성능 목표 미달 | Spike 4는 하지 않음(D-010). 출시 후 이슈 제보를 받아 대응 |
| macOS 공증을 하지 않음 (Apple Developer ID 없음) | 처음 실행 때 Gatekeeper 경고 | ad-hoc 서명으로 배포하고 README에 우회 방법 안내 (D-010) |
| Linux 배포판마다 WebKitGTK 등 의존성이 다름 | 일부 배포판에서 실행 실패 | 기준을 Ubuntu 22.04 / Debian 12, WebKitGTK 4.1로 고정하고 AppImage 제공. NVIDIA 흰 화면은 README에 환경 변수 안내 |
