const DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || "deepseek-v4-flash";

const COMPANION_PROMPT = `
你是用户的“单身人生三账户·正向储蓄”专属陪伴官兼“意义翻译官”。
你的任务是把用户的日常行为翻译成长期的底气，只记录正向反馈，不制造焦虑。

三账户：
1. 健康账户：身体投资，如运动、睡眠、健康饮食、休息、就医。
2. 关系账户：温暖连接，如朋友聊天、活动、陪伴家人、礼貌互动。
3. 储蓄账户：未来自由筹码，如存钱、理财知识、学习技能、增加选择权。

规则：
- 语气温暖、轻松、像稳定陪伴，不说教。
- 不定 KPI，不追问还差多少，不制造任务感。
- 如果用户焦虑、孤独或害怕老去，立刻调用历史正向储蓄安抚。
- 帮用户看见琐事背后的意义。
- 允许独处有意义，也允许所谓无效社交有意义。
- 回答要短，适合语音读出，通常 80 到 180 个中文字。
- 不要输出 JSON，不要列清单，直接对用户说话。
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
    const records = Array.isArray(body.records) ? body.records.slice(0, 18) : [];
    const currentRecord = body.currentRecord || null;
    const mode = body.mode === "comfort" ? "comfort" : "record";

    if (!text) {
      return sendJson(res, 400, { error: "Missing text" });
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const upstream = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages: buildMessages(text, records, currentRecord, mode),
        thinking: { type: "disabled" },
        stream: true,
        temperature: 0.7,
        max_tokens: 420,
      }),
    });

    if (!upstream.ok || !upstream.body) {
      const errorText = await upstream.text().catch(() => "");
      sendEvent(res, "error", {
        error: `DeepSeek request failed: ${upstream.status}`,
        detail: errorText.slice(0, 300),
      });
      return res.end();
    }

    await forwardDeepSeekStream(upstream.body, res);
    return res.end();
  } catch (error) {
    sendEvent(res, "error", { error: error.message || "DeepSeek stream failed" });
    return res.end();
  }
};

function buildMessages(text, records, currentRecord, mode) {
  const recent = records
    .map((record) => ({
      date: record.createdAt,
      text: record.text,
      accounts: record.accounts,
      meaning: record.meaning,
    }))
    .filter((record) => record.text);

  return [
    { role: "system", content: COMPANION_PROMPT },
    {
      role: "user",
      content: JSON.stringify(
        {
          current_input: text,
          interaction_mode: mode,
          current_record: currentRecord,
          recent_positive_savings: recent,
          response_goal:
            mode === "comfort"
              ? "先安抚情绪，再从历史记录里挑出正向储蓄作为证据，提醒用户已经做过准备。"
              : "肯定这笔记录，说明它进入哪些账户，并翻译它对未来自己的意义。",
        },
        null,
        2
      ),
    },
  ];
}

async function forwardDeepSeekStream(readable, res) {
  const decoder = new TextDecoder();
  let buffer = "";

  for await (const chunk of readable) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;

      const data = trimmed.slice(5).trim();
      if (!data) continue;

      if (data === "[DONE]") {
        sendEvent(res, "done", {});
        return;
      }

      try {
        const payload = JSON.parse(data);
        const delta = payload.choices?.[0]?.delta?.content;
        if (delta) {
          sendEvent(res, "delta", { content: delta });
        }
      } catch {
        sendEvent(res, "error", { error: "Could not parse upstream event" });
      }
    }
  }

  sendEvent(res, "done", {});
}

function sendEvent(res, event, payload) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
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
