import { Router } from "express";
import { sharedAssetContent, viewSharedProject } from "./lifecycleService.js";

/**
 * What a share link opens, for anyone with the link: no session needed. The
 * token in the address is the whole secret (lifecycleService.js).
 */
export function createShareRouter() {
  const router = Router();

  router.get("/:token", async (req, res) => {
    res.set({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" });
    res.json({ data: await viewSharedProject(req.params.token) });
  });

  router.get("/:token/assets/:assetId/content", async (req, res) => {
    const { asset, buffer } = await sharedAssetContent(req.params.token, req.params.assetId);
    res.set({
      "Content-Type": asset.mimeType,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      // Opened directly, a file (an SVG, say) can't run anything here.
      "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; sandbox",
    });
    res.send(buffer);
  });

  return router;
}
