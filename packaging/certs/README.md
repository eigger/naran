# packaging/certs

**공개 인증서 `naran.cer`만** 이 폴더에 둡니다. 설치 프로그램이 이 파일을 사용자 PC의 `LocalMachine\TrustedPeople`에 등록하고, 릴리스 빌드(`scripts/build-release.ps1`)가 서명 인증서(.pfx)와 같은 인증서인지 지문을 비교해 검사합니다.

- **개인 키(`.pfx`, `.key`, Tauri 업데이트 키)는 절대 커밋하지 않습니다.** 개인 키는 GitHub Environment `release`의 Secret과 오프라인 백업으로만 관리합니다 ([D-007](../../docs/00-decisions.md#d-007-코드-서명-자체-서명-인증서)).
- `naran.cer`는 아직 없습니다. 정식 인증서를 만든 뒤([07 문서](../../docs/07-packaging.md#인증서-최초-생성-한-번만)) 공개 부분만 이 폴더에 커밋합니다. 가짜 파일을 두지 않습니다.
- 개발용 인증서는 `scripts/new-dev-cert.ps1`로 만들며 `out\dev-cert\`(gitignore)에만 생깁니다. 로컬 테스트용이고 릴리스에 쓰지 않습니다.
- 인증서 주체는 반드시 `CN=Naran`입니다 (Sparse Package의 `Publisher`와 같아야 함). 바꾸면 사용자의 "앱 확장" 설정이 초기화됩니다.
