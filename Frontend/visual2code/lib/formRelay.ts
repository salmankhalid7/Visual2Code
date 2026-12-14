/**
 * Forms in the preview. The preview is a sandboxed page with no origin of its
 * own, and browsers don't let such a page reach this app on a local or
 * private address (localhost in development). So inside the preview, a form
 * sending to this app's /api/forms/… hands the request to the app page
 * (Preview.tsx), which sends it and passes the answer back. Anything else
 * goes out as usual. On a public https address (production, published
 * sites) the site's own fetch works directly.
 */
const RELAY = `<script>(() => {
  const original = window.fetch;
  if (!original) return;
  let next = 0;
  const waiting = new Map();
  addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.source !== "v2c-forms" || !waiting.has(data.id)) return;
    const done = waiting.get(data.id);
    waiting.delete(data.id);
    done(data);
  });
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input && input.url;
    if (typeof url !== "string" || !/\\/api\\/forms\\/[A-Za-z0-9_-]{24}$/.test(url)) return original.apply(this, arguments);
    const body = init && typeof init.body === "string" ? init.body : init && init.body instanceof URLSearchParams ? init.body.toString() : null;
    const headers = new Headers((init && init.headers) || {});
    return new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, (answer) => answer.error ? reject(new TypeError(answer.error)) : resolve(new Response(answer.body || "", { status: answer.status, headers: { "Content-Type": "application/json" } })));
      parent.postMessage({ source: "v2c-preview", type: "form-send", id, url, body, contentType: headers.get("Content-Type") || "application/json" }, "*");
      setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); reject(new TypeError("Failed to fetch")); } }, 20000);
    });
  };
})();</script>`;

export function withFormRelay(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${RELAY}`) : `${RELAY}${html}`;
}

/** The app page's side: sends a relayed form post, only to this app's own form address. */
export async function sendRelayedForm(data: { url?: unknown; body?: unknown; contentType?: unknown }): Promise<{ status: number; body: string } | { error: string }> {
  try {
    const target = new URL(String(data.url));
    if (target.origin !== window.location.origin || !/^\/api\/forms\/[A-Za-z0-9_-]{24}$/.test(target.pathname)) return { error: "Failed to fetch" };
    const contentType = String(data.contentType ?? "");
    const response = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": /urlencoded/.test(contentType) ? "application/x-www-form-urlencoded" : /text\/plain/.test(contentType) ? "text/plain" : "application/json" },
      body: typeof data.body === "string" ? data.body.slice(0, 32_000) : null,
      credentials: "omit",
    });
    return { status: response.status, body: await response.text() };
  } catch {
    return { error: "Failed to fetch" };
  }
}
