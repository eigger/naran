# assets/icons

`naran.svg`는 앱 아이콘의 벡터 원본이며, `naran.png`는 이를 기반으로 생성한 `1024x1024` 래스터 마스터입니다. 네이비 배경 위에 초록색 추가(`+`) 줄과 빨간색 삭제(`-`) 줄을 위아래로 배치했습니다.

저장소 루트에서 아래 명령으로 마스터 PNG, 플랫폼별 Tauri 아이콘(`icon.ico`, `icon.icns`, PNG), MSIX 타일 자산을 함께 다시 생성합니다.

```powershell
npm --prefix app/ui ci
./scripts/new-identity-assets.ps1
```
