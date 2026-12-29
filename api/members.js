import { randomBytes } from "node:crypto";
import { getPool, sendJson } from "./_lib/db.js";

const clean = (value, max = 180) => typeof value === "string" ? value.trim().slice(0, max) : "";
const validEmail = value => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const validPhone = value => /^[+0-9()\-\s]{7,24}$/.test(value);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const fullName = clean(body.fullName, 120);
  const phone = clean(body.phone, 24);
  const email = clean(body.email, 180).toLowerCase();
  const gender = clean(body.gender, 30);
  const address = clean(body.address, 240);
  const memberCategory = clean(body.memberCategory, 80);
  const preferredService = clean(body.preferredService, 80);
  const consent = body.consentToContact === true;

  if (fullName.length < 3) return sendJson(res, 400, { ok: false, error: "Please enter your full name." });
  if (!validPhone(phone)) return sendJson(res, 400, { ok: false, error: "Please enter a valid phone number." });
  if (!validEmail(email)) return sendJson(res, 400, { ok: false, error: "Please enter a valid email address." });
  if (!consent) return sendJson(res, 400, { ok: false, error: "Please confirm whether Faith City may contact you about this registration." });

  try {
    const membershipNumber = "FC-PENDING-" + randomBytes(6).toString("hex").toUpperCase();
    const pool = getPool();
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
    return sendJson(res, 500, { ok: false, error: "We could not submit your registration right now. Please try again later." });
  }
}
