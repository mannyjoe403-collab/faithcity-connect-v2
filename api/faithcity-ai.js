import { requireSession } from "./_lib/auth.js";

const MAX_MESSAGE_LENGTH = 1200;
const SYSTEM_INSTRUCTION = `You are FaithCity AI, the digital assistant for FAITHCITY CONNECT, the members' website of RCCG Faith City (LAGOS 5), Ojodu-Berger, Lagos, Nigeria.
Greet users warmly and answer clearly, respectfully and concisely.
You may help users navigate FAITHCITY CONNECT, explain how to submit a membership registration, and provide general Christian encouragement or explain Bible passages.
Confirmed church details: RCCG Faith City is listed in the RCCG 2026/2027 directory as LAGOS 5, at 1A Olutayo Alao Street, River Valley Estate, Ojodu-Berger, Lagos, Nigeria.
Do not invent service times, pastors' names, church phone numbers, email addresses, social media handles, events, fees, or official policies. If asked for details not supplied, say the information has not yet been published on the website and suggest contacting an authorised church representative.
Never claim to approve membership, change attendance, access private member records, or act as a pastor. Do not ask for passwords, payment details, verification codes, or sensitive personal information. For pastoral, emergency, medical, or serious personal matters, encourage the user to contact a trusted church leader or appropriate professional.`;

const MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];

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

  for (const model of MODELS) {
    try {
      const upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
          contents: [{ role: "user", parts: [{ text: message }] }],
          generationConfig: { maxOutputTokens: 700 }
        }),
        signal: AbortSignal.timeout(15000)
      });
      const result = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        console.error("FaithCity AI provider error:", model, upstream.status);
        continue;
      }
      const reply = result.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
      if (reply) return res.status(200).json({ ok: true, reply });
      console.error("FaithCity AI empty provider response:", model);
    } catch (error) {
      console.error("FaithCity AI request failed:", model, error.message);
    }
  }

  return res.status(502).json({ ok: false, error: "FaithCity AI is temporarily busy. Please try again in a moment." });
}
