// content script：检测 timeline 推文 -> 关键词匹配 -> 模拟点击 Block 菜单 -> 隐藏 DOM


// 用户名合法字符集，用于从 DOM 的 a[href] 里识别 profile 链接
const SCREEN_NAME_RE = /^[A-Za-z0-9_]{1,15}$/;
// 排除一些路径型 href，避免误判为 profile
const RESERVED_PATHS = new Set([
  "home", "explore", "notifications", "messages", "compose", "settings",
  "search", "i", "hashtag", "tos", "privacy"
]);

let config = { enabled: true, keywords: [], blockEmojiReplies: true };
let scanTimer = null;

function sendMsg(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
}

// ===== UI 点击式 block（不依赖 queryId，最可靠）=====

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 在 document 里等满足 test 的元素出现，最多等 timeout
function waitFor(cond, timeout, interval) {
  return new Promise(function (resolve) {
    const t0 = Date.now();
    (function tick() {
      let v = null;
      try { v = cond(); } catch (e) {}
      if (v) return resolve(v);
      if (Date.now() - t0 >= timeout) return resolve(null);
      setTimeout(tick, interval || 80);
    })();
  });
}

// 点一个元素并确保它真正被点击（兼容被遮挡）
function clickEl(el) {
  if (!el) return false;
  try { el.click(); return true; } catch (e) { return false; }
}

// 按下 Escape 关闭可能残留的菜单 / 弹层
function pressEscape() {
  try { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true })); } catch (e) {}
}

// 通过摣开推文菜单点 Block 走 X 自身流程屏蔽作者
async function blockUserViaUI(article, screenName) {
  // 1. 推文里的 “⋯” 菜单按钮
  const caret = article.querySelector('[data-testid="caret"]');
  if (!caret) throw new Error("no caret menu button on tweet");
  clickEl(caret);

  // 2. 等菜单出现，且里面的 Block 项可见
  const blockItem = await waitFor(function () {
    const items = document.querySelectorAll('[data-testid="block"]');
    for (const it of items) {
      if (it.offsetParent !== null) return it;
    }
    return null;
  }, 3000);
  if (!blockItem) {
    pressEscape();
    // 菜单里若是 Unblock，说明该账号其实已 block（记录丢/手动 block 过）
    const unblock = document.querySelector('[data-testid="unblock"]');
    if (unblock) { const e = new Error("already blocked"); e.alreadyBlocked = true; throw e; }
    throw new Error("block 项未出现 (菜单结构变 / 自己的推文)");
  }

  // 点 Block 项 -> 弹出确认框
  clickEl(blockItem);

  // 3. 等确认按钮
  const confirmBtn = await waitFor(function () {
    const btns = document.querySelectorAll('[data-testid="confirmationSheetConfirm"]');
    for (const b of btns) {
      if (b.offsetParent !== null) return b;
    }
    return null;
  }, 3000);
  if (!confirmBtn) { pressEscape(); throw new Error("确认框未出现"); }

  // 4. 点确认
  clickEl(confirmBtn);

  // 5. 等确认框消失 = block 完成
  const gone = await waitFor(function () {
    const btns = document.querySelectorAll('[data-testid="confirmationSheetConfirm"]');
    for (const b of btns) if (b.offsetParent !== null) return false;
    return true;
  }, 4000);
  if (!gone) throw new Error("确认框未关闭");
  return true;
}

// 串行队列，避免并发 block 请求触发 X 限流
let queueTail = Promise.resolve();
function enqueue(task) {
  const run = queueTail.then(task, task);
  // 防止链中某个异常中断后续
  queueTail = run.catch(() => {});
  return run;
}

// 识别 profile username：a[href="/xxx"] 且 xxx 是合法 screen name
function getScreenName(article) {
  const links = article.querySelectorAll('a[href^="/"]');
  for (const a of links) {
    const name = a.getAttribute("href").slice(1);
    if (SCREEN_NAME_RE.test(name) && !RESERVED_PATHS.has(name.toLowerCase())) {
      return name;
    }
  }
  return null;
}

