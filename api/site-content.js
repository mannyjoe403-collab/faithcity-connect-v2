import { getPool, sendJson } from "./_lib/db.js";

const PUBLIC_CONTENT_KEYS = new Set([
  "home_welcome",
  "about_intro",
  "about_purpose",
  "about_vision",
  "about_fellowship",
  "about_ministries",
  "about_church_life",
  "about_address",
  "about_phone",
  "about_email",
  "about_office_hours"
]);

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }
  try {
    const result = await getPool().query(
      "SELECT setting_key, setting_value FROM public.church_settings WHERE setting_key = ANY($1::text[])",
      [[...PUBLIC_CONTENT_KEYS].map(key => "site_content:" + key)]
    );
    const content = {};
    for (const row of result.rows) {
      const key = row.setting_key.slice("site_content:".length);
      const value = row.setting_value;
      if (PUBLIC_CONTENT_KEYS.has(key) && typeof value === "string" && value.length <= 5000) content[key] = value;
    }
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return sendJson(res, 200, { ok: true, content });
  } catch (error) {
    console.error("Public website content lookup failed:", error.message);
    return sendJson(res, 503, { ok: false, error: "Website content is temporarily unavailable" });
  }
}
