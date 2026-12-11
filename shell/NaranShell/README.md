# shell/NaranShell

Windows 11 탐색기 우클릭 메뉴 확장 (C++ / WRL, `IExplorerCommand`). `NaranShell.cpp` 한 파일.

원칙: 메뉴 표시와 `naran.exe` 실행만 합니다. 파일을 읽지 않고, 모든 COM 진입점에서 예외를 잡습니다.

- 메뉴: 2개 선택 → "Naran으로 비교", 1개 선택 → "Naran ▸ 왼쪽으로 선택 / '이름'와 비교 / 선택 지우기" (파일·폴더 모두, 한국어/영어는 UI 언어로 결정)
- 실행: DLL과 같은 폴더의 `naran.exe compare "<왼쪽>" "<오른쪽>"`
- 상태: `HKCU\Software\Naran\Shell` (`PendingLeft` 등, 24시간 만료)
- 로그: `%LOCALAPPDATA%\Naran\logs\shell.log` (512KB 초과 시 `.old`로 교체). 호출 때마다 `GetState`까지 기록하려면 `HKCU\Software\Naran\Shell\Debug` (DWORD) = 1
- CLSID는 두 벌이고 모두 **절대 바꾸지 않습니다**.
  - 패키지용 두 개(`AppxManifest.xml`에서 참조): 새 메뉴, dllhost에서 실행
  - 기존 메뉴("추가 옵션 표시")용 두 개(`DllGetClassObject`가 같은 클래스로 연결, `naran-setup.ps1`이 HKCU에 등록): 탐색기 프로세스 안(in-proc)에서 실행 ([D-012](../../docs/00-decisions.md#d-012-기존-우클릭-메뉴추가-옵션-표시-hkcu-in-proc-clsid))

빌드: `scripts/build-shell.ps1` → `out\shell\NaranShell.dll`
설계: [../../docs/05-shell-integration.md](../../docs/05-shell-integration.md)
