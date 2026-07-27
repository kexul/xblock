const enabledEl = document.getElementById("enabled");
const okCountEl = document.getElementById("okCount");
const failCountEl = document.getElementById("failCount");
const logEl = document.getElementById("log");

function sendMsg(msg) {
  return new Promise((r) => chrome.runtime.sendMessage(msg, r));
}

async function refresh() {
  const s = await sendMsg({ type: "getStats" });
  if (!s) return;
  enabledEl.checked = !!s.enabled;
  okCountEl.textContent = s.okCount;
  failCountEl.textContent = s.failedCount;
  // 倒序显示最近记录
  const items = (s.logTail || []).slice().reverse();
  logEl.innerHTML = items
    .map((it) => {
      const t = new Date(it.ts).toLocaleTimeString();
      const cls = it.ok ? "" : "err";
      const tail = it.screenName + (it.ok ? " ✓" : " ✗ " + (it.error || ""));
      return `<div class="${cls}">[${t}] ${tail}</div>`;
    })
    .join("");
}

enabledEl.addEventListener("change", async () => {
  await sendMsg({ type: "setEnabled", enabled: enabledEl.checked });
  refresh();
});

document.getElementById("opts").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});
document.getElementById("refresh").addEventListener("click", refresh);

refresh();
