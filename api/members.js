import { randomBytes } from "node:crypto";
import { getPool, sendJson } from "./_lib/db.js";

const clean = (value) => typeof value === "string" ? value.trim() : "";
const validEmail = value => !value || /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(value);
const validPhone = value => /^[+0-9()\\-\\s]{7,24}$/.test(value);
const digitsOnly = value => value.replace(/\\D/g, "");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body
    : {};

  // Hidden form field: normal visitors leave this empty; bots often fill it.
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

  try {
    const pool = getPool();
    const normalizedPhone = digitsOnly(phone);
    const duplicate = await pool.query(
      `SELECT id FROM public.memberships
       WHERE regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = $1
          OR ($2 <> '' AND lower(coalesce(email, '')) = $2)
       LIMIT 1`,
      [normalizedPhone, email]
    );

    if (duplicate.rowCount > 0) {
      return sendJson(res, 409, {
        ok: false,
        error: "A registration with this phone number or email address already exists. Please contact the church office if you need help."
      });
    }

    const membershipNumber = "FC-PENDING-" + randomBytes(6).toString("hex").toUpperCase();
    const result = await pool.query(
      `INSERT INTO public.memberships
        (membership_number, full_name, phone, email, gender, address, member_category,
         preferred_service, status, is_new_member, consent_to_contact, first_visit_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',true,$9,CURRENT_DATE)
       RETURNING id, membership_number, status, created_at`,
      [membershipNumber, fullName, phone, email || null, gender || null, address || null,
       memberCategory || null, preferredService || null, consent]
    );

    return sendJson(res, 201, {
      ok: true,
      message: "Your registration has been received. A church representative will review it.",
      application: result.rows[0]
    });
  } catch (error) {
    console.error("FaithCity member registration failed:", error.message);
    return sendJson(res, 500, {
      ok: false,
      error: "We could not submit your registration right now. Please try again later."
    });
  }
}
