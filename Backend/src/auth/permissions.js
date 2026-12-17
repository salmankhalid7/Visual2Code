import { httpError } from "../lib/httpError.js";

/**
 * Who may do what, in one place. Every project action checks a permission
 * here instead of comparing role names inline, so adding a role or changing
 * what a role can do is a one-line change to ROLE_PERMISSIONS.
 *
 * Roles come from Clerk: the role a member has in the active team
 * (Organization), carried in the session token. In a personal workspace the
 * user owns everything in it.
 */
export const Permission = Object.freeze({
  PROJECT_READ: "project:read",
  PROJECT_CREATE: "project:create",
  // Upload images, run AI generations/edits, save code, restore versions.
  PROJECT_EDIT: "project:edit",
  PROJECT_EXPORT: "project:export",
  // Delete any project in the workspace.
  PROJECT_DELETE: "project:delete",
  // Delete only projects you created.
  PROJECT_DELETE_OWN: "project:delete_own",
  AUDIT_READ: "audit:read",
  // Connect, replace, test and remove the workspace's own AI provider keys.
  // Everyone who can edit projects may *use* them.
  AI_KEYS_MANAGE: "ai_keys:manage",
  // See what the workspace's AI use cost, and set its monthly spending limit.
  USAGE_READ: "usage:read",
  USAGE_MANAGE: "usage:manage",
  // Add, switch on/off and remove the workspace's AI skills (src/skills/).
  // Everyone in the workspace can see them; they shape every generation.
  SKILLS_MANAGE: "skills:manage",
});

const P = Permission;
const ALL = Object.values(P);

export const ROLE_PERMISSIONS = Object.freeze({
  // Your own workspace: you can do everything, including see your activity.
  personal: new Set(ALL),
  // Team roles. org:admin and org:member are Clerk's built-in roles;
  // org:viewer is a custom role you add in the Clerk dashboard (see README).
  "org:admin": new Set(ALL),
  "org:member": new Set([P.PROJECT_READ, P.PROJECT_CREATE, P.PROJECT_EDIT, P.PROJECT_EXPORT, P.PROJECT_DELETE_OWN]),
  "org:viewer": new Set([P.PROJECT_READ, P.PROJECT_EXPORT]),
});

// A role this app doesn't know (e.g. a new custom role in Clerk) gets the
// least access until it is added above: read-only.
const FALLBACK_ROLE = "org:viewer";

/** The caller's permissions in their current workspace. */
export function permissionsFor(access) {
  if (!access.organizationId) return ROLE_PERMISSIONS.personal;
  return ROLE_PERMISSIONS[access.role] ?? ROLE_PERMISSIONS[FALLBACK_ROLE];
}

/**
 * Whether the caller may do `permission`, optionally on a specific project
 * (needed for "delete only your own").
 */
export function can(access, permission, project) {
  const granted = permissionsFor(access);
  if (permission === P.PROJECT_DELETE) {
    return granted.has(P.PROJECT_DELETE)
      || (granted.has(P.PROJECT_DELETE_OWN) && project?.userId != null && project.userId === access.user.id);
  }
  return granted.has(permission);
}

const DENIED = {
  [P.PROJECT_CREATE]: "You don't have permission to create projects in this team",
  [P.PROJECT_EDIT]: "You have view-only access to this project",
  [P.PROJECT_EXPORT]: "You don't have permission to download this project",
  [P.PROJECT_DELETE]: "Only team admins and the project's creator can delete it",
  [P.AUDIT_READ]: "Only team admins can view this team's activity",
  [P.AI_KEYS_MANAGE]: "Only team admins can connect or change this team's AI keys",
  [P.USAGE_READ]: "Only team admins can see this team's AI costs",
  [P.USAGE_MANAGE]: "Only team admins can change this team's spending limit",
  [P.SKILLS_MANAGE]: "Only team admins can change this team's skills",
};

/** Throws 403 unless the caller has the permission. */
export function assertCan(access, permission, project) {
  if (!can(access, permission, project)) {
    throw httpError(403, DENIED[permission] ?? "You don't have permission to do that");
  }
}

/**
 * The project actions the caller may take, for the UI to show or hide
 * buttons. The API still checks every action itself.
 */
export function projectPermissions(access, project) {
  return [P.PROJECT_READ, P.PROJECT_EDIT, P.PROJECT_EXPORT, P.PROJECT_DELETE]
    .filter((permission) => can(access, permission, project));
}

/** Workspace-level actions (not about one project). */
export function workspacePermissions(access) {
  return [P.PROJECT_CREATE, P.AUDIT_READ, P.AI_KEYS_MANAGE].filter((permission) => can(access, permission));
}
