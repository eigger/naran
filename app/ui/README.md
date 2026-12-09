# app/ui

프론트엔드 (TypeScript + React + Vite, WebView2에서 실행).

- 화면: 파일 비교, 폴더 비교, 시작 화면, 설정
- 편집기: CodeMirror 6 + `@codemirror/merge`

설계: [../../docs/04-ui-design.md](../../docs/04-ui-design.md)

React 오류 경계는 각 탭의 렌더링 및 동기 effect 오류를 격리합니다. 동기 DOM 이벤트 핸들러 오류와 비동기 오류(거부된 Promise, 타이머 등)는 오류 경계가 포착하지 않으므로 발생한 곳에서 처리해야 합니다.

데스크톱 앱은 저장된 테마를 적용한 첫 화면이 준비되면 네이티브 창을 표시합니다. 프런트엔드가 시작 신호를 보내지 못하면 10초 후 저장된 테마를 바탕으로 창을 표시합니다.
