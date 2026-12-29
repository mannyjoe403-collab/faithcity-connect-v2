import { createHash } from "node:crypto";
import { getPool, sendJson } from "../_lib/db.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (token.length < 40 || token.length > 220 || !/^fc1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{40,50}$/.test(token)) {
    return sendJson(res, 404, { ok: false, valid: false, error: "This membership card is not valid." });
  }

  try {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const result = await getPool().query(
      `SELECT m.full_name, m.membership_number, m.photo_url,
              c.issued_at, c.expires_at
         FROM public.membership_cards c
         JOIN public.memberships m ON m.id = c.membership_id
        WHERE c.token_hash = $1
          AND c.revoked_at IS NULL
          AND (c.expires_at IS NULL OR c.expires_at > now())
          AND m.status = 'approved'
        LIMIT 1`,
      [tokenHash]
    );
    if (!result.rowCount) {
      return sendJson(res, 404, { ok: false, valid: false, error: "This membership card is not valid or has been replaced." });
    }
    const card = result.rows[0];
    return sendJson(res, 200, {
      ok: true,
      valid: true,
      member: {
        fullName: card.full_name,
        membershipNumber: card.membership_number,
        photoUrl: card.photo_url,
        issuedAt: card.issued_at,
        expiresAt: card.expires_at
      }
    });
  } catch (error) {
    console.error("FaithCity card verification failed:", error.message);
    return sendJson(res, 500, { ok: false, valid: false, error: "Card verification is temporarily unavailable." });
  }
}
