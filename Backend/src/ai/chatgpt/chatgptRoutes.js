import { Router } from "express";
import { accessFrom } from "../../auth/currentUser.js";
import { env } from "../../env.js";
import {
  acknowledgeChatgptNotice,
  completeChatgptConnect,
  disconnectChatgpt,
  getChatgptStatus,
  resumeChatgpt,
  startChatgptConnect,
} from "./chatgptService.js";

const STATE_COOKIE = "v2c_chatgpt_state";

function cookieValue(req, name) {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

/**
 * Where OpenAI sends the browser back after "Connect ChatGPT". No session of
 * ours: the one-time state (kept on the server, and in a cookie on this
 * browser) says who started it. Always ends back in the app with
 * ?chatgpt=<outcome>.
 */
export function createChatgptCallbackRouter() {
  const router = Router();
  router.get("/", async (req, res) => {
    const query = (name) => (typeof req.query[name] === "string" ? req.query[name] : null);
    const { returnTo, result } = await completeChatgptConnect({
      code: query("code"),
      state: query("state"),
      error: query("error"),
      cookieState: cookieValue(req, STATE_COOKIE),
    });
    const separator = returnTo.includes("?") ? "&" : "?";
    res
      .set("Cache-Control", "no-store")
      .append("Set-Cookie", `${STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
      .redirect(302, `${env.appUrl}${returnTo}${separator}chatgpt=${result}`);
  });
  return router;
}

/** The signed-in person's ChatGPT connection: /ai/chatgpt/… */
export function addChatgptRoutes(router, { connectLimit = (req, res, next) => next() } = {}) {
  router.get("/chatgpt", async (req, res) => {
    res.json({ data: await getChatgptStatus(accessFrom(req)) });
  });
  // { "returnTo": "/settings/ai" }: the OpenAI address to send the browser to.
  router.post("/chatgpt/connect", connectLimit, async (req, res) => {
    const { url, state } = await startChatgptConnect(accessFrom(req), { returnTo: req.body?.returnTo });
    const secure = env.appUrl.startsWith("https:") ? "; Secure" : "";
    res.append("Set-Cookie", `${STATE_COOKIE}=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
    res.json({ data: { url } });
  });
  // "I have usage again": lets plan requests run again after a limit.
  router.post("/chatgpt/resume", async (req, res) => {
    res.json({ data: await resumeChatgpt(accessFrom(req)) });
  });
  // "Got it" on "You're using your ChatGPT plan".
  router.post("/chatgpt/notice", async (req, res) => {
    await acknowledgeChatgptNotice(accessFrom(req));
    res.status(204).end();
  });
  router.delete("/chatgpt", async (req, res) => {
    await disconnectChatgpt(accessFrom(req));
    res.status(204).end();
  });
}
