import { getPool, sendJson } from "./_lib/db.js";
import { requireSession, roleLabel } from "./_lib/auth.js";

const clean = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
const MEMBERSHIP_YEAR = "2027";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  let client;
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
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      ["faithcity:account:" + identity.sub]
    );

    const result = await client.query(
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
      await client.query("ROLLBACK");
      return sendJson(res, 403, { ok: false, error: "This FaithCity account is inactive. Please contact the church office." });
    }

    let membershipResult = await client.query(
      `SELECT id, membership_number, status
         FROM public.memberships
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE`,
      [profile.id]
    );

    if (!membershipResult.rowCount) {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        ["faithcity:membership-number:" + MEMBERSHIP_YEAR]
      );
      const nextNumberResult = await client.query(
        `SELECT COALESCE(MAX(substring(membership_number from 9)::integer), 0) + 1 AS next_number
           FROM public.memberships
          WHERE membership_number ~ $1`,
        ["^FC-" + MEMBERSHIP_YEAR + "-[0-9]{5}$"]
      );
      const nextNumber = Number(nextNumberResult.rows[0].next_number);
      if (!Number.isSafeInteger(nextNumber) || nextNumber > 99999) {
        throw new Error("The FaithCity membership number sequence needs attention.");
      }
      const membershipNumber = "FC-" + MEMBERSHIP_YEAR + "-" + String(nextNumber).padStart(5, "0");
      membershipResult = await client.query(
        `INSERT INTO public.memberships
          (user_id, membership_number, full_name, phone, email, status, is_new_member)
         VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), 'approved', false)
         RETURNING id, membership_number, status`,
        [profile.id, membershipNumber, fullName, phone, email]
      );
    } else if (membershipResult.rows[0].status === "pending") {
      membershipResult = await client.query(
        `UPDATE public.memberships
            SET full_name = $2, phone = NULLIF($3, ''), email = NULLIF($4, ''),
                status = 'approved', updated_at = now()
          WHERE id = $1
          RETURNING id, membership_number, status`,
        [membershipResult.rows[0].id, fullName, phone, email]
      );
    } else if (membershipResult.rows[0].status === "approved") {
      await client.query(
        `UPDATE public.memberships
            SET full_name = $2, phone = NULLIF($3, ''), email = NULLIF($4, ''), updated_at = now()
          WHERE id = $1`,
        [membershipResult.rows[0].id, fullName, phone, email]
      );
    }

    await client.query("COMMIT");
    const membership = membershipResult.rows[0];
    return sendJson(res, 200, {
      ok: true,
      profile: {
        fullName: profile.full_name,
        email: profile.email,
        phone: profile.phone,
        role: profile.role,
        roleLabel: roleLabel(profile.role)
      },
      membership: membership ? {
        membershipNumber: membership.membership_number,
        status: membership.status
      } : null
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity account sync failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not create your FaithCity membership right now. Please try again." });
  } finally {
    client?.release();
  }
}
