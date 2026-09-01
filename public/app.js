const STORAGE_KEY = "positiveSavings.records.v1";
const VOICE_REPLY_KEY = "positiveSavings.voiceReply.v1";
const FILTERS = ["all", "health", "relation", "savings"];

const accountMeta = {
  health: {
    label: "健康账户",
    short: "健康",
    countId: "healthCount",
    words: [
      "运动",
      "跑步",
      "散步",
      "走路",
      "健身",
      "拉伸",
      "瑜伽",
      "睡",
      "早睡",
      "午睡",
      "休息",
      "喝水",
      "饮食",
      "蔬菜",
      "水果",
      "体检",
      "看病",
      "牙",
      "药",
      "冥想",
      "呼吸",
      "晒太阳",
      "不熬夜",
      "少糖",
      "少油",
    ],
    meaning:
      "这是在给未来的身体存一笔耐心。你没有要求自己一下子变得很强，只是认真地把自己照顾了一点。",
  },
  relation: {
    label: "关系账户",
    short: "关系",
    countId: "relationCount",
    words: [
      "朋友",
      "家人",
      "同事",
      "聊天",
      "电话",
      "消息",
      "见面",
      "聚会",
      "活动",
      "陪",
      "问候",
      "谢谢",
      "帮",
      "夸",
      "社群",
      "邻居",
      "约",
      "分享",
      "回复",
      "联系",
    ],
    meaning:
      "这是在让世界和你之间保留一条暖的线。哪怕只是很轻的一次连接，也可能成为未来被你存下来的关系。",
  },
  savings: {
    label: "储蓄账户",
    short: "储蓄",
    countId: "savingsCount",
    words: [
      "存钱",
      "储蓄",
      "基金",
      "理财",
      "投资",
      "预算",
      "记账",
      "省钱",
      "学习",
      "课程",
      "证书",
      "技能",
      "工作",
      "简历",
      "副业",
      "收入",
      "攒",
      "自由",
      "保险",
      "养老金",
    ],
    meaning:
      "这是在给未来的自己多留一个选择。它不只是钱或知识，也是一点点可以转身的自由。",
  },
};

const softWords = [
  "今天也算数。",
  "这是一笔很小但真实的正向储蓄。",
  "你不是在原地打转，你是在慢慢给自己攒底气。",
  "这件事不用被放大，也不用被低估，它已经被存下来了。",
];

const comfortSignals = [
  "焦虑",
  "孤独",
  "害怕",
  "恐惧",
  "老去",
  "养老",
  "未来",
  "没意义",
  "撑不住",
  "难受",
  "慌",
  "空",
  "累",
];

let records = loadRecords();
let activeFilter = "all";
let voiceReply = loadVoiceReply();
let recognition = null;
let isListening = false;
let deepseekEnabled = false;

const entryInput = document.querySelector("#entryInput");
const saveButton = document.querySelector("#saveButton");
const micButton = document.querySelector("#micButton");
const responseBox = document.querySelector("#responseBox");
const recordsList = document.querySelector("#recordsList");
const weeklyMirror = document.querySelector("#weeklyMirror");
const todayLabel = document.querySelector("#todayLabel");
const comfortButton = document.querySelector("#comfortButton");
const voiceReplyToggle = document.querySelector("#voiceReplyToggle");
const exportButton = document.querySelector("#exportButton");
const clearFilterButton = document.querySelector("#clearFilterButton");
const aiStatus = document.querySelector("#aiStatus");

init();

function init() {
  todayLabel.textContent = formatDate(new Date(), "short");
  saveButton.addEventListener("click", saveEntry);
  comfortButton.addEventListener("click", showComfort);
  voiceReplyToggle.addEventListener("click", toggleVoiceReply);
  exportButton.addEventListener("click", exportRecords);
  clearFilterButton.addEventListener("click", () => setFilter("all"));

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => setFilter(tab.dataset.filter));
  });

  setupSpeechRecognition();
  voiceReplyToggle.classList.toggle("active", voiceReply);
  render();
  refreshApiStatus();
  registerServiceWorker();
  exposeRecordStore();
}

function loadRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw).map(normalizeRecord) : [];
  } catch {
    return [];
  }
}

function persistRecords(source = "local") {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  window.dispatchEvent(
    new CustomEvent("positive-savings:records-changed", {
      detail: { source, records: records.map((record) => ({ ...record })) },
    })
  );
}

function loadVoiceReply() {
  const saved = localStorage.getItem(VOICE_REPLY_KEY);
  return saved == null ? true : saved === "true";
}

