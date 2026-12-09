# Naran (나란)

> GitHub처럼 보이고, Beyond Compare처럼 일하는 Windows용 파일·폴더 비교 도구

"나란히" 놓고 비교한다는 뜻의 이름입니다.

## 주요 특징 (계획)

- GitHub 스타일 diff: Split / Unified 보기, 단어 단위 강조, 바뀌지 않은 구간 접기
- 양쪽 편집과 블록 단위 복사, 키보드 중심 탐색
- 폴더 비교와 동기화
- **Windows 11 새 우클릭 메뉴**에 바로 표시
- GitHub Releases의 setup.exe로 간단하게 설치·삭제, 자동 업데이트
- Windows 11 (22H2 이상) 전용

## 현재 상태

**설계와 기술 검증(M0) 완료**, 다음은 MVP(M1) 구현입니다. 우클릭 메뉴, 대용량 비교 성능, 설치·업데이트를 각각 검증했습니다 ([spikes/](spikes/)). → [로드맵](docs/08-roadmap.md)

## 문서

| 문서 | 내용 |
|---|---|
| [00. 결정 기록](docs/00-decisions.md) | 확정된 결정과 근거 |
| [01. 개요](docs/01-overview.md) | 목표, 비목표, 대상 사용자, 시나리오 |
| [02. 요구사항](docs/02-requirements.md) | 기능·비기능 요구사항과 우선순위 |
| [03. 아키텍처](docs/03-architecture.md) | 기술 스택, 구성, IPC, 실행 흐름 |
| [04. UI 설계](docs/04-ui-design.md) | 화면 구성, 단축키, 색상 |
| [05. 탐색기 통합](docs/05-shell-integration.md) | Windows 11 우클릭 메뉴 |
| [06. 비교 엔진](docs/06-diff-engine.md) | diff 알고리즘, 인코딩, 폴더 비교 |
| [07. 설치 및 배포](docs/07-packaging.md) | 설치 프로그램, Sparse Package, 서명, 자동 업데이트 |
| [08. 로드맵](docs/08-roadmap.md) | 마일스톤, 위험 요소 |

## 폴더 구조

```
naran/
├─ docs/                  설계 문서
├─ app/
│  ├─ src-tauri/          Tauri 백엔드 (Rust): CLI, 단일 인스턴스, IPC
│  └─ ui/                 프론트엔드 (TypeScript + React + CodeMirror 6)
├─ crates/
│  └─ naran-core/         비교 엔진 (Rust 라이브러리, UI와 무관)
├─ shell/
│  └─ NaranShell/         Windows 11 우클릭 메뉴 확장 (C++/WinRT DLL)
├─ packaging/
│  ├─ msix/               Sparse Package 매니페스트, 패키지 자산
│  └─ certs/              공개 인증서 (개인 키는 커밋 금지)
├─ scripts/               빌드·패키징 스크립트
├─ spikes/                기술 검증 코드와 결과 (참고용)
└─ assets/
   └─ icons/              앱 아이콘 원본
```

## 기술 스택

Tauri 2 · Rust · TypeScript · React · CodeMirror 6 · C++/WinRT · NSIS + Sparse Package

## 라이선스

[MIT](LICENSE)
