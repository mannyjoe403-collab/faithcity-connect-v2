import { getPool, sendJson } from "./_lib/db.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }
  try {
    const result = await getPool().query("select current_database() as database, now() as checked_at");
    return sendJson(res, 200, { ok: true, database: result.rows[0].database, checkedAt: result.rows[0].checked_at });
  } catch (error) {
    console.error("FaithCity database health check failed:", error.message);
    return sendJson(res, 503, { ok: false, error: "Database connection is not configured or unavailable" });
  }
}
