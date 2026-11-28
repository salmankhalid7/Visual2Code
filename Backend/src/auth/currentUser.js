import { prisma } from "../prisma.js";
import { httpError } from "../lib/httpError.js";

/**
 * TEMPORARY identity stub until real authentication lands (Milestone 4).
 * Reads the user id from the `X-User-Id` header. Anyone can send any id,
 * so this must be replaced before the API is exposed publicly.
 */
export async function requireUser(req, res, next) {
  const raw = req.get("X-User-Id");
  const id = Number(raw);
  if (!raw || !Number.isInteger(id) || id <= 0) {
    return next(httpError(401, "X-User-Id header is required"));
  }

  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) return next(httpError(401, "Unknown user"));

  req.user = user;
  next();
}
