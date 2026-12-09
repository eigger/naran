import { invoke } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";

type Info = { version: string; args: string[]; package_identity: string | null; exe: string };

const logEl = document.getElementById("log")!;
const log = (s: string) => { logEl.textContent += s + "\n"; };

async function showInfo() {
  const info = await invoke<Info>("info");
  document.getElementById("ver")!.textContent = "v" + info.version;
  const rows: [string, string][] = [
    ["실행 인자", info.args.length ? info.args.join("\n") : "(없음)"],
    ["패키지 ID", info.package_identity ?? "없음"],
    ["실행 파일", info.exe],
  ];
  const table = document.getElementById("info") as HTMLTableElement;
  for (const [k, v] of rows) {
    const tr = table.insertRow();
    tr.insertCell().textContent = k;
    tr.insertCell().textContent = v;
  }
}

document.getElementById("update")!.addEventListener("click", async () => {
  try {
    log("업데이트 확인 중…");
    const update = await check();
    if (!update) { log("최신 버전입니다."); return; }
    log(`새 버전 ${update.version} 발견. 내려받아 설치합니다.`);
    let got = 0;
    await update.downloadAndInstall((e) => {
      if (e.event === "Progress") got += e.data.chunkLength;
      if (e.event === "Finished") log(`내려받기 완료 (${Math.round(got / 1024)} KB). 설치 프로그램을 실행합니다.`);
    });
  } catch (e) {
    log("오류: " + String(e));
  }
});

void showInfo();
