import { getPool, sendJson } from "./_lib/db.js";
import { requireSession, STAFF_ROLES, roleLabel } from "./_lib/auth.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  try {
    const identity = await requireSession(req);
    const result = await getPool().query(
      "SELECT full_name, role, is_active FROM public.user_profiles WHERE auth_subject = $1 LIMIT 1",
      [identity.sub]
    );
    const profile = result.rows[0];

    if (!profile || !profile.is_active) {
      return sendJson(res, 403, { ok: false, error: "This account is not active in FaithCity Connect." });
    }
    if (!STAFF_ROLES.has(profile.role)) {
      return sendJson(res, 403, { ok: false, error: "Staff access is restricted to authorised church workers." });
    }

    return sendJson(res, 200, {
      ok: true,
      staff: { fullName: profile.full_name, role: profile.role, roleLabel: roleLabel(profile.role) }
    });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity staff access check failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not verify staff access right now." });
  }
}
