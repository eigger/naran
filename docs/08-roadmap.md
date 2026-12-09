# 08. 로드맵 (Roadmap)

## 마일스톤

### M0. 설계와 검증 (현재)
- [x] 이름 확정: Naran (나란)
- [x] UI 방향 확정: GitHub 스타일 + 편집·병합 기능
- [x] 설계 문서 초안 (이 폴더)
- [x] 결정 대기 항목 확정: React, MIT, GitHub Releases, Windows 11 전용 ([00 결정 기록](00-decisions.md))
- [x] 코드 서명 방법 결정: 자체 서명 + GitHub Secrets ([D-007](00-decisions.md#d-007-코드-서명-자체-서명-인증서))
- [ ] 자체 서명 인증서 생성, 오프라인 백업, GitHub Environment `release`에 Secret 등록
- [x] **기술 검증(Spike) 1**: 최소 `IExplorerCommand` DLL + 자체 서명 Sparse Package를 등록해 Windows 11 새 메뉴에 항목이 뜨는지 확인 → **성공**. 기본은 "앱 확장" 하위 메뉴 안에 표시되고, Windows 설정에서 켜면 첫 메뉴에 표시 ([결과](../spikes/01-shell-menu/RESULT.md))
- [x] **기술 검증(Spike) 2**: Tauri + CodeMirror merge로 10만 줄 파일 비교 시 성능 측정 → **성공**. Rust 줄 단위 비교 + CodeMirror 화면으로 10만 줄 약 0.2초, 30만 줄 약 0.6초 ([결과](../spikes/02-diff-perf/RESULT.md))
- [x] **기술 검증(Spike) 3**: NSIS 설치 프로그램에서 인증서 신뢰 등록, Sparse Package 등록·해제, Tauri updater 업데이트 후 UAC 없이 재등록되는지 확인 → **성공**. 업데이트 후에도 "앱 확장" 켜짐 유지. 업그레이드 중 인증서 제거 질문이 뜨는 문제는 제품 설치본에서 체크박스로 해결 ([결과](../spikes/03-installer/RESULT.md))

> 가장 위험한 부분은 우클릭 메뉴입니다. 그래서 Spike 1을 가장 먼저 진행합니다.

### M1. MVP (0.1)
- 텍스트 파일 비교: Split/Unified, 단어 단위 강조, 접기, 미니맵
- 편집, 블록 복사, Undo/Redo, 저장 (인코딩·줄바꿈 유지)
- 폴더 비교: 빠른 판정 + 내용 판정, 다른 것만 보기, 더블클릭으로 파일 비교
- 우클릭 메뉴: 2개 선택 비교, 왼쪽 선택 → 비교
- CLI `naran compare`, 단일 인스턴스 탭
- 라이트/다크 테마, 한국어/영어
- 자체 서명 setup.exe로 GitHub Releases에 첫 배포 (프리릴리스)

### M2. 1.0 출시
- 비교 옵션 (공백·대소문자·빈 줄 무시)
- 문법 강조
- 폴더 작업: 복사, 휴지통으로 삭제, 동기화
- 3-way 병합과 Git mergetool 연동
- 파일 변경 감시
- 설정 화면 완성, 최근 비교 기록
- GitHub Releases 정식 출시, 자동 업데이트
- (선택) SignPath 무료 서명 전환 검토 → 이후 winget 등록

### M3. 이후
- 이미지 비교 (나란히, 오버레이, 차이 강조)
- 16진수(Hex) 비교
- JSON / XML 구조 비교
- CSV / Excel 표 비교
- 원격 비교 (SFTP, 클라우드 저장소)
- 비교 세션 저장과 불러오기
- ARM64 정식 지원, 포터블 버전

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
