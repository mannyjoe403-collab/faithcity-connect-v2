import { createRemoteJWKSet, jwtVerify } from "jose";

const issuer = process.env.CLERK_ISSUER;
let jwks;

function getJwks() {
  if (!issuer) throw new Error("CLERK_ISSUER is not configured");
  if (!jwks) {
    const normalized = issuer.replace(/\/$/, "");
    jwks = createRemoteJWKSet(new URL(normalized + "/.well-known/jwks.json"));
  }
  return jwks;
}

export async function requireSession(req) {
  const authorization = req.headers.authorization || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const error = new Error("Please sign in to continue.");
    error.status = 401;
    throw error;
  }

  try {
    const { payload } = await jwtVerify(match[1], getJwks(), {
      issuer: issuer.replace(/\/$/, ""),
      algorithms: ["RS256"],
      clockTolerance: 5
    });
    if (typeof payload.sub !== "string" || !payload.sub.startsWith("user_")) {
      throw new Error("Invalid account subject");
    }
    return payload;
  } catch {
    const error = new Error("Your sign-in session is invalid or expired. Please sign in again.");
    error.status = 401;
    throw error;
  }
}

export const STAFF_ROLES = new Set([
  "super_admin", "church_admin", "registration_officer",
  "attendance_officer", "follow_up_officer", "unit_leader", "pastor"
]);

export function roleLabel(role) {
  return ({
    member: "Member",
    super_admin: "Super Administrator",
    church_admin: "Church Administrator",
    registration_officer: "Registration Officer",
    attendance_officer: "Attendance Officer",
    follow_up_officer: "Follow-up Officer",
    unit_leader: "Unit Leader",
    pastor: "Pastor"
  })[role] || "Member";
}
