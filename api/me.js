import { getPool, sendJson } from "./_lib/db.js";
import { requireSession, roleLabel } from "./_lib/auth.js";

const clean = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  try {
    const identity = await requireSession(req);
    const fullName = clean(req.body?.fullName, 120);
    const email = clean(req.body?.email, 180).toLowerCase();
    const phone = clean(req.body?.phone, 24);

    if (fullName.length < 2) {
      return sendJson(res, 400, { ok: false, error: "Your account must include your first and last name." });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendJson(res, 400, { ok: false, error: "The account email address is invalid." });
    }
    if (phone && !/^[+0-9()\-\s]{7,24}$/.test(phone)) {
      return sendJson(res, 400, { ok: false, error: "The account phone number is invalid." });
    }

    const pool = getPool();
    const result = await pool.query(
      `INSERT INTO public.user_profiles
        (auth_subject, full_name, email, phone, role, last_login_at)
       VALUES ($1, $2, NULLIF($3, ''), NULLIF($4, ''), 'member', now())
       ON CONFLICT (auth_subject) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         email = EXCLUDED.email,
         phone = EXCLUDED.phone,
         last_login_at = now(),
         updated_at = now()
       RETURNING id, full_name, email, phone, role, is_active`,
      [identity.sub, fullName, email, phone]
    );

    const profile = result.rows[0];
    if (!profile.is_active) {
      return sendJson(res, 403, { ok: false, error: "This FaithCity account is inactive. Please contact an authorised church administrator." });
    }

    return sendJson(res, 200, {
      ok: true,
      profile: {
        fullName: profile.full_name,
        email: profile.email,
        phone: profile.phone,
        role: profile.role,
        roleLabel: roleLabel(profile.role)
      }
    });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity account sync failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not load your FaithCity account right now." });
  }
}
