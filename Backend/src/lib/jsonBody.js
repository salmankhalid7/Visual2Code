import express from "express";

export const DEFAULT_JSON_LIMIT = "100kb";

/**
 * JSON body parser. Routers mount it themselves; a route that accepts larger
 * bodies (e.g. saving a project's code) passes its own limit and is
 * registered before the router's default parser.
 */
export function jsonBody(limit = DEFAULT_JSON_LIMIT) {
  return express.json({ limit });
}
