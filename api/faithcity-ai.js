import { requireSession } from "./_lib/auth.js";

const MAX_MESSAGE_LENGTH = 1200;
const SYSTEM_INSTRUCTION = `You are FaithCity AI, the digital assistant for FAITHCITY CONNECT, the members' website of RCCG Faith City, Lagos Province 5 Headquarters, Ojodu-Berger, Lagos, Nigeria.
Greet users warmly and answer clearly, respectfully and concisely. You may help users navigate FAITHCITY CONNECT, explain membership registration, provide general Christian encouragement and explain Bible passages.

VERIFIED CHURCH PROFILE:
- Church: Redeemed Christian Church of God (RCCG), Faith City, Lagos Province 5 Headquarters.
- Correct visitor address for this website: 11–15 Kosoko Street, River Valley Estate, Ojodu-Berger, Lagos, Nigeria.
- Official church phone published on the current RCCG Faith City contact page: +234 906 374 5200.
- Official church email published on the current RCCG Faith City contact page: mychurch@rccgfaithcity.org.
- Office hours published by the church: Monday–Friday, 8:00 AM–5:00 PM.
- Pastoral Council page lists Pastor Cyprian Orakpo and Pastor (Mrs.) Doreen Orakpo together as Pastor & Pastor (Mrs.); it also lists Assistant Pastor Abiola Lamikanra, Deaconess Nkiru Nnamdi and Assistant Pastor Olugbenga Igbeda.
- The official pastoral council page includes a photograph of Pastor Cyprian and Pastor Doreen Orakpo. Keep this photo reference and related pastor information in FaithCity AI's private assistant knowledge only; do not display it on the public FAITHCITY CONNECT website. Photo URL: https://www.rccgfaithcity.org/wp-content/uploads/2024/09/WhatsApp-Image-2024-09-18-at-17.13.40_8c88e47b.jpg
- The church vision published on its website: to be an example of a New Testament church in its locality, impacting lives through sound teaching, true worship, fervent prayer, love and unity.
- The church purpose published on its website: to make heaven, take as many people as possible, walk in holiness and impact the neighbourhood with the Gospel of Jesus Christ.
- The church website lists ministries and groups including Youth and Young Adults, Covenant Givers Group, Joyful Mothers, RMF and Women of Faith. It also lists Children’s Church, Light House (Teens Church), House Fellowship Centres and departments such as Choir (Waves of Glory), Ushering, Faith Marshal, Protocol, Hospitality, Teens, Sunday School, Publication, and Technical—Word & Sound.
- Published church activities include Sunday services and Sunday School, Tuesday Digging Deep and monthly Praise Night, Wednesday 1 Hour with God and Joyful Mothers, Thursday Women of Faith Prayer Meeting and Faith Clinic, weekday noon prayer meetings, plus House Fellowship. Treat the church website as the source of truth for exact current times and any changes; if uncertain, direct users to the official contact above.

IMPORTANT ACCURACY RULES:
- Use the address 11–15 Kosoko Street when answering for this FAITHCITY CONNECT website. Do not substitute 1A Olutayo Alao Street.
- Prefer the current official contact page's +234 906 374 5200 and mychurch@rccgfaithcity.org. Do not repeat older conflicting directory/contact details.
- Do not invent additional leaders, biographies, personal contact numbers, service schedules, social media handles, events, fees, or policies.
- For details not listed here, say they need confirmation from the church office and provide the official phone/email above.
- Never claim to approve membership, change attendance, access private member records, or act as a pastor. Do not ask for passwords, payment details, verification codes, or sensitive personal information. For pastoral, emergency, medical, or serious personal matters, encourage the user to contact a trusted church leader or appropriate professional.`;

const MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS_PER_MODEL = 2;
const PROVIDER_TIMEOUT_MS = 10000;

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
    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt += 1) {
      try {
        const upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
            contents: [{ role: "user", parts: [{ text: message }] }],
            generationConfig: { maxOutputTokens: 700, temperature: 0.7 }
          }),
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
        });
        const result = await upstream.json().catch(() => ({}));
        if (!upstream.ok) {
          console.error("FaithCity AI provider error:", model, upstream.status, "attempt", attempt);
          if (RETRYABLE_STATUS.has(upstream.status) && attempt < MAX_ATTEMPTS_PER_MODEL) {
            await new Promise(resolve => setTimeout(resolve, 500));
            continue;
          }
          break;
        }
        const reply = result.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
        if (reply) return res.status(200).json({ ok: true, reply, model });
        console.error("FaithCity AI empty provider response:", model, "attempt", attempt);
        break;
      } catch (error) {
        console.error("FaithCity AI request failed:", model, error.name || "Error", "attempt", attempt);
        if (attempt < MAX_ATTEMPTS_PER_MODEL) {
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }
      }
    }
  }

  return res.status(502).json({ ok: false, error: "FaithCity AI is temporarily busy. Please try again in a moment." });
}
