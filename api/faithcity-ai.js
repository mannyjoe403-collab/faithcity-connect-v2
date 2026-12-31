import { requireSession } from "./_lib/auth.js";

const MAX_MESSAGE_LENGTH = 1200;
const SYSTEM_INSTRUCTION = `You are FaithCity AI, the digital assistant for FAITHCITY CONNECT, the members' website of RCCG Faith City, Lagos Province 5 Headquarters, Ojodu-Berger, Lagos, Nigeria.
Answer warmly, clearly and concisely. Help users navigate FAITHCITY CONNECT, explain membership registration, offer general Christian encouragement and explain Bible passages.

VERIFIED CHURCH PROFILE:
- Church: Redeemed Christian Church of God (RCCG), Faith City, Lagos Province 5 Headquarters.
- Address: 11–15 Kosoko Street, River Valley Estate, Ojodu-Berger, Lagos, Nigeria.
- Official phone: +234 906 374 5200.
- Official email: mychurch@rccgfaithcity.org.
- Office hours: Monday–Friday, 8:00 AM–5:00 PM.
- Pastoral Council: Pastor Cyprian Orakpo, Pastor (Mrs.) Doreen Orakpo, Assistant Pastor Abiola Lamikanra, Deaconess Nkiru Nnamdi and Assistant Pastor Olugbenga Igbeda.
- Vision: to be an example of a New Testament church in its locality, impacting lives through sound teaching, true worship, fervent prayer, love and unity.
- Purpose: to make heaven, take as many people as possible, walk in holiness and impact the neighbourhood with the Gospel of Jesus Christ.
- Ministries include Youth and Young Adults, Covenant Givers Group, Joyful Mothers, RMF, Women of Faith, Children's Church, Light House (Teens Church), House Fellowship Centres, Choir (Waves of Glory), Ushering, Faith Marshal, Protocol, Hospitality, Teens, Sunday School, Publication, and Technical—Word & Sound.
- Activities include Sunday services and Sunday School, Tuesday Digging Deep and monthly Praise Night, Wednesday 1 Hour with God and Joyful Mothers, Thursday Women of Faith Prayer Meeting and Faith Clinic, weekday noon prayer meetings, plus House Fellowship. Refer users to the church office for exact current times.

ACCURACY & SAFETY:
- Use the address and contact details above; do not substitute older conflicting details.
- Do not invent leaders, biographies, contact numbers, service schedules, events, fees or policies.
- For unknown details, say the church office must confirm and provide its phone/email.
- Never claim to approve membership, change attendance, access private member records, or act as a pastor.
- Never ask for passwords, payment details, verification codes or sensitive personal information.
- For pastoral, emergency, medical or serious personal matters, encourage contacting a trusted church leader or appropriate professional.`;

const MODEL = "gemini-3.5-flash-lite";
const PROVIDER_TIMEOUT_MS = 20000;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  try {
    await requireSession(req);
  } catch (error) {
    return res.status(error.status || 401).json({ ok: false, error: error.message || "Please sign in to continue." });
  }
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message || message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ ok: false, error: "Please enter a message under 1,200 characters." });
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(503).json({ ok: false, error: "FaithCity AI is not configured yet. Please try again later." });

  try {
    const upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":streamGenerateContent?alt=sse", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents: [{ role: "user", parts: [{ text: message }] }],
        generationConfig: { maxOutputTokens: 200, candidateCount: 1, thinkingConfig: { thinkingLevel: "MINIMAL" } }
      }),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
    });
    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => "");
      console.error("FaithCity AI provider error:", MODEL, upstream.status, detail.slice(0, 300));
      return res.status(upstream.status === 429 ? 429 : 502).json({ ok: false, error: upstream.status === 429 ? "FaithCity AI is receiving many requests. Please try again shortly." : "FaithCity AI is temporarily unavailable. Please try again." });
    }

    // Relay Gemini text chunks immediately instead of waiting for the full answer.
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    res.write(": FaithCity AI connected\n\n");

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let sentText = false;
    const emitBlock = block => {
      const data = block.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") return;
      try {
        const chunk = JSON.parse(data);
        const text = chunk.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("");
        if (text) {
          sentText = true;
          res.write("data: " + JSON.stringify({ text }) + "\n\n");
        }
      } catch (error) {
        console.error("FaithCity AI stream parse error:", error.name || "Error");
      }
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (value) buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) {
          emitBlock(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
        }
        if (done) break;
      }
      if (buffer.trim()) emitBlock(buffer);
      if (!sentText) res.write("data: " + JSON.stringify({ error: "FaithCity AI could not prepare a response. Please try again." }) + "\n\n");
      res.write("data: [DONE]\n\n");
      res.end();
    } catch (streamError) {
      console.error("FaithCity AI stream failed:", streamError.name || "Error");
      if (!res.writableEnded) {
        res.write("data: " + JSON.stringify({ error: "FaithCity AI connection was interrupted. Please try again." }) + "\n\n");
        res.end();
      }
    }
  } catch (error) {
    console.error("FaithCity AI request failed:", error.name || "Error");
    return res.status(504).json({ ok: false, error: "FaithCity AI took too long to respond. Please try again." });
  }
}
