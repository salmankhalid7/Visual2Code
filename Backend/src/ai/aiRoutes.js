import { Router } from "express";
import { listLiveModels } from "./liveModels.js";
import { describeProviders } from "./resolve.js";

const router = Router();

// Which AIs exist, which are connected, and their recommended models, for
// the model picker and the "Connect an AI" page.
router.get("/providers", (req, res) => {
  res.json({ data: describeProviders() });
});

// A provider's full model list, fetched live (cached ten minutes).
router.get("/providers/:provider/models", async (req, res) => {
  res.json({ data: await listLiveModels(req.params.provider) });
});

export default router;
