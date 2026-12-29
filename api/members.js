import { createHmac, randomBytes } from "node:crypto";
import { getPool, sendJson } from "./_lib/db.js";

const clean = value => typeof value === "string" ? value.trim() : "";
const validEmail = value => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const validPhone = value => /^[+0-9()\-\s]{7,24}$/.test(value);
const digitsOnly = value => value.replace(/\D/g, "");

function getClientIp(req) {
  const direct = req.headers["x-real-ip"];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
  return "unknown";
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body
    : {};

  try {
    const pool = getPool();
    const ipHash = createHmac("sha256", process.env.DATABASE_URL)
      .update("faithcity-registration:" + getClientIp(req))
      .digest("hex");

    const limit = await pool.query(
      \`INSERT INTO public.registration_rate_limits
        (key_hash, window_started_at, request_count, expires_at)
       VALUES ($1, now(), 1, now() + interval '15 minutes')
       ON CONFLICT (key_hash) DO UPDATE SET
         request_count = CASE
           WHEN public.registration_rate_limits.window_started_at <= now() - interval '15 minutes' THEN 1
           ELSE public.registration_rate_limits.request_count + 1
         END,
         window_started_at = CASE
           WHEN public.registration_rate_limits.window_started_at <= now() - interval '15 minutes' THEN now()
           ELSE public.registration_rate_limits.window_started_at
         END,
         expires_at = now() + interval '15 minutes'
       RETURNING request_count\`,
      [ipHash]
    );

    if (limit.rows[0].request_count % 100 === 1) {
      await pool.query("DELETE FROM public.registration_rate_limits WHERE expires_at < now()");
    }

    if (limit.rows[0].request_count > 5) {
      res.setHeader("Retry-After", "900");
      return sendJson(res, 429, {
        ok: false,
        error: "Too many registration attempts. Please wait 15 minutes before trying again."
      });
    }

    if (clean(body.website)) {
      return sendJson(res, 400, { ok: false, error: "Unable to process this submission." });
    }

    const fullName = clean(body.fullName);
    const phone = clean(body.phone);
    const email = clean(body.email).toLowerCase();
    const gender = clean(body.gender);
    const address = clean(body.address);
    const memberCategory = clean(body.memberCategory);
    const preferredService = clean(body.preferredService);
    const consent = body.consentToContact === true;

    if (fullName.length < 3 || fullName.length > 120) {
      return sendJson(res, 400, { ok: false, error: "Please enter your full name (3–120 characters)." });
    }
    if (!validPhone(phone) || digitsOnly(phone).length < 7 || digitsOnly(phone).length > 15) {
      return sendJson(res, 400, { ok: false, error: "Please enter a valid phone number." });
    }
    if (email.length > 180 || !validEmail(email)) {
      return sendJson(res, 400, { ok: false, error: "Please enter a valid email address." });
    }
    if (gender.length > 30 || address.length > 240 ||
        memberCategory.length > 80 || preferredService.length > 80) {
      return sendJson(res, 400, { ok: false, error: "One or more fields are too long. Please review your details." });
    }
    if (!consent) {
      return sendJson(res, 400, { ok: false, error: "Please confirm whether Faith City may contact you about this registration." });
    }

    const normalizedPhone = digitsOnly(phone);
    const lockKeys = ["phone:" + normalizedPhone];
    if (email) lockKeys.push("email:" + email);
    lockKeys.sort();

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const key of lockKeys) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
      }

      const duplicate = await client.query(
        \`SELECT id FROM public.memberships
         WHERE regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = $1
            OR ($2 <> '' AND lower(coalesce(email, '')) = $2)
         LIMIT 1\`,
        [normalizedPhone, email]
      );

      if (duplicate.rowCount > 0) {
        await client.query("ROLLBACK");
        return sendJson(res, 409, {
          ok: false,
          error: "A registration with this phone number or email address already exists. Please contact the church office if you need help."
        });
      }

      const membershipNumber = "FC-PENDING-" + randomBytes(6).toString("hex").toUpperCase();
      const result = await client.query(
        \`INSERT INTO public.memberships
          (membership_number, full_name, phone, email, gender, address, member_category,
           preferred_service, status, is_new_member, consent_to_contact, first_visit_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',true,$9,CURRENT_DATE)
         RETURNING id, membership_number, status, created_at\`,
        [membershipNumber, fullName, phone, email || null, gender || null, address || null,
         memberCategory || null, preferredService || null, consent]
      );
      await client.query("COMMIT");

      return sendJson(res, 201, {
        ok: true,
        message: "Your registration has been received. A church representative will review it.",
        application: result.rows[0]
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("FaithCity member registration failed:", error.message);
    return sendJson(res, 500, {
      ok: false,
      error: "We could not submit your registration right now. Please try again later."
    });
  }
}
