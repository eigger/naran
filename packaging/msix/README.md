# packaging/msix

Sparse Package(`NaranIdentity.msix`) 구성 파일입니다. 앱 파일은 담지 않고 매니페스트와 자산만 담아, setup.exe가 설치한 `naran.exe`와 `NaranShell.dll`에 패키지 ID를 부여합니다.

- `AppxManifest.xml`: 우클릭 메뉴 확장(`IExplorerCommand` 2개), COM surrogate 등록. `__VERSION__`은 `scripts/pack-identity.ps1`이 `x.y.z.0`으로 바꿉니다.
- `Assets/`: 임시 로고 (`scripts/new-identity-assets.ps1`로 생성, 나중에 실제 아트워크로 교체)

**바꾸면 안 되는 것**: `Identity Name="Naran"`, `Publisher="CN=Naran"`, 두 CLSID. 바꾸면 사용자의 "앱 확장" 설정이 초기화됩니다.

빌드: `scripts/pack-identity.ps1` → `out\identity\NaranIdentity.msix`
설계: [../../docs/07-packaging.md](../../docs/07-packaging.md)
