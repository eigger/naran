# crates/naran-core

UI와 무관한 비교 엔진 (Rust 라이브러리).

- `io`: 파일 읽기/쓰기, 인코딩·줄바꿈 감지, 바이너리 판정
- `text_diff`: 줄·단어 단위 diff, 비교 옵션
- `merge`: 3-way 병합 (P1)
- `folder`: 폴더 스캔, 짝짓기, 상태 판정
- `watch`: 파일 변경 감시 (P1)

설계: [../../docs/06-diff-engine.md](../../docs/06-diff-engine.md)
