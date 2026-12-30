import { getPool, sendJson } from "../_lib/db.js";
import { requireSession } from "../_lib/auth.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  try {
    const identity = await requireSession(req);
    const pool = getPool();

    const profileResult = await pool.query(
      `SELECT id, full_name, email, phone, role, is_active
         FROM public.user_profiles
        WHERE auth_subject = $1
        LIMIT 1`,
      [identity.sub]
    );
    const profile = profileResult.rows[0];
    if (!profile || !profile.is_active) {
      return sendJson(res, 403, { ok: false, error: "Your FaithCity account is not active. Please contact the church office." });
    }

    const memberResult = await pool.query(
      `SELECT id, membership_number, full_name, phone, email, photo_url,
              status, joined_on, member_category, preferred_service
         FROM public.memberships
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 1`,
      [profile.id]
    );
    const membership = memberResult.rows[0] || null;

    let cardIssued = false;
    let attendance = [];
    let units = [];
    if (membership) {
      const [cardResult, attendanceResult, unitsResult] = await Promise.all([
        pool.query(
          `SELECT id FROM public.membership_cards
            WHERE membership_id = $1 AND revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > now())
            ORDER BY issued_at DESC LIMIT 1`,
          [membership.id]
        ),
        pool.query(
          `SELECT s.name AS service_name, s.service_date, a.checked_in_at, a.check_in_method
             FROM public.attendance a
             LEFT JOIN public.services s ON s.id = a.service_id
            WHERE a.membership_id = $1
            ORDER BY a.checked_in_at DESC
            LIMIT 8`,
          [membership.id]
        ),
        pool.query(
          `SELECT u.name, u.description, um.position_title, um.joined_on
             FROM public.unit_memberships um
             JOIN public.church_units u ON u.id = um.unit_id
            WHERE um.membership_id = $1
              AND um.status = 'active'
              AND u.is_active = true
            ORDER BY u.name
            LIMIT 20`,
          [membership.id]
        )
      ]);
      cardIssued = cardResult.rowCount > 0;
      attendance = attendanceResult.rows;
      units = unitsResult.rows;
    }

    const [notificationsResult, servicesResult, announcementsResult] = await Promise.all([
      pool.query(
        `SELECT id, title, message, notification_type, action_url, read_at, created_at
           FROM public.notifications
          WHERE user_id = $1
          ORDER BY created_at DESC
          LIMIT 8`,
        [profile.id]
      ),
      pool.query(
        `SELECT id, name, service_type, service_date, start_time, end_time, description
           FROM public.services
          WHERE service_date >= CURRENT_DATE
            AND lower(coalesce(status, '')) NOT IN ('cancelled', 'cancel')
          ORDER BY service_date, start_time NULLS FIRST
          LIMIT 6`
      ),
      pool.query(
        `SELECT id, body, created_at
           FROM public.community_posts
          WHERE lower(coalesce(visibility, '')) IN ('public', 'members', 'all')
          ORDER BY created_at DESC
          LIMIT 5`
      )
    ]);

    return sendJson(res, 200, {
      ok: true,
      profile: {
        fullName: profile.full_name,
        email: profile.email,
        phone: profile.phone,
        role: profile.role
      },
      membership: membership ? {
        id: membership.id,
        membershipNumber: membership.membership_number,
        fullName: membership.full_name,
        phone: membership.phone,
        email: membership.email,
        photoUrl: membership.photo_url,
        status: membership.status,
        joinedOn: membership.joined_on,
        memberCategory: membership.member_category,
        preferredService: membership.preferred_service,
        cardIssued
      } : null,
      attendance,
      units,
      notifications: notificationsResult.rows,
      upcomingServices: servicesResult.rows,
      announcements: announcementsResult.rows
    });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { ok: false, error: error.message });
    console.error("FaithCity member dashboard failed:", error.message);
    return sendJson(res, 500, { ok: false, error: "We could not load your member dashboard right now." });
  }
}
