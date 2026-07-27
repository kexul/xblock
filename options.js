const kwEl = document.getElementById("kw");
const enabledEl = document.getElementById("enabled");
const emojiReplyEl = document.getElementById("emojiReply");
const statusEl = document.getElementById("status");
const saveBtn = document.getElementById("save");

function sendMsg(msg) {
  return new Promise((r) => chrome.runtime.sendMessage(msg, r));
}

async function load() {
  const cfg = await sendMsg({ type: "getConfig" });
  if (cfg) {
    kwEl.value = (cfg.keywords || []).join("\n");
    enabledEl.checked = !!cfg.enabled;
    emojiReplyEl.checked = cfg.blockEmojiReplies !== false;
  }
}

saveBtn.addEventListener("click", async () => {
  const keywords = kwEl.value
    .split(/\r?\n/)
    .map((k) => k.trim())
    .filter(Boolean);
  await sendMsg({ type: "setKeywords", keywords });
  await sendMsg({ type: "setEnabled", enabled: enabledEl.checked });
  await sendMsg({ type: "setBlockEmojiReplies", enabled: emojiReplyEl.checked });
  statusEl.textContent = "已保存 " + keywords.length + " 个关键词";
  setTimeout(() => (statusEl.textContent = ""), 2000);
});

load();
