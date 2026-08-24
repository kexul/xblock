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

  // 倒序显示最近记录。使用 textContent，避免推文上下文或自定义关键词被当作 HTML。
  const items = (s.logTail || []).slice().reverse();
  const fragment = document.createDocumentFragment();
  for (const it of items) {
    const row = document.createElement("div");
    row.className = it.ok ? "" : "err";
    const t = new Date(it.ts).toLocaleTimeString();
    let summary = `[${t}] ${it.screenName}${it.ok ? " ✓" : " ✗ " + (it.error || "")}`;
    if (it.reason) summary += ` · 命中：${it.reason}`;
    if (it.source) summary += `（${it.source}）`;
    row.textContent = summary;
    fragment.appendChild(row);

    if (it.context) {
      const context = document.createElement("div");
      context.className = "context";
      context.textContent = `↳ ${it.context}`;
      fragment.appendChild(context);
    }
  }
  logEl.replaceChildren(fragment);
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
