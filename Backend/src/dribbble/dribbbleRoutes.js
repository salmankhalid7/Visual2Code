import { Router } from "express";
import { badRequest } from "../lib/httpError.js";
import { accessFrom } from "../auth/currentUser.js";
import { extractDesign, findReferences, generateFromPrompt } from "./dribbbleService.js";

/**
 * The Dribbble pipeline's API. All routes are signed-in (mounted in app.js).
 *
 *   POST /dribbble/references  { prompt }        -> ranked design references
 *   POST /dribbble/extract     { url, ai? }      -> capture + design system
 *   POST /dribbble/generate    { prompt, stack?, ai?, maxReferences? }
 *                                                -> full pipeline -> site files
 *
 * `searchLimit` and `generateLimit` are rate-limit middleware passed in by
 * app.js (search is cheap, a build is not), so each route is capped
 * independently.
 */
export function createDribbbleRouter({ searchLimit, generateLimit } = {}) {
  const router = Router();

  router.post("/references", ...(searchLimit ? [searchLimit] : []), async (req, res, next) => {
    try {
      res.json({ data: await findReferences(accessFrom(req), req.body?.prompt) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/extract", ...(generateLimit ? [generateLimit] : []), async (req, res, next) => {
    try {
      if (!req.body?.url) throw badRequest('Send { "url": "https://dribbble.com/shots/…" }.');
      res.json({ data: await extractDesign(accessFrom(req), req.body) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/generate", ...(generateLimit ? [generateLimit] : []), async (req, res, next) => {
    try {
      res.json({ data: await generateFromPrompt(accessFrom(req), req.body) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export default createDribbbleRouter();