async function saveEntry() {
  const text = entryInput.value.trim();
  if (!text) {
    respond("先不急。空白的时刻也可以被接住，等你愿意写的时候，我就在这里。");
    return;
  }

  const detectedAccounts = detectAccounts(text);

  if (hasComfortSignal(text) && detectedAccounts.length === 0) {
    const comfort = buildComfort(text);
    entryInput.value = "";
    const insight = await requestCompanion({ text, mode: "comfort" });
    respond(insight?.reply || comfort);
    return;
  }

  const accounts = detectedAccounts.length > 0 ? detectedAccounts : inferAccount(text);
  const fallbackRecord = {
    id: createId(),
    text,
    accounts,
    meaning: buildMeaning(text, accounts),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    deletedAt: null,
  };

  entryInput.value = "";
  const fallbackText = buildResponse(fallbackRecord, hasComfortSignal(text));
  const insight = await requestCompanion({ text, mode: "record" });
  const record = insight
    ? {
        ...fallbackRecord,
        accounts: normalizeAccounts(insight.accounts, accounts),
        meaning: cleanInsightText(insight.meaning, fallbackRecord.meaning),
      }
    : fallbackRecord;

  records.unshift(record);
  persistRecords();
  render();
  respond(insight?.reply || fallbackText);
}

function detectAccounts(text) {
  return Object.entries(accountMeta)
    .filter(([, meta]) => meta.words.some((word) => text.includes(word)))
    .map(([key]) => key);
}

function inferAccount(text) {
  if (/钱|买|卖|收入|支出|账|书|课|学|做完|完成/.test(text)) {
    return ["savings"];
  }

  if (/吃|喝|睡|走|疼|病|累|身体|心情/.test(text)) {
    return ["health"];
  }

  if (/人|她|他|妈妈|爸爸|亲戚|客户|老师/.test(text)) {
    return ["relation"];
  }

  return ["health"];
}

function buildMeaning(text, accounts) {
  if (accounts.length === 3) {
    return "这是一笔很完整的储蓄：身体被照顾了，关系被轻轻维护了，未来的选择也被拓宽了一点。这样的日子不需要轰轰烈烈，它本身就在给你托底。";
  }

  if (accounts.includes("relation") && accounts.includes("savings")) {
    return "这不是单纯的来往或琐碎的信息交换。你在经营连接，也在给未来多留一些可被调用的资源和机会。";
  }

  if (accounts.includes("health") && accounts.includes("relation")) {
    return "你同时照顾了身体和人与人之间的温度。独处时，这是底气；在人群里，这是你和世界互相保留善意。";
  }

  if (accounts.includes("health") && accounts.includes("savings")) {
    return "你在同时储蓄体力和选择权。未来的安全感，很多时候就是由这种不起眼的小事慢慢垒起来的。";
  }

  return accountMeta[accounts[0]].meaning;
}

function buildResponse(record, carriedEmotion = false) {
  const tags = record.accounts.map((key) => accountMeta[key].label).join("、");
  const opening = softWords[Math.floor(Math.random() * softWords.length)];
  const heard = carriedEmotion ? "我也听见了里面的不安，所以这笔更珍贵。" : "";
  return `${opening}${heard}我把它放进了${tags}。${record.meaning}`;
}

function hasComfortSignal(text) {
  return comfortSignals.some((word) => text.includes(word));
}

function buildComfort(currentText = "") {
  const recent = activeRecords().slice(0, 6);
  if (recent.length === 0) {
    return "我先陪你把这口气放慢一点。现在看不见意义也没关系，意义有时是在记录之后才慢慢浮出来的。你愿意打开这里，本身就是在照顾自己。";
  }

  const accountCounts = countByAccount(recent);
  const strongest = Object.entries(accountCounts)
    .sort((a, b) => b[1] - a[1])
    .filter(([, count]) => count > 0)
    .slice(0, 2)
    .map(([key]) => accountMeta[key].label)
    .join("和");

  const examples = recent
    .slice(0, 3)
    .map((record) => `“${record.text}”`)
    .join("、");

  const anchor = currentText
    ? "你刚刚说到的那种不安，我听见了。"
    : "这一刻先不用证明自己很好。";

  return `${anchor}我们把已经存下来的东西拿出来看一眼：${examples}。这些不是零散小事，它们说明你已经在为自己做准备，尤其是在${strongest || "三账户"}里。独处不是空着手，你一直在一点点攒回自己的底气。`;
}

