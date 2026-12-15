import { Router } from "express";
import { accessFrom } from "../auth/currentUser.js";
import { can, Permission } from "../auth/permissions.js";
import { prisma } from "../prisma.js";
import {
  deleteCredential,
  getCredentialCrypto,
  listCredentials,
  saveCredential,
  testCredential,
  workspaceCredentialIds,
  workspaceOf,
} from "./credentials.js";
import { listLiveModels } from "./liveModels.js";
import { describeProviders } from "./resolve.js";
import { modelRanking, pickRecommended } from "../compare/recommend.js";
import { addChatgptRoutes } from "./chatgpt/chatgptRoutes.js";

const pass = (req, res, next) => next();

/**
 * AI routes. `keyCheckLimit` rate-limits saving and testing keys (each one
 * calls the provider), so this server can't be used to test stolen keys.
 */
export function createAiRouter({ keyCheckLimit = pass } = {}) {
  const router = Router();

  // Which AIs exist, which are connected in this workspace (and with whose
  // key), and the default choice. Keys are never returned.
  router.get("/providers", async (req, res) => {
    const access = accessFrom(req);
    const described = describeProviders({ connected: await workspaceCredentialIds(access) });
    // Best value among the AIs this workspace can use, from AI comparisons.
    const available = new Set(described.providers.filter((p) => p.available).map((p) => p.id));
    const recommended = pickRecommended(await modelRanking(), (provider) => available.has(provider));
    res.json({
      data: {
        ...described,
        recommended,
        canManageKeys: can(access, Permission.AI_KEYS_MANAGE),
        keyStorageReady: getCredentialCrypto().enabled,
      },
    });
  });

  // A provider's full model list, fetched live with the workspace's own key
  // when it has one (cached ten minutes).
  router.get("/providers/:provider/models", async (req, res) => {
    const access = accessFrom(req);
    // A ChatGPT plan's models come from the person's own account.
    if (req.params.provider === "chatgpt") {
      res.json({ data: (await workspaceCredentialIds(access)).get("chatgpt")?.models ?? [] });
      return;
    }
    const own = (await workspaceCredentialIds(access)).get(req.params.provider);
    let apiKey;
    if (own) {
      const row = await prisma.aiCredential.findUnique({ where: { id: own.credentialId } });
      apiKey = getCredentialCrypto().decrypt(row.encryptedKey, { workspace: workspaceOf(access).workspace, provider: row.provider });
    }
    res.json({ data: await listLiveModels(req.params.provider, { apiKey }) });
  });

  // The workspace's own keys (bring your own key): metadata only.
  router.get("/credentials", async (req, res) => {
    res.json({ data: await listCredentials(accessFrom(req)) });
  });

  // Connect or replace a key: { "apiKey": "..." }. Checked with the provider
  // first; stored encrypted. Personal workspace or team admins only.
  router.put("/credentials/:provider", keyCheckLimit, async (req, res) => {
    res.json({ data: await saveCredential(accessFrom(req), req.params.provider, req.body) });
  });

  router.post("/credentials/:provider/test", keyCheckLimit, async (req, res) => {
    res.json({ data: await testCredential(accessFrom(req), req.params.provider) });
  });

  router.delete("/credentials/:provider", async (req, res) => {
    await deleteCredential(accessFrom(req), req.params.provider);
    res.status(204).end();
  });

  // "Connect ChatGPT": the person's own ChatGPT plan (src/ai/chatgpt/).
  addChatgptRoutes(router, { connectLimit: keyCheckLimit });

  return router;
}
