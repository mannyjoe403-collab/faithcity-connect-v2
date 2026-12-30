import { getPool, sendJson } from "../_lib/db.js";
import { requireSession } from "../_lib/auth.js";

export default async function handler(req, res) {
  if (!["GET", "PATCH"].includes(req.method)) {
    res.setHeader("Allow", "GET, PATCH");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }
  try {
    const identity = await requireSession(req);
    const pool = getPool();
    const profileResult = await pool.query(
      "SELECT id FROM public.user_profiles WHERE auth_subject = $1 AND is_active = true LIMIT 1",
      [identity.sub]
    );
    const profile = profileResult.rows[0];
    if (!profile) return sendJson(res, 403, { ok: false, error: "Your FaithCity account is not active. Please contact the church office." });

    if (req.method === "GET") {
      const result = await pool.query(
        \`SELECT id, title, message, notification_type, action_url, read_at, created_at
           FROM public.notifications
          WHERE user_id = $1
          ORDER BY created_at DESC
          LIMIT 50\`,
        [profile.id]
      );
      return sendJson(res, 200, {
        ok: true,
        notifications: result.rows,
        unreadCount: result.rows.filter(row => !row.read_at).length
      });
    }

    if (req.body?.action === "mark_all_read") {
      const result = await pool.query(
        "UPDATE public.notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL",
        [profile.id]
      );
      return sendJson(res, 200, { ok: true, updated: result.rowCount, message: "All notifications are marked as read." });
    }

    if (req.body?.action === "mark_read") {
      const id = typeof req.body?.notificationId === "string" ? req.body.notificationId : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return sendJson(res, 400, { ok: false, error: "A valid notification ID is required." });
      }
      const result = await pool.query(
        "UPDATE public.notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL",
        [id, profile.id]
      );
      return sendJson(res, 200, { ok: true, updated: result.rowCount, message: "Notification marked as read." });
    }
    return sendJson(res, 400, { ok: false, error: "Choose a valid notification action." });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity notifications failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not update your notifications right now." });
  }
}