async function showComfort() {
  const fallbackText = buildComfort();
  const insight = await requestCompanion({
    text: "我想看看这些日子已经为自己存下了什么。",
    mode: "comfort",
  });
  respond(insight?.reply || fallbackText);
}

function activeRecords(source = records) {
  return source.filter((record) => !record.deletedAt);
}

function countByAccount(source = activeRecords()) {
  return Object.keys(accountMeta).reduce((acc, key) => {
    acc[key] = source.filter(
      (record) => !record.deletedAt && record.accounts.includes(key)
    ).length;
    return acc;
  }, {});
}

function render() {
  renderCounts();
  renderRecords();
  renderWeeklyMirror();
}

function renderCounts() {
  const counts = countByAccount();
  Object.keys(accountMeta).forEach((key) => {
    document.querySelector(`#${accountMeta[key].countId}`).textContent = counts[key];
  });
}

function renderRecords() {
  const template = document.querySelector("#recordTemplate");
  recordsList.replaceChildren();

  const available = activeRecords();
  const visible = activeFilter === "all"
    ? available
    : available.filter((record) => record.accounts.includes(activeFilter));

  if (visible.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = available.length === 0
      ? "这里还很安静。第一笔正向储蓄，会从一件小事开始。"
      : "这个账户暂时很轻，但它没有缺席。之后遇到合适的小事，再放进来也很好。";
    recordsList.append(empty);
    return;
  }

  visible.forEach((record) => {
    const node = template.content.firstElementChild.cloneNode(true);
    node.querySelector("time").textContent = formatDate(new Date(record.createdAt));
    node.querySelector(".record-text").textContent = record.text;
    node.querySelector(".record-meaning").textContent = record.meaning;

    const tags = node.querySelector(".record-tags");
    record.accounts.forEach((key) => {
      const tag = document.createElement("span");
      tag.className = `tag ${key}`;
      tag.textContent = accountMeta[key].short;
      tags.append(tag);
    });

    node.querySelector(".delete-record").addEventListener("click", () => {
      const savedRecord = records.find((item) => item.id === record.id);
      if (!savedRecord) return;

      savedRecord.deletedAt = new Date().toISOString();
      savedRecord.updatedAt = savedRecord.deletedAt;
      persistRecords();
      render();
      respond("这条记录已经移开了。它曾经带来的照顾感，不会因为整理记录而消失。");
    });

    recordsList.append(node);
  });
}

