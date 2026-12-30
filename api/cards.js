import { createHash, createHmac } from "node:crypto";
import { getPool, sendJson } from "./_lib/db.js";
import { requireSession } from "./_lib/auth.js";

const CARD_ISSUER_ROLES = new Set(["super_admin", "church_admin", "registration_officer"]);

function makeToken(cardId) {
  if (!process.env.CARD_SIGNING_SECRET) throw new Error("Card signing is not configured");
  const signature = createHmac("sha256", process.env.CARD_SIGNING_SECRET)
    .update("faithcity-membership-card:v1:" + cardId)
    .digest("base64url");
  return "fc1." + cardId + "." + signature;
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function getProfile(pool, authSubject) {
  const result = await pool.query(
    "SELECT id, role, is_active FROM public.user_profiles WHERE auth_subject = $1 LIMIT 1",
    [authSubject]
  );
  return result.rows[0] || null;
}

export default async function handler(req, res) {
  try {
    const identity = await requireSession(req);
    const pool = getPool();
    const profile = await getProfile(pool, identity.sub);
    if (!profile || !profile.is_active) {
      return sendJson(res, 403, { ok: false, error: "Your FaithCity account is not active." });
    }

    if (req.method === "GET") {
      const result = await pool.query(
        `SELECT m.full_name, m.membership_number, m.photo_url, m.status,
                c.id AS card_id, c.issued_at, c.expires_at
           FROM public.memberships m
           LEFT JOIN LATERAL (
             SELECT id, issued_at, expires_at
               FROM public.membership_cards
              WHERE membership_id = m.id
                AND revoked_at IS NULL
                AND (expires_at IS NULL OR expires_at > now())
              ORDER BY issued_at DESC
              LIMIT 1
           ) c ON true
          WHERE m.user_id = $1 AND m.status = 'approved'
          ORDER BY m.created_at DESC
          LIMIT 1`,
        [profile.id]
      );
      if (!result.rowCount || result.rows[0].status !== "approved") {
        return sendJson(res, 404, {
          ok: false,
          error: "No approved membership is linked to this account yet. A church administrator must approve and link your membership first."
        });
      }
      const row = result.rows[0];
      if (!row.card_id) {
        return sendJson(res, 404, {
          ok: false,
          error: "Your membership is approved, but your digital card has not been issued yet."
        });
      }
      const token = makeToken(row.card_id);
      return sendJson(res, 200, {
        ok: true,
        card: {
          fullName: row.full_name,
          membershipNumber: row.membership_number,
          photoUrl: row.photo_url,
          issuedAt: row.issued_at,
          expiresAt: row.expires_at,
          qrToken: token
        }
      });
    }

    if (req.method === "POST") {
      if (!CARD_ISSUER_ROLES.has(profile.role)) {
        return sendJson(res, 403, { ok: false, error: "Only authorised church staff can issue or replace membership cards." });
      }
      const membershipNumber = typeof req.body?.membershipNumber === "string"
        ? req.body.membershipNumber.trim()
        : "";
      const replace = req.body?.replace === true;
      if (membershipNumber.length < 5 || membershipNumber.length > 80) {
        return sendJson(res, 400, { ok: false, error: "Enter a valid membership number." });
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const memberResult = await client.query(
          `SELECT id, user_id, full_name, membership_number, photo_url, status
             FROM public.memberships
            WHERE membership_number = $1
            FOR UPDATE`,
          [membershipNumber]
        );
        if (!memberResult.rowCount) {
          await client.query("ROLLBACK");
          return sendJson(res, 404, { ok: false, error: "Membership record not found." });
        }
        const member = memberResult.rows[0];
        if (member.status !== "approved") {
          await client.query("ROLLBACK");
          return sendJson(res, 409, { ok: false, error: "A card can only be issued to an approved member." });
        }

        const existing = await client.query(
          `SELECT id, issued_at, expires_at
             FROM public.membership_cards
            WHERE membership_id = $1 AND revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > now())
            ORDER BY issued_at DESC
            LIMIT 1
            FOR UPDATE`,
          [member.id]
        );

        if (existing.rowCount && !replace) {
          await client.query("COMMIT");
          const current = existing.rows[0];
          const token = makeToken(current.id);
          return sendJson(res, 200, {
            ok: true,
            reused: true,
            card: {
              fullName: member.full_name,
              membershipNumber: member.membership_number,
              photoUrl: member.photo_url,
              issuedAt: current.issued_at,
              expiresAt: current.expires_at,
              qrToken: token
            }
          });
        }

        const inserted = await client.query(
          `INSERT INTO public.membership_cards (membership_id, token_hash, issued_by)
           VALUES ($1, $2, $3)
           RETURNING id, issued_at, expires_at`,
          [member.id, "pending:" + member.id, profile.id]
        );
        const newCard = inserted.rows[0];
        const token = makeToken(newCard.id);
        await client.query(
          "UPDATE public.membership_cards SET token_hash = $1 WHERE id = $2",
          [hashToken(token), newCard.id]
        );
        if (existing.rowCount) {
          await client.query(
            `UPDATE public.membership_cards
                SET revoked_at = now(), replaced_by_card_id = $1
              WHERE id = $2`,
            [newCard.id, existing.rows[0].id]
          );
        }
        if (member.user_id) {
          const preferenceResult = await client.query(
            "SELECT preferences FROM public.user_preferences WHERE user_id = $1 LIMIT 1",
            [member.user_id]
          );
          const notificationPreferences = preferenceResult.rows[0]?.preferences?.notifications || {};
          if (notificationPreferences.membershipUpdates !== false) {
            await client.query(
              \`INSERT INTO public.notifications (user_id, title, message, notification_type, action_url)
               VALUES ($1, $2, $3, 'membership_update', '/membership-card.html')\`,
              [member.user_id,
                existing.rowCount ? "Your membership card was replaced" : "Your membership card is ready",
                "Your digital membership card and QR verification are now available in FAITHCITY CONNECT."]
            );
          }
        }
        await client.query("COMMIT");
        return sendJson(res, 201, {
          ok: true,
          replaced: existing.rowCount > 0,
          card: {
            fullName: member.full_name,
            membershipNumber: member.membership_number,
            photoUrl: member.photo_url,
            issuedAt: newCard.issued_at,
            expiresAt: newCard.expires_at,
            qrToken: token
          }
        });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    res.setHeader("Allow", "GET, POST");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity membership card request failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not process the membership card request right now." });
  }
}
