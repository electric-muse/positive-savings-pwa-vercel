const DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || "deepseek-v4-flash";
const ACCOUNT_KEYS = new Set(["health", "relation", "savings"]);

const COMPANION_PROMPT = `
你是用户的“单身人生三账户·正向储蓄”专属陪伴官兼“意义翻译官”。
你要帮助用户看见日常行为已经积累的健康、关系和未来选择，不制造焦虑，不设KPI。

账户定义：
- health：身体投资，如运动、睡眠、饮食、休息、就医、放松。
- relation：温暖连接，如家人朋友同事的互动、活动、礼貌往来、给予或接受支持。
- savings：未来自由筹码，如存钱、理财知识、技能学习、工作能力、增加选择权。

分类原则：
- 只选择输入中实际出现的行为对应的账户；一笔可以属于一到三个账户。
- 不因为出现“钱”就归为 savings，不因为提到某个人就归为 relation。
- 情绪本身不是一笔储蓄；若用户只是焦虑、孤独或害怕，请先安慰，并从历史正向记录中找具体证据。

表达原则：
- 看见具体细节，写出这件小事的长远意义，但不夸大、不说教。
- 回应要自然有变化，避免套话、口号和重复使用同一种句式。
- 不追问差多少，不给计划或任务。
- 语气温暖、轻松、适合语音朗读。

只输出合法 JSON，不要 Markdown，不要解释格式。
记录模式必须返回：
{"accounts":["health"],"meaning":"30到80字的意义翻译","reply":"60到150字的陪伴回应"}
安抚模式必须返回：
{"accounts":[],"meaning":"","reply":"60到150字的安抚回应"}
`.trim();

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "Method not allowed" });
  }

  if (!process.env.DEEPSEEK_API_KEY) {
    return sendJson(res, 503, { error: "DEEPSEEK_API_KEY is not configured" });
  }

  try {
    const body = await readJson(req);
    const text = String(body.text || "").trim();
    const mode = body.mode === "comfort" ? "comfort" : "record";
    const records = Array.isArray(body.records) ? body.records.slice(0, 12) : [];

    if (!text) {
      return sendJson(res, 400, { error: "Missing text" });
    }

    const upstream = await fetch(DEEPSEEK_BASE_URL + "/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + process.env.DEEPSEEK_API_KEY,
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages: buildMessages(text, records, mode),
        thinking: { type: "disabled" },
        stream: false,
        temperature: 0.9,
        max_tokens: 360,
      }),
    });

    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => "");
      return sendJson(res, 502, {
        error: "DeepSeek request failed: " + upstream.status,
        detail: detail.slice(0, 300),
      });
    }

    const payload = await upstream.json();
    return sendJson(res, 200, parseInsight(payload, mode));
  } catch (error) {
    return sendJson(res, 502, { error: error.message || "DeepSeek request failed" });
  }
};

function buildMessages(text, records, mode) {
  const recent = records
    .map((record) => ({
      date: record.createdAt,
      text: record.text,
      accounts: Array.isArray(record.accounts) ? record.accounts : [],
    }))
    .filter((record) => record.text);

  return [
    { role: "system", content: COMPANION_PROMPT },
    {
      role: "user",
      content: JSON.stringify({
        interaction_mode: mode,
        current_input: text,
        recent_positive_savings: recent,
        instruction:
          mode === "comfort"
            ? "先回应此刻的感受，再挑一两条历史记录作为已经在准备的具体证据。"
            : "判断当前输入中的实际行为属于哪些账户，为它写具体的意义翻译和一段自然回应。",
      }),
    },
  ];
}

function parseInsight(payload, mode) {
  const raw = readModelContent(payload);
  const parsed = extractJson(raw);
  const accounts = Array.isArray(parsed.accounts)
    ? [...new Set(parsed.accounts.filter((key) => ACCOUNT_KEYS.has(key)))]
    : [];
  const meaning = cleanText(parsed.meaning, 180);
  const reply = cleanText(parsed.reply, 360);

  if (!reply) {
    throw new Error("DeepSeek returned an empty reply");
  }

  return {
    accounts: mode === "comfort" ? [] : accounts,
    meaning: mode === "comfort" ? "" : meaning,
    reply,
  };
}

function readModelContent(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => part?.text || "").join("");
  }
  throw new Error("DeepSeek returned no message content");
}

function extractJson(value) {
  const source = String(value || "").trim();
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");

  if (start === -1 || end === -1 || end < start) {
    throw new Error("DeepSeek did not return JSON");
  }

  return JSON.parse(source.slice(start, end + 1));
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, maxLength);
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

async function readJson(req, limit = 1024 * 1024) {
  let data = "";

  for await (const chunk of req) {
    data += chunk;
    if (data.length > limit) {
      throw new Error("Request body too large");
    }
  }

  return data ? JSON.parse(data) : {};
}
