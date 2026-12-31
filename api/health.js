import { getPool, sendJson } from "./_lib/db.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }
  if (req.query?.resource === "public-ads") {
    try {
      const result = await getPool().query(
        "SELECT id,title,description,media_url,media_type,destination_url FROM public.advertisements WHERE active=true AND (starts_at IS NULL OR starts_at<=now()) AND (ends_at IS NULL OR ends_at>=now()) ORDER BY sort_order,created_at DESC LIMIT 12"
      );
      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return sendJson(res, 200, { ok: true, ads: result.rows });
    } catch (error) {
      console.error("Public advertisements lookup failed:", error.message);
      return sendJson(res, 503, { ok: false, error: "Advertisements are temporarily unavailable" });
    }
  }
  if (req.query?.resource === "site-content") {
    try {
      const allowed = ["home_welcome", "about_intro", "about_purpose", "about_vision", "about_fellowship", "about_ministries", "about_church_life", "about_address", "about_phone", "about_email", "about_office_hours"];
      const result = await getPool().query(
        "SELECT setting_key, setting_value FROM public.church_settings WHERE setting_key = ANY($1::text[])",
        [allowed.map(key => "site_content:" + key)]
      );
      const content = {};
      for (const row of result.rows) {
        const key = row.setting_key.slice("site_content:".length);
        if (allowed.includes(key) && typeof row.setting_value === "string" && row.setting_value.length <= 5000) content[key] = row.setting_value;
      }
      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return sendJson(res, 200, { ok: true, content });
    } catch (error) {
      console.error("Public website content lookup failed:", error.message);
      return sendJson(res, 503, { ok: false, error: "Website content is temporarily unavailable" });
    }
  }
  try {
    const result = await getPool().query("select current_database() as database, now() as checked_at");
    return sendJson(res, 200, { ok: true, database: result.rows[0].database, checkedAt: result.rows[0].checked_at });
  } catch (error) {
    console.error("FaithCity database health check failed:", error.message);
    return sendJson(res, 503, { ok: false, error: "Database connection is not configured or unavailable" });
  }
}
