# Spike 2 결과: 대용량 파일 비교 성능

**결론: 성공.** Rust 줄 단위 비교 + CodeMirror 화면 구조로 10만 줄 파일을 요청부터 화면 표시까지 약 0.2초, 30만 줄도 약 0.6초에 보여 주고, 스크롤 56~60fps, 편집 반영 10~30ms를 냈습니다. 모든 목표를 충족합니다.

- 날짜: 2026-12-09
- 환경: Windows 11 빌드 26300, WebView2 158 (Chromium), Node 24, `@codemirror/merge` 6.13.0
- 테스트 데이터: 코드와 비슷한 줄을 생성하고 1%를 수정·삭제·추가 (같은 시드로 JS와 Rust에서 동일하게 생성)
- 측정 항목: 차이 계산, 화면 생성, 첫 화면 표시, 처음부터 끝까지 3초 스크롤(fps, 50ms 넘는 프레임 수), 편집 1회 반영, JS 메모리

## A단계: Chromium 엔진에서 CodeMirror만 사용

| 줄 수 | 모드 | 변경 블록 | 가장 큰 블록 | 첫 화면 | 스크롤 | 50ms 초과 프레임 | 편집 반영 |
|---|---|---|---|---|---|---|---|
| 10,000 | 정밀 | 93 | 3줄 | 49ms | 60fps | 0 | 17ms |
| 100,000 | **기본 설정** | **1** | **99,965줄** | 96ms | 29fps | 11 | 53ms |
| 100,000 | 정밀 | 967 | 3줄 | **2,453ms** | 60fps | 0 | 12ms |

### 발견 1: CodeMirror 기본 설정은 큰 파일에서 결과가 틀린다

`MergeView`의 기본값은 `diffConfig: { scanLimit: 500 }`입니다. 변경량이 이 한도를 넘으면 정밀 비교를 포기하고, **문서 거의 전체를 변경 블록 하나로 묶습니다** (10만 줄 중 99,965줄). 화면에는 문서 전체가 변경된 것처럼 보이고, 스크롤도 느려집니다. 오류 표시 없이 조용히 일어나므로 반드시 피해야 합니다.

### 발견 2: 화면은 빠르고, 느린 것은 비교 알고리즘이다

- 정확한 결과로도 10만 줄에서 **스크롤 60fps, 편집 반영 12ms**입니다. 화면 그리기는 문제없습니다.
- 반면 CodeMirror 내장 비교는 **문자 단위**라서 10만 줄에서 2.4초가 걸립니다 (목표 1초).
- CodeMirror는 `diffConfig.override`로 외부 비교 결과를 넣을 수 있습니다.

→ B단계: 줄 단위 비교는 Rust(`imara-diff`, Histogram)가 하고, 단어 단위 강조는 변경된 작은 구간에서만 CodeMirror로 계산해 `override`로 넣는 구조를 측정합니다.

## B단계: Tauri + Rust 줄 단위 비교

구성: Tauri 2 (릴리스 빌드, exe 8.8MB) + CodeMirror 6 + Rust `imara-diff` 0.1 (Histogram)

1. Rust가 두 문서를 만들고(실제 앱에서는 파일 읽기) `imara-diff`로 줄 단위 변경 범위(hunk)를 계산
2. 문서 내용과 변경 범위를 IPC로 화면에 전달
3. 화면은 변경 범위 안에서만 CodeMirror 내장 비교로 단어 단위 강조를 계산하고 `diffConfig.override`로 비교 화면에 넣음
4. 편집 후 재비교는 CodeMirror가 바뀐 주변 영역만 다시 계산 (override가 작은 구간은 내장 비교로 처리)

| 줄 수 (크기) | 모드 | Rust 비교 | 불러오기 (생성+비교+IPC) | 단어 강조 계산 | 화면 생성 | 첫 화면 | 스크롤 | 편집 반영 | JS 메모리 |
|---|---|---|---|---|---|---|---|---|---|
| 1만 (0.7MB) | Rust, 접기 | 1ms | 17ms | 2ms | 13ms | 67ms | 59fps | 17ms | 11MB |
| **10만 (6.9MB)** | **Rust, 접기** | **13ms** | **135ms** | **7ms** | **43ms** | **57ms** | **60fps** | **13ms** | **35MB** |
| 10만 (6.9MB) | Rust, 펼침 | 13ms | 134ms | 7ms | 21ms | 30ms | 60fps | 9ms | 32MB |
| 30만 (20.9MB) | Rust, 접기 | 63ms | 420ms | 20ms | 109ms | 150ms | 56fps | 28ms | 79MB |
| 10만 (6.9MB) | CodeMirror 정밀 (비교용) | – | 125ms | 3,974ms | 3,018ms | 3,034ms | 60fps | 10ms | 128MB |

- **앱 시작부터 페이지 준비까지 359ms** (목표: 콜드 스타트 1초 이내)
- **10만 줄: 요청부터 화면까지 약 0.2초** (불러오기 135 + 단어 강조 7 + 첫 화면 57). CodeMirror만 쓸 때(약 7초)보다 30배 이상 빠름
- **30만 줄(21MB)도 약 0.6초**, 스크롤 56fps
- 변경 블록 수는 CodeMirror 정밀 비교(967)와 거의 같음(968). 알고리즘(Histogram과 Myers)의 차이로 경계가 조금 다를 수 있음
- 불러오기 시간의 대부분은 IPC 전송(10만 줄에서 약 100ms)과 문서 생성. Rust 비교 자체는 13ms

## 결론과 설계 반영

1. **줄 단위 비교는 항상 Rust(`imara-diff` Histogram)에서 합니다.** 크기 기준을 두지 않습니다.
2. **단어 단위 강조는 화면에서, 변경된 구간에만** CodeMirror 내장 비교로 계산합니다. 편집 중 재비교와 같은 알고리즘이라 결과가 일관됩니다. 10만 줄 기준 7ms로 충분히 빨라 Rust `similar`은 당장 필요 없습니다.
3. **`MergeView`를 기본 설정(`scanLimit: 500`)으로 쓰지 않습니다.** 항상 `diffConfig.override`로 Rust 결과를 넣습니다.
4. 화면 그리기, 스크롤, 편집은 CodeMirror 6로 충분합니다. 30만 줄까지 문제없음.

## 개선 여지 (지금은 불필요)

- IPC 전송: 30만 줄(21MB)에서 약 300ms. 더 큰 파일은 바이너리 전송(Tauri `Response`)이나 분할 전송 검토
- 30만 줄 스크롤 p95 33ms (가끔 30fps 프레임). 접기 기능이 켜져 있으면 대부분 문제없음

## 빌드 시 주의

- `cargo build`로 직접 빌드할 때는 `--features tauri/custom-protocol`을 붙여야 내장 화면을 씁니다. 빠뜨리면 개발 서버 주소(`localhost:5173`)를 열어 빈 화면이 됩니다. 실제 앱은 `tauri build`(CLI)로 빌드합니다.

## 재현 방법

```powershell
npm install
npm run build                       # 화면 빌드 (dist/)
npm run preview                     # A단계: 브라우저에서 http://localhost:5177 열고 "측정"
cd src-tauri
cargo build --release --features tauri/custom-protocol
.\target\release\naran-spike-diff-perf.exe   # B단계: 자동 측정 후 spike2-results.json 저장하고 종료
```
