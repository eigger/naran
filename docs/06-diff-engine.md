# 06. 비교 엔진 (Diff Engine)

`crates/naran-core`의 설계입니다.

## 텍스트 비교

### 알고리즘

| 단계 | 알고리즘 | 비고 |
|---|---|---|
| 줄 단위 | **Histogram diff** (기본), Myers (옵션) | 코드에서 더 자연스러운 결과. Git의 `--histogram`과 같은 계열 |
| 단어 단위 | 변경된 줄 쌍 안에서 토큰(단어·기호) 단위 Myers | 변경 줄이 비슷할 때만 적용 (유사도 기준 이하면 통째로 강조) |
| 줄 짝짓기 | 변경 블록 안에서 삭제 줄과 추가 줄을 유사도로 매칭 | "수정된 줄"을 정확히 나란히 보여주기 위함 |

### 후보 라이브러리

| 크레이트 | 라이선스 | 메모 |
|---|---|---|
| `imara-diff` | Apache-2.0 | Histogram/Myers, 매우 빠름 (Helix 에디터 사용) |
| `similar` | Apache-2.0 | API가 편하고 단어 단위 diff 지원 |

→ **확정** ([Spike 2](../spikes/02-diff-perf/RESULT.md)): 줄 단위는 Rust `imara-diff` 0.1 (Histogram, 10만 줄 13ms, 30만 줄 63ms). 단어 단위는 화면에서 변경 구간에만 CodeMirror 내장 비교를 사용 (10만 줄 기준 7ms). `similar`은 화면 밖에서 단어 단위 결과가 필요할 때(예: CLI 출력, 리포트) 검토합니다.

### 비교 옵션

| 옵션 | 처리 방식 |
|---|---|
| 공백 무시 (전체 / 앞뒤만 / 변경량만) | 비교용 정규화 사본으로 diff, 표시는 원문 |
| 대소문자 무시 | 정규화 사본 |
| 줄바꿈 무시 | 읽을 때 줄 단위로 분리하므로 기본 무시, 차이는 헤더에 별도 표시 |
| 빈 줄 무시 (P1) | 정규화 단계에서 제외하고 줄 번호 매핑 유지 |

### 결과 데이터 구조 (초안)

```rust
pub struct DiffResult {
    pub hunks: Vec<Hunk>,
    pub stats: DiffStats,          // added, removed, modified 줄 수
}

pub struct Hunk {
    pub kind: HunkKind,            // Equal | Insert | Delete | Replace
    pub left: Range<u32>,          // 왼쪽 줄 범위
    pub right: Range<u32>,         // 오른쪽 줄 범위
    pub inline: Vec<InlineChange>, // Replace일 때 단어 단위 변경
}

pub struct InlineChange {
    pub line_pair: (u32, u32),
    pub left_spans: Vec<Range<u32>>,  // 문자 오프셋 (UTF-16 기준, 프론트엔드와 일치)
    pub right_spans: Vec<Range<u32>>,
}
```

> 프론트엔드(JavaScript)는 문자열 오프셋을 UTF-16 단위로 다룹니다. 엔진에서 넘기는 오프셋도 UTF-16 기준으로 통일해야 한글·이모지 위치가 어긋나지 않습니다.

## 파일 읽기

| 항목 | 처리 |
|---|---|
| 인코딩 감지 | BOM 확인 → UTF-8 유효성 검사 → `chardetng`로 추정 (CP949/EUC-KR 포함) |
| 디코딩 | `encoding_rs` |
| 줄바꿈 | 파일별로 CRLF / LF / 혼합 감지, 저장 시 원래 방식 유지 |
| 바이너리 판정 | 앞 8KB에 NUL 바이트가 있거나 디코딩 오류 비율이 높으면 바이너리 |
| 대용량 | 50MB 이상은 경고 후 읽기 전용 모드, 메모리 맵(`memmap2`) 사용 |

## 폴더 비교

### 처리 단계

1. **스캔**: 양쪽 폴더를 병렬로 순회 (`walkdir` 또는 `jwalk`), 제외 패턴 적용 (`globset`, `.gitignore`는 `ignore` 크레이트)
2. **짝짓기**: 상대 경로 기준으로 매칭. Windows에서는 대소문자를 구분하지 않음
3. **빠른 판정**: 크기가 다르면 즉시 "다름". 크기와 수정 시간이 같으면 "같음(추정)"
4. **정확 판정** (내용 비교 모드): 크기가 같은 파일만 `blake3` 해시 비교. 작은 파일은 바이트를 직접 비교
5. **결과 스트리밍**: 일정 개수(예: 500개)씩 묶어 프론트에 이벤트로 전달

### 항목 상태

```rust
pub enum EntryStatus {
    Same,          // 같음
    Different,     // 다름
    LeftOnly,      // 왼쪽에만 있음
    RightOnly,     // 오른쪽에만 있음
    TypeMismatch,  // 한쪽은 파일, 한쪽은 폴더
    Error(String), // 접근 거부 등
    Pending,       // 정확 판정 대기 중
}
```

### 성능 목표

- 10만 개 항목 스캔과 빠른 판정: 3초 이내 (SSD 기준)
- 작업 취소 즉시 반영 (`AtomicBool` 취소 토큰)
- 병렬 처리: `rayon` (I/O 병목을 고려해 스레드 수 제한)

## 3-way 병합 (P1)

- Base↔Local, Base↔Remote 두 diff를 계산해 겹치는 영역을 충돌로 판정 (diff3 방식)
- 결과 패널에서 충돌마다 "Local 사용 / Remote 사용 / 둘 다 / 직접 편집"
- Git mergetool 규약: 저장 후 정상 종료 시 exit 0, 취소 시 exit 1

## 테스트 전략

- **골든 테스트**: `tests/fixtures/<case>/{left,right,expected.json}` 형식으로 케이스 축적
- 프론트엔드 diff(CodeMirror)와 엔진 diff의 결과가 같은지 같은 fixture로 교차 검증
- 인코딩 fixture: UTF-8, UTF-8 BOM, UTF-16 LE/BE, CP949, 혼합 줄바꿈
- 폴더 비교: 임시 폴더를 만드는 테스트 + 10만 개 파일 벤치마크
