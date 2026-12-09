# assets/icons

`naran.png`는 앱 아이콘 원본입니다. 초록색 추가 줄과 빨간색 삭제 줄을 위아래로 배치했습니다.

저장소 루트에서 아래 명령으로 Tauri 아이콘과 MSIX 타일을 다시 생성합니다.

```powershell
npm --prefix app/ui ci
./scripts/new-identity-assets.ps1
```