// 取推文相关文本：正文 + 用户名区域(含显示名与 @screenName) + 链接卡片标题
function getTweetTexts(article) {
  let tweetText = "";
  const tNodes = article.querySelectorAll('[data-testid="tweetText"]');
  for (const n of tNodes) tweetText += " " + n.textContent;

  let userText = "";
  const userNameNode = article.querySelector('[data-testid="User-Name"]');
  if (userNameNode) userText = userNameNode.textContent;

  let cardText = "";
  const cardNode = article.querySelector('[data-testid="card.wrapper"]');
  if (cardNode) cardText = cardNode.textContent;

  return (tweetText + " " + userText + " " + cardText)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function matchKeyword(text, keywords) {
  for (const kw of keywords) {
    const k = kw.toLowerCase();
    if (k && text.includes(k)) return kw;
  }
  return null;
}

// 判定该推文是否为「纯 emoji 回复」：本身是 reply 且正文去 emoji 后无可见文字
function isPureEmojiReply(article) {
  // reply 上下文标识：X 英文 "Replying to"，中文界面 "回复"
  const ctx = article.textContent || "";
  if (!/Replying\s+to|^\s*回复(给)?\s*@/m.test(ctx)) return false;
  // 正文 (多个 [data-testid="tweetText"] 节点拼接)
  const nodes = article.querySelectorAll('[data-testid="tweetText"]');
  let body = "";
  for (const n of nodes) body += n.textContent;
  // 剥离所有 RGI emoji，再看剩有无可见文字
  const stripped = body.replace(/\p{RGI_Emoji}/gv, "");
  // 剥空白与零宽 / 软连字符
  const rest = stripped.replace(/[\s\u200b-\u200f\ufeff\u00ad\u2060]/g, "");
  return rest.length === 0 && body.trim().length > 0;
}

function hideTweet(article) {
  article.dataset.xcleanerHidden = "1";
  article.style.display = "none";
}

// 处理单条推文
async function processTweet(article) {
  if (article.dataset.xcleanerHidden === "1") return;
  if (article.dataset.xcleanerScanned === "1") return;

  // 跳过被嵌套的 quote tweet article（外层 article 会处理整条的文本）
  if (article.parentElement && article.parentElement.closest('article[data-testid="tweet"]')) {
    article.dataset.xcleanerScanned = "1";
    return;
  }

  if (!config.enabled) {
    article.dataset.xcleanerScanned = "1";
    return;
  }
  if (config.keywords.length === 0 && !config.blockEmojiReplies) {
    article.dataset.xcleanerScanned = "1";
    return;
  }

  const screenName = getScreenName(article);
  if (!screenName) {
    article.dataset.xcleanerScanned = "1";
    return;
  }

  const text = getTweetTexts(article);
  let reason = matchKeyword(text, config.keywords);
  if (!reason && config.blockEmojiReplies && isPureEmojiReply(article)) {
    reason = "纯emoji回复";
  }
  if (!reason) {
    article.dataset.xcleanerScanned = "1";
    return;
  }

  // 命中关键词 -> 先问 background 是否需要跳过（已 block 或冷却中）
  const check = await sendMsg({ type: "shouldBlock", screenName });
  if (check && check.skip) {
    if (check.status === "ok") {
      hideTweet(article);
    } else {
      // failed 冷却中：保留可见，不标记 scanned，等过冷却后重试
    }
    return;
  }

  // 入串行队列执行 block（UI 点击式）
  enqueue(async () => {
    // 出队执行前再查一次：等待期间可能已被另一条推文 block 掉了
    const recheck = await sendMsg({ type: "shouldBlock", screenName });
    if (recheck && recheck.skip) {
      if (recheck.status === "ok") hideTweet(article);
      return;
    }
    try {
      await blockUserViaUI(article, screenName);
      await sendMsg({
        type: "recordBlock",
        screenName,
        reason,
        ok: true
      });
      hideTweet(article);
    } catch (e) {
      if (e && e.alreadyBlocked) {
        // 实际已 block，视为成功
        await sendMsg({ type: "recordBlock", screenName, reason, ok: true });
        hideTweet(article);
        return;
      }
      const err = String(e && e.message ? e.message : e);
      await sendMsg({
        type: "recordBlock",
        screenName,
        reason,
        ok: false,
        error: err
      });
      // 失败：不标记 scanned，不隐藏，等待冷却后重试
    }
  });
}

function scanAll() {
  const articles = document.querySelectorAll('article[data-testid="tweet"]');
  articles.forEach((a) => processTweet(a));
}

function scheduleScan() {
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scanAll();
  }, 250);
}

// 关键词变化时清除已扫描标记，让新关键词对所有推文重新生效
function clearScannedMarks() {
  document
    .querySelectorAll('article[data-testid="tweet"][data-xcleaner-scanned]')
    .forEach((a) => delete a.dataset.xcleanerScanned);
}

async function loadConfig() {
  const cfg = await sendMsg({ type: "getConfig" });
  if (cfg) {
    const oldKw = JSON.stringify(config.keywords);
    const oldEmoji = config.blockEmojiReplies;
    config.enabled = cfg.enabled;
    config.keywords = cfg.keywords || [];
    config.blockEmojiReplies = cfg.blockEmojiReplies !== false;
    if (JSON.stringify(config.keywords) !== oldKw || oldEmoji !== config.blockEmojiReplies) clearScannedMarks();
  }
}

// 监听 storage 变化（options 页改动时同步）
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.xcleaner_state) return;
  const next = changes.xcleaner_state.newValue;
  if (!next) return;
  const oldKw = JSON.stringify(config.keywords);
  const oldEmoji = config.blockEmojiReplies;
  config.enabled = next.enabled;
  config.keywords = next.keywords || [];
  config.blockEmojiReplies = next.blockEmojiReplies !== false;
  if (JSON.stringify(config.keywords) !== oldKw || oldEmoji !== config.blockEmojiReplies) clearScannedMarks();
  scheduleScan();
});

// 启动：拉配置 + 装观察者 + 立即扫一轮
loadConfig().then(() => {
  const mo = new MutationObserver(() => scheduleScan());
  mo.observe(document.body, { childList: true, subtree: true });
  scanAll();
});
