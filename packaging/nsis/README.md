# packaging/nsis

Tauri NSIS 설치 프로그램 훅 (`bundle.windows.nsis.installerHooks`).

- `hooks.nsh`: 설치/업데이트/제거 순서 (잠긴 DLL 이름 바꾸기, 인증서 신뢰, Sparse Package 등록, 첫 설치 때 설정 안내 페이지, 제거 때 인증서 제거 체크박스). **UTF-8 BOM 필수** (NSIS가 한글을 읽으려면).
- `naran-setup.ps1`: 훅이 호출하는 보조 스크립트 (`cert-check`, `cert-thumb`, `register`, `unregister`, `classic-register`, `classic-unregister`). 로그는 `%LOCALAPPDATA%\Naran\logs\setup.log`.

설계: [../../docs/07-packaging.md](../../docs/07-packaging.md)
