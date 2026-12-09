# scripts

빌드와 패키징 스크립트 (Windows PowerShell 5 호환). 모든 산출물은 `out\`(gitignore)에 생깁니다.

| 스크립트 | 역할 |
|---|---|
| `build-shell.ps1` | `NaranShell.dll` 빌드 (MSVC, 로그: `out\shell\build.log`) |
| `pack-identity.ps1` | Sparse Package 패키징과 서명 → `out\identity\NaranIdentity.msix` |
| `build-release.ps1` | 전체 릴리스 빌드: DLL → 서명 → 패키지 → `tauri build` → `out\release\` (setup.exe, .sig, latest.json) |
| `sign-file.ps1` | 파일 서명 (Tauri `signCommand`와 빌드 스크립트가 사용) |
| `new-dev-cert.ps1` | 버려도 되는 개발용 자체 서명 인증서 생성 (`out\dev-cert\`). 신뢰 저장소는 건드리지 않음 |
| `new-identity-assets.ps1` | 아이콘 원본에서 앱 `.ico`와 Sparse Package PNG 생성 |

서명 입력: `-PfxPath/-PfxPassword` 또는 환경 변수 `NARAN_PFX_PATH`, `NARAN_PFX_PASSWORD`. 로컬 테스트는 `build-release.ps1 -DevCert`.

설계: [../docs/07-packaging.md](../docs/07-packaging.md)