function renderWeeklyMirror() {
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const weekly = activeRecords().filter(
    (record) => new Date(record.createdAt).getTime() >= weekAgo
  );
  const counts = countByAccount(weekly);
  const total = weekly.length;

  if (total === 0) {
    weeklyMirror.innerHTML = "<p>本周还没开始记录。没关系，空白不是落后，只是第一页还在等你落笔。</p>";
    return;
  }

  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${accountMeta[key].short}${count}笔`)
    .join("、");

  weeklyMirror.innerHTML = `
    <p>这周已经存下${total}件小事：${parts}。</p>
    <p>它们合在一起，不是在催你变成谁，而是在提醒你：你一直有在替未来的自己留余地。</p>
  `;
}

function setFilter(filter) {
  if (!FILTERS.includes(filter)) return;
  activeFilter = filter;
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.filter === filter);
  });
  renderRecords();
}

function respond(message, shouldSpeak = true) {
  responseBox.innerHTML = `<p>${escapeHtml(message)}</p>`;
  if (voiceReply && shouldSpeak) {
    speak(message);
  }
}

async function refreshApiStatus() {
  try {
    const response = await fetch("api/status", { cache: "no-store" });
    if (!response.ok) throw new Error("status unavailable");

    const status = await response.json();
    deepseekEnabled = Boolean(status.deepseekConfigured);
    aiStatus.textContent = deepseekEnabled ? `DeepSeek ${status.model}` : "本地陪伴";
    aiStatus.classList.toggle("online", deepseekEnabled);
    aiStatus.classList.toggle("offline", !deepseekEnabled);
  } catch {
    deepseekEnabled = false;
    aiStatus.textContent = "本地陪伴";
    aiStatus.classList.remove("online");
    aiStatus.classList.add("offline");
  }
}

async function requestCompanion({ text, mode }) {
  if (!deepseekEnabled) return null;

  saveButton.disabled = true;
  const originalLabel = saveButton.textContent;
  saveButton.textContent = "认真听着";
  responseBox.innerHTML = "<p>我在认真听这件事里的分量。</p>";

  try {
    const response = await fetch("api/companion", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text,
        mode,
        records: activeRecords(),
      }),
    });

    if (!response.ok) {
      if (response.status === 503) {
        await refreshApiStatus();
      }
      return null;
    }

    return await response.json();
  } catch {
    return null;
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = originalLabel;
  }
}

function normalizeAccounts(value, fallback) {
  if (!Array.isArray(value)) return fallback;

  const accounts = [...new Set(value.filter((key) => FILTERS.includes(key) && key !== "all"))];
  return accounts.length > 0 ? accounts : fallback;
}

function cleanInsightText(value, fallback) {
  if (typeof value !== "string") return fallback;

  const text = value.trim().replace(/\s+/g, " ");
  return text.length >= 8 && text.length <= 180 ? text : fallback;
}

function setupSpeechRecognition() {
  if (!window.isSecureContext && location.hostname !== "127.0.0.1") {
    micButton.addEventListener("click", () => {
      respond("iPhone 上调用麦克风需要 HTTPS。把它部署到 HTTPS 域名后，再添加到主屏幕会更稳。");
    });
    return;
  }

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  if (!SpeechRecognition) {
    micButton.addEventListener("click", async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
        respond("麦克风权限能打开。这个浏览器暂时不能直接把语音转成文字，后续需要接一个 ASR 转写服务。");
      } catch {
        respond("麦克风权限没有打开。等你愿意时，可以在浏览器或系统设置里把权限给这个 PWA。");
      }
    });
    return;
  }

  recognition = new SpeechRecognition();
  recognition.lang = "zh-CN";
  recognition.continuous = false;
  recognition.interimResults = true;

  recognition.addEventListener("start", () => {
    isListening = true;
    micButton.classList.add("active");
  });

  recognition.addEventListener("end", () => {
    isListening = false;
    micButton.classList.remove("active");
  });

  recognition.addEventListener("result", (event) => {
    const transcript = Array.from(event.results)
      .map((result) => result[0].transcript)
      .join("");
    entryInput.value = transcript.trim();
  });

  recognition.addEventListener("error", () => {
    respond("这次语音没有听清。没关系，你可以再点一次麦克风，或者先用文字写下来。");
  });

  micButton.addEventListener("click", () => {
    if (isListening) {
      recognition.stop();
    } else {
      recognition.start();
    }
  });
}

function toggleVoiceReply() {
  voiceReply = !voiceReply;
  localStorage.setItem(VOICE_REPLY_KEY, String(voiceReply));
  voiceReplyToggle.classList.toggle("active", voiceReply);
  respond(voiceReply ? "语音回应打开了。我会把温柔的话读给你听。" : "语音回应先关上。文字也会稳稳留在这里。");
}

function speak(text) {
  if (!("speechSynthesis" in window)) {
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-CN";
  utterance.rate = 0.92;
  window.speechSynthesis.speak(utterance);
}

function exportRecords() {
  const payload = {
    exportedAt: new Date().toISOString(),
    records: activeRecords(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `positive-savings-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
  respond("记录已经整理成一份备份。能导出，也是一种把选择权留在自己手里的方式。");
}

function normalizeRecord(record) {
  const createdAt = typeof record?.createdAt === "string"
    ? record.createdAt
    : new Date().toISOString();
  const updatedAt = typeof record?.updatedAt === "string"
    ? record.updatedAt
    : createdAt;

  return {
    id: typeof record?.id === "string" ? record.id : createId(),
    text: typeof record?.text === "string" ? record.text : "",
    accounts: Array.isArray(record?.accounts)
      ? record.accounts.filter((key) => FILTERS.includes(key) && key !== "all")
      : [],
    meaning: typeof record?.meaning === "string" ? record.meaning : "",
    createdAt,
    updatedAt,
    deletedAt: typeof record?.deletedAt === "string" ? record.deletedAt : null,
  };
}

function exposeRecordStore() {
  window.positiveSavingsStore = {
    getRecords: () => records.map((record) => ({ ...record })),
    replaceRecords: (nextRecords, source = "cloud") => {
      records = Array.isArray(nextRecords) ? nextRecords.map(normalizeRecord) : [];
      persistRecords(source);
      render();
    },
  };
}

function createId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatDate(date, style = "long") {
  const options = style === "short"
    ? { month: "long", day: "numeric", weekday: "short" }
    : { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" };

  return new Intl.DateTimeFormat("zh-CN", options).format(date);
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {
      // The app still works without offline caching.
    });
  }
}
