import { getPool, sendJson } from "../_lib/db.js";
import { requireSession } from "../_lib/auth.js";

const DEFAULTS = {
  theme: "dark",
  compactMode: false,
  language: "en-NG",
  notifications: {
    membershipUpdates: true,
    churchAnnouncements: true,
    serviceReminders: true,
    departmentUpdates: true,
    importantMessages: true
  }
};

function cleanPreferences(input) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const notificationSource = source.notifications && typeof source.notifications === "object" && !Array.isArray(source.notifications) ? source.notifications : {};
  return {
    theme: source.theme === "light" ? "light" : "dark",
    compactMode: source.compactMode === true,
    language: "en-NG",
    notifications: Object.fromEntries(Object.keys(DEFAULTS.notifications).map(key => [
      key, typeof notificationSource[key] === "boolean" ? notificationSource[key] : DEFAULTS.notifications[key]
    ]))
  };
}

export default async function handler(req, res) {
  if (!["GET", "PUT"].includes(req.method)) {
    res.setHeader("Allow", "GET, PUT");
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
        "SELECT preferences FROM public.user_preferences WHERE user_id = $1 LIMIT 1",
        [profile.id]
      );
      const stored = result.rows[0]?.preferences || {};
      return sendJson(res, 200, {
        ok: true,
        preferences: cleanPreferences({ ...DEFAULTS, ...stored, notifications: { ...DEFAULTS.notifications, ...(stored.notifications || {}) } })
      });
    }

    const preferences = cleanPreferences(req.body?.preferences);
    await pool.query(
      \`INSERT INTO public.user_preferences (user_id, preferences)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (user_id) DO UPDATE
         SET preferences = EXCLUDED.preferences, updated_at = now()\`,
      [profile.id, JSON.stringify(preferences)]
    );
    return sendJson(res, 200, { ok: true, preferences, message: "Your settings have been saved to your FaithCity account." });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity settings failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not save your settings right now. Please try again." });
  }
}
