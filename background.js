// service worker：负责存储、去重、日志，以及给 content script 提供状态查询

const STORAGE_KEY = "xcleaner_state";
const DEFAULT_KEYWORDS = [
  "nsfw",
  "18+",
  "onlyfans",
  "link in bio",
  "dm me",
  "nudes",
  "lewd",
  "horny"
];
const FAILED_COOLDOWN_MS = 5 * 60 * 1000; // 失败后 5 分钟内不重试同一账号
const BLOCKED_CAP = 10000; // blocked map 上限
const LOG_CAP = 2000; // 日志上限

async function getState() {
  const raw = await chrome.storage.local.get(STORAGE_KEY);
  if (raw[STORAGE_KEY]) return raw[STORAGE_KEY];
  const init = {
    enabled: true,
    keywords: DEFAULT_KEYWORDS.slice(),
    blockEmojiReplies: true,
    blocked: {}, // screen_name -> { ts, status: 'ok'|'failed', reason }
    log: [] // { ts, screenName, reason, ok, error }
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: init });
  return init;
}

async function saveState(state) {
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
}

// 滚动淘汰，保持 blocked / log 在上限内
function trim(state) {
  const entries = Object.entries(state.blocked);
  if (entries.length > BLOCKED_CAP) {
    entries.sort((a, b) => a[1].ts - b[1].ts);
    for (let i = 0; i < entries.length - BLOCKED_CAP; i++) {
      delete state.blocked[entries[i][0]];
    }
  }
  if (state.log.length > LOG_CAP) {
    state.log = state.log.slice(state.log.length - LOG_CAP);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await getState();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const state = await getState();
    switch (msg && msg.type) {
      case "getConfig": {
        sendResponse({ enabled: state.enabled, keywords: state.keywords, blockEmojiReplies: state.blockEmojiReplies });
        break;
      }
      case "shouldBlock": {
        // 返回是否跳过 + 当前状态
        const entry = state.blocked[msg.screenName];
        let skip = false;
        let status = null;
        if (entry) {
          status = entry.status;
          if (entry.status === "ok") {
            skip = true;
          } else if (
            entry.status === "failed" &&
            Date.now() - entry.ts < FAILED_COOLDOWN_MS
          ) {
            skip = true;
          }
        }
        sendResponse({ skip, status });
        break;
      }
      case "recordBlock": {
        const { screenName, reason, source, context, ok, error } = msg;
        state.blocked[screenName] = {
          ts: Date.now(),
          status: ok ? "ok" : "failed",
          reason,
          source: source || null,
          context: context || null
        };
        state.log.push({
          ts: Date.now(),
          screenName,
          reason,
          source: source || null,
          context: context || null,
          ok,
          error: error || null
        });
        trim(state);
        await saveState(state);
        sendResponse({ ok: true });
        break;
      }
      case "getStats": {
        const okCount = Object.values(state.blocked).filter(
          (e) => e.status === "ok"
        ).length;
        const failedCount = Object.values(state.blocked).filter(
          (e) => e.status === "failed"
        ).length;
        sendResponse({
          enabled: state.enabled,
          okCount,
          failedCount,
          logTail: state.log.slice(-20)
        });
        break;
      }
      case "setEnabled": {
        state.enabled = !!msg.enabled;
        await saveState(state);
        sendResponse({ enabled: state.enabled });
        break;
      }
      case "setKeywords": {
        state.keywords = (msg.keywords || [])
          .map((k) => (typeof k === "string" ? k.trim() : ""))
          .filter(Boolean);
        await saveState(state);
        sendResponse({ keywords: state.keywords });
        break;
      }
      case "setBlockEmojiReplies": {
        state.blockEmojiReplies = !!msg.enabled;
        await saveState(state);
        sendResponse({ blockEmojiReplies: state.blockEmojiReplies });
        break;
      }
      default:
        sendResponse({ error: "unknown" });
    }
  })();
  return true; // 异步响应
});
