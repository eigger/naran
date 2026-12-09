# 07. 설치 및 배포 (Packaging & Distribution)

관련 결정: [D-004 배포](00-decisions.md#d-004-배포-github-releases-설치본), [D-005 Windows 11 전용](00-decisions.md#d-005-windows-11-전용), [D-006 설치 방식](00-decisions.md#d-006-설치-방식-setupexe--sparse-package), [D-007 서명](00-decisions.md#d-007-코드-서명-자체-서명-인증서)

## 목표

- **setup.exe 더블클릭 한 번으로 설치**: 앱 파일은 사용자 단위 설치(관리자 권한 불필요), 처음 설치할 때 인증서 등록만 관리자 권한 (일반 계정은 비밀번호 1회, 관리자 계정은 UAC 기본값에서 확인 창 없음)
- 검증 결과: [Spike 3](../spikes/03-installer/RESULT.md)
- **깔끔한 삭제**: "설정 > 앱"에서 삭제하면 파일과 메뉴 등록이 모두 제거됨
- **자동 업데이트**: GitHub Releases에서 새 버전 확인 후 설치
- Windows 11 새 우클릭 메뉴 등록 (Sparse Package로 패키지 ID 획득)

## 배포물 (GitHub Releases)

| 파일 | 용도 | 우선순위 |
|---|---|---|
| `Naran-Setup-x.y.z-x64.exe` | 주 설치 프로그램 | P0 |
| `Naran-Setup-x.y.z-arm64.exe` | ARM64 PC용 | P1 |
| `latest.json` + 서명 파일 | Tauri updater가 읽는 업데이트 정보 | P0 |
| `Naran-x.y.z-portable.zip` | 설치 없이 쓰기 (우클릭 메뉴 없음) | P2 |

winget 등록은 선택 사항입니다. 자체 서명 인증서로는 winget 정책을 통과하기 어려우므로, 정식 서명(SignPath 등)으로 바꾼 뒤 검토합니다.

## 설치 구성

```
%LOCALAPPDATA%\Naran\          (Tauri currentUser 기본 위치)
 ├─ naran.exe              Tauri 앱
 ├─ NaranShell.dll         우클릭 메뉴 확장
 ├─ NaranIdentity.msix     Sparse Package (매니페스트만 담은 작은 패키지)
 ├─ naran.cer              공개 인증서 (신뢰 등록용)
 └─ Assets\                아이콘
```

### 설치 단계 (NSIS 설치 스크립트)

1. Windows 버전 확인: 빌드 22621 미만이면 안내 후 종료
2. 설치 전 훅: 기존 `NaranShell.dll`이 탐색기에 올라가 잠겨 있을 수 있으므로 이름을 바꿔 둠 (`NaranShell.dll.<번호>.old`, 다음 설치 때 삭제)
3. 파일 복사 → `%LOCALAPPDATA%\Naran`
4. 인증서 신뢰 등록 (**이 단계만 관리자 권한**):
   - `naran.cer`가 `LocalMachine\TrustedPeople`에 이미 있으면 건너뜀 (업데이트 시 UAC 없음)
   - 없으면 상승된 권한으로 `certutil -addstore TrustedPeople naran.cer` 실행. 일반 계정은 관리자 비밀번호를 묻고, 관리자 계정은 UAC 기본값에서 확인 창 없이 승인됨 (`certutil`이 Windows 프로그램이라서). 그래서 설치 화면에 "Naran 인증서를 신뢰 목록에 등록합니다"를 표시
   - 거절하면: 5단계를 건너뛰고 기존 메뉴("추가 옵션 표시")에만 등록한 뒤 안내
5. Sparse Package 등록 (Spike 3은 PowerShell 사용, 제품은 앱 자체의 `PackageManager` API 호출 검토). 업데이트 때는 같은 명령이 새 버전으로 업그레이드함 (약 0.5초):
   ```powershell
   Add-AppxPackage -Path "$dir\NaranIdentity.msix" -ExternalLocation "$dir" -ForceUpdateFromAnyVersion
   ```
6. 시작 메뉴 바로가기 생성
7. `naran` 명령을 쓸 수 있도록 App Execution Alias 등록 (Sparse Package 매니페스트에 포함)
8. 마지막 화면: "탐색기 우클릭 첫 메뉴에 Naran 표시하기 (권장)" 체크박스. 체크하면 `ms-settings:personalization-contextmenu`를 열고 "앱 확장을 펼치고 Naran을 켜세요" 안내를 띄움. "앱 확장" 카드는 접힌 상태로 열리므로 안내에 "앱 확장을 눌러 펼치기"를 포함하고, 직접 찾아가는 경로(시작 → 설정 → 개인 설정 → 상황에 맞는 메뉴)도 함께 적음 ([D-008](00-decisions.md#d-008-앱-확장-첫-메뉴-표시-물어보고-설정-페이지를-연다)). 업데이트 설치 때는 표시하지 않음

### 삭제 단계

1. Sparse Package 등록 해제 (`Remove-AppxPackage`) → 우클릭 메뉴 즉시 사라짐
2. 파일 삭제
3. 셸 확장이 쓴 `HKCU\Software\Naran` 키 삭제
4. 설정 파일(`%APPDATA%\Naran`)은 "설정도 삭제" 체크 시에만 삭제
5. "인증서도 제거" 체크 시 `TrustedPeople`에서 인증서 제거 (관리자 권한). **체크박스 기본값은 끔**: 새 버전 설치본을 직접 실행하면 Tauri가 이전 버전 제거 프로그램을 일반 제거와 같은 방식으로 실행하므로, 질문 창으로 물으면 업그레이드 중에도 나타남 ([Spike 3 발견 2](../spikes/03-installer/RESULT.md))

## Sparse Package 매니페스트 (초안)

```xml
<Package ...>
  <Identity Name="Naran" Publisher="CN=Naran" Version="x.y.z.0" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>Naran</DisplayName>
    <PublisherDisplayName>Naran</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
    <uap10:AllowExternalContent>true</uap10:AllowExternalContent>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.22621.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Applications>
    <Application Id="Naran" Executable="naran.exe" uap10:TrustLevel="mediumIL" uap10:RuntimeBehavior="win32App">
      <Extensions>
        <!-- 우클릭 메뉴 등록: 05 문서 참고 -->
        <!-- App Execution Alias: naran -->
      </Extensions>
    </Application>
  </Applications>
</Package>
```

- `Publisher`는 서명 인증서의 주체(Subject) `CN=Naran`과 정확히 같아야 합니다.
- `Version`은 앱 버전과 맞춥니다 (네 자리, 마지막은 0).

## 빌드 파이프라인 (GitHub Actions)

```
1. cargo build --release (naran-core, Tauri 앱)       → naran.exe
2. msbuild shell/NaranShell (Release, x64 / ARM64)   → NaranShell.dll
3. makeappx pack (매니페스트 + 자산만)                → NaranIdentity.msix
4. Secret에서 .pfx 복원 → 서명: naran.exe, NaranShell.dll, NaranIdentity.msix
5. tauri build (NSIS 번들, 3번과 4번 결과물 포함)      → Naran-Setup-x.y.z.exe
6. 서명: setup.exe → 임시 .pfx 삭제
7. Tauri updater 서명 → latest.json 생성
8. GitHub Release 초안 생성 후 업로드
```

- GitHub에서 릴리스나 프리릴리스를 게시하면 워크플로가 실행됩니다. 서명 단계는 GitHub Environment `release`에서만 Secret에 접근합니다.
- Tauri 번들러의 NSIS 템플릿에 설치/삭제 훅을 추가해 3·4단계 결과물을 등록합니다.

## GitHub Actions

- `main`으로 보내는 PR과 `main` 푸시에서 Rust 검사·테스트와 프런트엔드 테스트·빌드를 실행합니다.
- GitHub Releases에서 릴리스 또는 프리릴리스를 게시합니다. 태그는 `Cargo.toml`의 워크스페이스 버전과 일치해야 하고, 대상 커밋은 `main`에 포함되어야 합니다. 워크플로는 해당 태그를 검증한 후 `release` 환경에서 x64 설치 파일, 서명 파일과 `latest.json`을 만들어 이미 게시된 릴리스에 첨부합니다. 첨부 파일은 빌드가 끝나면 표시됩니다.
- Dependabot은 Cargo, npm, GitHub Actions 의존성을 매주 확인합니다. Dependabot PR은 `main`의 필수 CI가 통과하면 스쿼시 방식으로 병합되고 PR 브랜치는 삭제됩니다.
- GitHub Actions 정책은 `.github/workflows/dependabot-auto-merge.yml`에만 `pull_request_target` 이벤트를 허용합니다. 해당 워크플로는 같은 저장소의 Dependabot PR에 자동 병합을 설정합니다.

## 자동 업데이트 계획

현재 설치 파일 빌드에는 업데이트 배포용 서명과 메타데이터 생성 경로가 있습니다. 앱에서 업데이트를 확인하고 설치하는 기능은 로드맵에 있습니다.

- **Tauri updater 플러그인**을 사용합니다. 업데이트 정보(`latest.json`)는 GitHub Releases에 올립니다.
- 업데이트 파일은 Tauri 자체 서명 키(코드 서명과 별개, 무료)로 서명하고 앱이 검증합니다.
- 업데이트는 새 setup.exe를 `/P /UPDATE`(진행 표시만, 질문 없음)로 실행하는 방식이며, 설치 훅이 Sparse Package를 새 버전으로 다시 등록합니다. 인증서가 이미 신뢰되어 있으므로 관리자 권한이 필요 없습니다.
- 패키지 이름과 게시자(`CN=Naran`)가 같으면 업데이트·재설치 후에도 "앱 확장" 켜짐 설정이 유지됩니다.
- `latest.json`은 BOM 없는 UTF-8로 만듭니다.
- 설정에서 "자동 확인 끄기"를 지원합니다 (개인정보 요구사항 N8).

## 코드 서명

결정과 근거: [D-007](00-decisions.md#d-007-코드-서명-자체-서명-인증서)

| 대상 | 서명 | 이유 |
|---|---|---|
| `NaranIdentity.msix` | 자체 서명 (**필수**) | 신뢰된 서명이 없으면 등록 자체가 실패 |
| `setup.exe`, `naran.exe`, `NaranShell.dll` | 자체 서명 | 위조 방지. SmartScreen 경고는 처음 설치 시 1회 남음 |
| 업데이트 파일 | Tauri updater 키 | 앱이 업데이트 파일을 검증 |

### 키 보관

| Secret 이름 | 내용 |
|---|---|
| `SIGNING_PFX_BASE64` | 개인 키 인증서(.pfx)를 Base64로 변환한 값 |
| `SIGNING_PFX_PASSWORD` | .pfx 비밀번호 |
| `TAURI_SIGNING_PRIVATE_KEY` | Tauri 업데이트 서명 개인 키 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Tauri 키 비밀번호 |

- 모든 Secret은 GitHub Environment `release`에 등록합니다.
- 공개 인증서 `naran.cer`는 저장소 `packaging/certs/`에 커밋합니다.
- **원본 .pfx, 비밀번호, Tauri 키는 오프라인에도 백업합니다** (GitHub Secrets는 다시 꺼내 볼 수 없음).

### 인증서 최초 생성 (한 번만)

```powershell
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=Naran" `
  -KeyUsage DigitalSignature -KeyExportPolicy Exportable `
  -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(20) `
  -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}")
Export-PfxCertificate -Cert $cert -FilePath naran.pfx -Password (Read-Host -AsSecureString "비밀번호")
Export-Certificate    -Cert $cert -FilePath naran.cer
[Convert]::ToBase64String([IO.File]::ReadAllBytes("naran.pfx")) | Set-Clipboard   # → SIGNING_PFX_BASE64
```

> 개발 PC에서 테스트할 때도 같은 방식으로 `naran.cer`를 `TrustedPeople`에 등록합니다.

## 버전 규칙

- 앱 버전: SemVer `MAJOR.MINOR.PATCH` (예: `0.3.1`)
- 패키지 버전: `MAJOR.MINOR.PATCH.0`
- 한 곳(`Cargo.toml` 워크스페이스 버전)에서 관리하고 빌드 스크립트가 매니페스트와 `tauri.conf.json`에 반영

## Git 연동 계획

```ini
[diff]
    tool = naran
[difftool "naran"]
    cmd = naran compare \"$LOCAL\" \"$REMOTE\" --wait
[merge]
    tool = naran
[mergetool "naran"]
    cmd = naran merge \"$BASE\" \"$LOCAL\" \"$REMOTE\" -o \"$MERGED\" --wait
    trustExitCode = true
```
