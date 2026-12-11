# Naran (나란)

<img src="assets/icons/naran.png" alt="Naran 앱 아이콘" width="96">

[![CI](https://github.com/eigger/naran/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/eigger/naran/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/eigger/naran?label=Release)](https://github.com/eigger/naran/releases/latest)
[![Windows 11 x64](https://img.shields.io/badge/Windows%2011-x64-0078D4)](#windows)
[![macOS](https://img.shields.io/badge/macOS-universal-555555)](#macos)
[![Linux](https://img.shields.io/badge/Linux-x86__64-555555)](#linux-x86_64)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Sponsor](https://img.shields.io/badge/Sponsor-eigger-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/eigger)

Windows 11, macOS, Linux에서 두 파일이나 폴더를 나란히 비교하는 도구입니다. 텍스트 차이를 살펴보고 양쪽을 편집하거나, 필요한 변경 블록만 복사해 저장할 수 있습니다.

## 주요 기능

- **텍스트 비교** · 마지막으로 선택한 좌우·통합 보기 복원, 줄과 단어 단위 강조, 변경 없는 부분 접기, 차이 미니맵
- **편집과 저장** · 변경 블록 복사, 실행 취소, 외부 수정 충돌 확인, 인코딩·줄바꿈 유지, UTF-8·UTF-16·CP949 자동 감지
- **폴더 비교** · 크기·수정 시간 또는 실제 내용으로 판정, C#·C++·MFC 등 파일 필터 프리셋, `*.cs; *.xaml`처럼 편집 가능한 패턴, 마지막 패턴과 결과 필터 복원
- **파일 관리자 통합 (Windows 탐색기, macOS Finder)** · 두 항목을 선택해 비교하거나 한 항목을 왼쪽으로 지정한 후 다른 항목과 비교
- **화면 설정** · 한국어·영어, 라이트·다크·시스템 테마

## 설치

[![Windows 11 x64 다운로드](https://img.shields.io/badge/Windows%2011%20x64-설치%20파일%20(.exe)-0078D4?style=for-the-badge&logo=windows11&logoColor=white)](https://github.com/eigger/naran/releases/latest/download/Naran-Setup-x64.exe)
[![macOS Universal 다운로드](https://img.shields.io/badge/macOS%20Universal-Apple%20Silicon%20%2F%20Intel%20(.dmg)-111111?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/eigger/naran/releases/latest/download/Naran-macos-universal.dmg)
[![Linux AppImage 다운로드](https://img.shields.io/badge/Linux%20x86__64-AppImage-E95420?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/eigger/naran/releases/latest/download/Naran-linux-x86_64.AppImage)
[![Linux deb 다운로드](https://img.shields.io/badge/Debian%20%2F%20Ubuntu-.deb-A81D33?style=for-the-badge&logo=debian&logoColor=white)](https://github.com/eigger/naran/releases/latest/download/Naran-linux-x86_64.deb)
[![Linux rpm 다운로드](https://img.shields.io/badge/Fedora%20%2F%20openSUSE-.rpm-51A2DA?style=for-the-badge&logo=fedora&logoColor=white)](https://github.com/eigger/naran/releases/latest/download/Naran-linux-x86_64.rpm)

위 버튼을 누르면 최신 정식 릴리스가 바로 내려받아집니다. 전체 버전 목록은 [GitHub Releases](https://github.com/eigger/naran/releases)에서 확인할 수 있으며, 앱의 **설정**에서도 새 정식 버전을 확인할 수 있습니다. 개발 빌드와 서명 방법은 [설치 및 배포 문서](docs/07-packaging.md)에 있습니다.

### Windows

지원 환경은 Windows 11 22H2 이상 x64입니다. x64 설치 파일(`Naran-Setup-x.y.z-x64.exe`)을 실행합니다.

### macOS

Apple Silicon과 Intel 모두 쓸 수 있는 Universal `.dmg`(`Naran-X.Y.Z-macos-universal.dmg`)를 열어 Naran을 응용 프로그램 폴더로 옮깁니다. Apple 공증을 받지 않았으므로 처음 실행할 때 Gatekeeper 경고가 뜹니다. 다음 중 한 가지로 열 수 있습니다.

- Naran을 우클릭(Control-클릭)하고 **열기**를 선택합니다.
- 시스템 설정 → 개인정보 보호 및 보안에서 **확인 없이 열기**를 누릅니다.
- 터미널에서 격리 속성을 제거합니다.

```bash
xattr -dr com.apple.quarantine /Applications/Naran.app
```

Finder 우클릭 메뉴는 Naran의 **설정 → Finder 통합**에서 설치합니다. 설치하면 우클릭 → **빠른 동작** 아래에 **Naran으로 비교**가 생깁니다. 보이지 않으면 시스템 설정 → 개인정보 보호 및 보안 → 확장 프로그램 → Finder에서 켭니다.

### Linux x86_64

Ubuntu 22.04 / Debian 12 이상을 기준으로 하며 WebKitGTK 4.1이 필요합니다.

```bash
# AppImage (자동 업데이트 지원)
chmod +x Naran-*-linux-x86_64.AppImage
./Naran-*-linux-x86_64.AppImage

# Debian, Ubuntu
sudo apt install ./Naran-*-linux-x86_64.deb

# Fedora, openSUSE 등
sudo dnf install ./Naran-*-linux-x86_64.rpm
```

`.deb`와 `.rpm`은 앱 안에서 자동 업데이트하지 않습니다. 새 버전은 릴리스 페이지에서 받아 주세요. NVIDIA 그래픽에서 창이 흰 화면으로 나오면 환경 변수를 지정해 실행합니다.

```bash
WEBKIT_DISABLE_DMABUF_RENDERER=1 ./Naran-*-linux-x86_64.AppImage
```

문제가 있으면 [이슈](https://github.com/eigger/naran/issues/new/choose)로 알려 주세요. OS 버전, 배포판, 그래픽 카드 정보가 큰 도움이 됩니다. 파일 관리자 통합은 Windows 탐색기와 macOS Finder(빠른 동작)에서 지원하고, Linux는 아직 없습니다.

### 사용

Windows 11에서는 탐색기에서 비교할 파일 또는 폴더 두 개를 선택하고 **Naran으로 비교**를 실행합니다. Windows 버전에 따라 상황에 맞는 메뉴의 **앱 확장** 아래에 표시될 수 있고, **추가 옵션 표시**(Shift+F10) 메뉴에도 나타납니다. macOS에서는 Finder에서 우클릭 → **빠른 동작** → **Naran으로 비교**를 실행합니다. 앱 안에서 경로를 입력하거나 끌어다 놓아도 됩니다.

Naran이 실행 중일 때 새 폴더 비교는 별도 창으로 열립니다. 파일 비교는 현재 비교에 사용한 창에 탭으로 열리며, 탐색기에서 요청한 파일은 기본 창에 열립니다.

```powershell
naran.exe compare 'C:\before\config.json' 'C:\after\config.json'
naran.exe compare 'C:\before' 'C:\after'
```

## 단축키

| 동작 | 키 |
| --- | --- |
| 다음 / 이전 차이 | `Ctrl+N` / `Ctrl+P` |
| 현재 텍스트 블록을 오른쪽 / 왼쪽에 복사 | `Ctrl+R` / `Ctrl+L` |
| 텍스트 또는 파일 이름 찾기 | `Ctrl+F` |
| 저장 / 모두 저장 | `Ctrl+S` / `Ctrl+Shift+S` |
| 다시 비교 | `F5` |
| 새 탭 / 탭 닫기 | `Ctrl+T` / `Ctrl+W` |
| 파일 비교 탭 닫기 | `Esc` |

## 개발

공통으로 Rust stable과 Node.js 24가 필요합니다. 저장소 루트에서 실행합니다.

- Windows: Visual Studio C++ 빌드 도구, Windows SDK, WebView2
- macOS: Xcode Command Line Tools
- Linux: WebKitGTK 4.1 개발 패키지

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
  librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev build-essential pkg-config
```

탐색기 우클릭 메뉴 DLL(`shell/NaranShell`)과 Sparse Package(MSIX)는 Windows에서만 빌드합니다.

```powershell
npm --prefix app/ui ci
npm --prefix app/ui run tauri -- dev
```

```powershell
cargo test --locked --workspace
npm --prefix app/ui test
npm --prefix app/ui run build
```

[CI](https://github.com/eigger/naran/actions/workflows/ci.yml)는 Windows, macOS, Ubuntu에서 Rust·프런트엔드 검사와 테스트를 실행합니다. 릴리스 단계에서는 서명한 Windows 설치 파일과 macOS·Linux 패키지를 빌드합니다. [아키텍처](docs/03-architecture.md) · [화면과 단축키](docs/04-ui-design.md) · [설치 및 배포](docs/07-packaging.md) · [로드맵](docs/08-roadmap.md)

## 라이선스

[MIT](LICENSE)
