import { createHash, createHmac } from "node:crypto";
import { getPool, sendJson } from "./_lib/db.js";
import { requireSession } from "./_lib/auth.js";

function makeToken(cardId) {
  // Use a dedicated secret when configured; DATABASE_URL is a private, high-entropy fallback.
  const secret = process.env.CARD_SIGNING_SECRET || process.env.DATABASE_URL;
  if (!secret) throw new Error("Card signing is not configured");
  const signature = createHmac("sha256", secret)
    .update("faithcity-membership-card:v1:" + cardId)
    .digest("base64url");
  return "fc1." + cardId + "." + signature;
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function getProfile(pool, authSubject) {
  const result = await pool.query(
    "SELECT id, is_active, email FROM public.user_profiles WHERE auth_subject = $1 LIMIT 1",
    [authSubject]
  );
  return result.rows[0] || null;
}

export default async function handler(req, res) {
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return sendJson(res, 405, { ok: false, error: "Method not allowed" });
    }

    const identity = await requireSession(req);
    const pool = getPool();
    const profile = await getProfile(pool, identity.sub);
    if (!profile || !profile.is_active) {
      return sendJson(res, 403, { ok: false, error: "Your FaithCity account is not active." });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const memberResult = await client.query(
        `SELECT id, full_name, membership_number, photo_url, status
           FROM public.memberships
          WHERE user_id = $1
          ORDER BY created_at DESC
          LIMIT 1
          FOR UPDATE`,
        [profile.id]
      );
      if (!memberResult.rowCount || memberResult.rows[0].status !== "approved") {
        await client.query("ROLLBACK");
        return sendJson(res, 404, {
          ok: false,
          error: "Your FaithCity membership is not active yet. Please contact the church office for help."
        });
      }
      const member = memberResult.rows[0];
      let existing = await client.query(
        `SELECT id, issued_at, expires_at
           FROM public.membership_cards
          WHERE membership_id = $1 AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > now())
          ORDER BY issued_at DESC
          LIMIT 1
          FOR UPDATE`,
        [member.id]
      );
      let card = existing.rows[0];
      if (!card) {
        const inserted = await client.query(
          `INSERT INTO public.membership_cards (membership_id, token_hash, issued_by)
           VALUES ($1, $2, NULL)
           RETURNING id, issued_at, expires_at`,
          [member.id, "pending:" + member.id]
        );
        card = inserted.rows[0];
        const token = makeToken(card.id);
        await client.query(
          "UPDATE public.membership_cards SET token_hash = $1 WHERE id = $2",
          [hashToken(token), card.id]
        );
        card.qrToken = token;
      } else {
        // Keep the stored verification hash in sync with the signed token returned to the member.
        // This also safely refreshes cards created before a signing-secret change.
        card.qrToken = makeToken(card.id);
        await client.query(
          "UPDATE public.membership_cards SET token_hash = $1 WHERE id = $2",
          [hashToken(card.qrToken), card.id]
        );
      }
      await client.query("COMMIT");
      return sendJson(res, 200, {
        ok: true,
        card: {
          fullName: member.full_name,
          membershipNumber: member.membership_number,
          photoUrl: member.photo_url,
          email: profile.email || "",
          issuedAt: card.issued_at,
          expiresAt: card.expires_at,
          qrToken: card.qrToken
        }
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity membership card request failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not load your membership card right now." });
  }
}
