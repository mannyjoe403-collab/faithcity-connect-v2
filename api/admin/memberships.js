import { getPool, sendJson } from "../_lib/db.js";
import { requireSession } from "../_lib/auth.js";

const REVIEW_ROLES = new Set(["super_admin", "church_admin", "registration_officer"]);
const VALID_STATUSES = new Set(["pending", "approved", "rejected", "suspended"]);

async function getStaff(pool, subject) {
  const result = await pool.query(
    "SELECT id, full_name, role, is_active FROM public.user_profiles WHERE auth_subject = $1 LIMIT 1",
    [subject]
  );
  const profile = result.rows[0];
  if (!profile || !profile.is_active || !REVIEW_ROLES.has(profile.role)) {
    const error = new Error("Membership administration is restricted to authorised registration staff.");
    error.status = 403;
    throw error;
  }
  return profile;
}

export default async function handler(req, res) {
  try {
    const identity = await requireSession(req);
    const pool = getPool();
    const staff = await getStaff(pool, identity.sub);

    if (req.method === "GET") {
      const requested = typeof req.query?.status === "string" ? req.query.status : "pending";
      const status = VALID_STATUSES.has(requested) ? requested : "all";
      const search = typeof req.query?.q === "string" ? req.query.q.trim().slice(0, 100) : "";
      const result = await pool.query(
        `SELECT id, membership_number, full_name, phone, email, gender, address,
                member_category, preferred_service, status, created_at, joined_on,
                consent_to_contact, user_id, notes
           FROM public.memberships
          WHERE ($1 = 'all' OR status = $1)
            AND ($2 = '' OR full_name ILIKE '%' || $2 || '%'
                 OR membership_number ILIKE '%' || $2 || '%'
                 OR coalesce(phone, '') ILIKE '%' || $2 || '%'
                 OR coalesce(email, '') ILIKE '%' || $2 || '%')
          ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
          LIMIT 100`,
        [status, search]
      );
      const counts = await pool.query(
        "SELECT status, count(*)::int AS total FROM public.memberships GROUP BY status"
      );
      return sendJson(res, 200, {
        ok: true,
        staff: { fullName: staff.full_name, role: staff.role },
        memberships: result.rows,
        counts: Object.fromEntries(counts.rows.map(row => [row.status, row.total]))
      });
    }

    if (req.method === "POST") {
      const membershipId = typeof req.body?.membershipId === "string" ? req.body.membershipId.trim() : "";
      const action = typeof req.body?.action === "string" ? req.body.action.trim() : "";
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(membershipId)) {
        return sendJson(res, 400, { ok: false, error: "Select a valid membership application." });
      }
      if (!["approve", "reject", "suspend"].includes(action)) {
        return sendJson(res, 400, { ok: false, error: "Choose a valid review action." });
      }
      if (action !== "approve" && reason.length < 5) {
        return sendJson(res, 400, { ok: false, error: "Add a short reason before rejecting or suspending an application." });
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const locked = await client.query(
          "SELECT * FROM public.memberships WHERE id = $1 FOR UPDATE",
          [membershipId]
        );
        if (!locked.rowCount) {
          await client.query("ROLLBACK");
          return sendJson(res, 404, { ok: false, error: "Membership application not found." });
        }
        const before = locked.rows[0];
        let nextStatus;
        if (action === "approve" && before.status === "pending") nextStatus = "approved";
        else if (action === "reject" && before.status === "pending") nextStatus = "rejected";
        else if (action === "suspend" && before.status === "approved") nextStatus = "suspended";
        else {
          await client.query("ROLLBACK");
          return sendJson(res, 409, { ok: false, error: "This application cannot receive that action from its current status." });
        }

        let membershipNumber = before.membership_number;
        let joinedOn = before.joined_on;
        if (action === "approve") {
          const year = new Date().getUTCFullYear();
          await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["faithcity-membership-number:" + year]);
          const sequence = await client.query(
            `SELECT COALESCE(MAX(split_part(membership_number, '-', 3)::bigint), 0) + 1 AS next_number
               FROM public.memberships
              WHERE membership_number ~ ('^FC-' || $2 || '-[0-9]+`,
            ["FC-" + year + "-%", String(year)]
          );
          membershipNumber = "FC-" + year + "-" + String(sequence.rows[0].next_number).padStart(5, "0");
          joinedOn = joinedOn || new Date().toISOString().slice(0, 10);
        }

        const note = reason ? reason : null;
        const updated = await client.query(
          `UPDATE public.memberships
              SET status = $2,
                  membership_number = $3,
                  joined_on = $4,
                  notes = CASE WHEN $5::text IS NULL THEN notes
                               WHEN coalesce(notes, '') = '' THEN $5
                               ELSE notes || E'\\n' || $5 END,
                  updated_at = now()
            WHERE id = $1
            RETURNING id, membership_number, full_name, status, joined_on, user_id`,
          [membershipId, nextStatus, membershipNumber, joinedOn, note]
        );
        await client.query(
          `INSERT INTO public.audit_logs
             (actor_user_id, action, entity_type, entity_id, before_data, after_data)
           VALUES ($1, $2, 'membership', $3, $4::jsonb, $5::jsonb)`,
          [staff.id, "membership_" + action, membershipId, JSON.stringify({
            status: before.status, membership_number: before.membership_number
          }), JSON.stringify({
            status: nextStatus, membership_number: membershipNumber, reason
          })]
        );
        await client.query("COMMIT");
        return sendJson(res, 200, {
          ok: true,
          message: action === "approve" ? "Membership approved and permanent membership number assigned." :
            action === "reject" ? "Membership application rejected." : "Membership suspended.",
          membership: updated.rows[0],
          accountLinked: Boolean(updated.rows[0].user_id)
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
    console.error("FaithCity membership administration failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not complete this membership review right now." });
  }
}
)`,
            ["FC-" + year + "-%"]
          );
          membershipNumber = "FC-" + year + "-" + String(sequence.rows[0].next_number).padStart(5, "0");
          joinedOn = joinedOn || new Date().toISOString().slice(0, 10);
        }

        const note = reason ? reason : null;
        const updated = await client.query(
          `UPDATE public.memberships
              SET status = $2,
                  membership_number = $3,
                  joined_on = $4,
                  notes = CASE WHEN $5::text IS NULL THEN notes
                               WHEN coalesce(notes, '') = '' THEN $5
                               ELSE notes || E'\\n' || $5 END,
                  updated_at = now()
            WHERE id = $1
            RETURNING id, membership_number, full_name, status, joined_on, user_id`,
          [membershipId, nextStatus, membershipNumber, joinedOn, note]
        );
        await client.query(
          `INSERT INTO public.audit_logs
             (actor_user_id, action, entity_type, entity_id, before_data, after_data)
           VALUES ($1, $2, 'membership', $3, $4::jsonb, $5::jsonb)`,
          [staff.id, "membership_" + action, membershipId, JSON.stringify({
            status: before.status, membership_number: before.membership_number
          }), JSON.stringify({
            status: nextStatus, membership_number: membershipNumber, reason
          })]
        );
        await client.query("COMMIT");
        return sendJson(res, 200, {
          ok: true,
          message: action === "approve" ? "Membership approved and permanent membership number assigned." :
            action === "reject" ? "Membership application rejected." : "Membership suspended.",
          membership: updated.rows[0],
          accountLinked: Boolean(updated.rows[0].user_id)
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
    console.error("FaithCity membership administration failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not complete this membership review right now." });
  }
}
