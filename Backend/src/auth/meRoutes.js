import { Router } from "express";
import { accessFrom } from "./currentUser.js";
import { workspacePermissions } from "./permissions.js";
import { listAuditEvents } from "../audit/auditLog.js";

const router = Router();

// The signed-in user and what they may do in the current workspace, so the
// UI can show or hide actions (the API still checks every request).
router.get("/me", (req, res) => {
  const access = accessFrom(req);
  res.json({
    data: {
      user: { id: req.user.id, email: req.user.email, name: req.user.name, imageUrl: req.user.imageUrl },
      workspace: {
        organizationId: access.organizationId,
        role: access.role,
        permissions: workspacePermissions(access),
      },
    },
  });
});

// The current workspace's activity, newest first: ?limit=50&before=<event id>
router.get("/audit-events", async (req, res) => {
  res.json({ data: await listAuditEvents(accessFrom(req), { before: req.query.before, limit: req.query.limit }) });
});

export default router;
