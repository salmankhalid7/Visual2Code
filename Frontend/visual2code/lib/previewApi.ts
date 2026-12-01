import { transform } from "sucrase";

/**
 * The backend of a full-stack project, inside the app's preview. A preview
 * can't run the project's Express server, so the page carries a small copy of
 * it instead: SQLite compiled to WebAssembly (sql.js) with the project's
 * schema.sql applied, and a minimal stand-in for Express that runs the
 * project's own server/routes.js and answers fetch("/api/…") calls. Its data
 * lives in the page and lasts until the preview reloads.
 *
 * The runtime is the same code the server's previews use
 * (Backend/src/stacks/backendPreview.js), and a backend test fails if the
 * two copies differ: change it there, then copy it here.
 */

// <runtime>
export const PREVIEW_API_RUNTIME = String.raw`(() => {
  "use strict";
  const api = window.__V2C_API__;
  if (!api || window.__v2cApiInstalled) return;
  window.__v2cApiInstalled = true;
  const SQL_BASE = "https://cdn.jsdelivr.net/npm/sql.js@1.17.0/dist/";
  const nativeFetch = window.fetch.bind(window);
  const routes = [];
  let ready = null;

  const report = (message) => {
    try { parent.postMessage({ source: "v2c-preview", type: "error", message: String(message) }, "*"); } catch (e) {}
  };

  const escapeRegExp = (text) => text.replace(/[.*+?^$|()[\]{}\\]/g, "\\$&");
  const compile = (path) => {
    const names = [];
    const pattern = path.split("/").map((part) => {
      if (part.charAt(0) === ":") { names.push(part.slice(1)); return "([^/]+)"; }
      return escapeRegExp(part);
    }).join("/");
    return { names, re: new RegExp("^" + pattern + "/?$") };
  };

  const checkParams = (params) => {
    params.forEach((value, index) => {
      const ok = value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint";
      if (!ok) throw new TypeError("Provided value cannot be bound to SQLite parameter " + (index + 1) + ".");
    });
  };

  const makeDatabase = (SQL) => {
    const sqlDb = new SQL.Database();
    const rows = (sql, params) => {
      checkParams(params);
      const statement = sqlDb.prepare(sql);
      try {
        statement.bind(params);
        const out = [];
        while (statement.step()) out.push(statement.getAsObject());
        return out;
      } finally { statement.free(); }
    };
    sqlDb.exec(api.schema);
    return {
      exec: (sql) => { sqlDb.exec(sql); },
      prepare: (sql) => ({
        all: (...params) => rows(sql, params),
        get: (...params) => rows(sql, params)[0],
        run: (...params) => {
          checkParams(params);
          const statement = sqlDb.prepare(sql);
          try { statement.run(params); } finally { statement.free(); }
          const id = sqlDb.exec("SELECT last_insert_rowid()")[0].values[0][0];
          return { changes: sqlDb.getRowsModified(), lastInsertRowid: id };
        },
      }),
    };
  };

  const setup = (SQL) => {
    const db = makeDatabase(SQL);
    const app = {};
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      app[method] = (path, ...handlers) => {
        routes.push(Object.assign({ method: method.toUpperCase(), handlers: handlers.flat() }, compile(path)));
        return app;
      };
    });
    const module = { exports: {} };
    new Function("exports", "module", api.routes)(module.exports, module);
    const register = module.exports.registerRoutes;
    if (typeof register !== "function") throw new Error("server/routes.js must export a function registerRoutes(app, db)");
    register(app, db);
  };

  const load = () => {
    if (!ready) {
      ready = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = SQL_BASE + "sql-wasm.js";
        script.onload = resolve;
        script.onerror = () => reject(new Error("The preview's database couldn't be loaded"));
        document.head.appendChild(script);
      }).then(() => window.initSqlJs({ locateFile: (file) => SQL_BASE + file })).then(setup);
    }
    return ready;
  };

  const makeResponse = () => {
    let status = 200;
    const headers = {};
    let sent = false;
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    const send = (body) => {
      if (sent) return res;
      sent = true;
      finish({ status, headers, body });
      return res;
    };
    const res = {
      get headersSent() { return sent; },
      status: (code) => { status = code; return res; },
      set: (name, value) => { headers[String(name).toLowerCase()] = String(value); return res; },
      type: (kind) => res.set("content-type", { json: "application/json", html: "text/html", text: "text/plain" }[kind] || kind),
      json: (body) => { headers["content-type"] = "application/json; charset=utf-8"; return send(body === undefined ? "" : JSON.stringify(body)); },
      send: (body) => {
        if (body !== null && typeof body === "object") return res.json(body);
        if (!headers["content-type"]) headers["content-type"] = "text/html; charset=utf-8";
        return send(body === undefined || body === null ? "" : String(body));
      },
      sendStatus: (code) => { status = code; headers["content-type"] = "text/plain; charset=utf-8"; return send(String(code)); },
      end: (body) => send(body === undefined ? "" : String(body)),
    };
    res.header = res.set;
    return { res, done, isSent: () => sent };
  };

  const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

  const dispatch = async (method, rawUrl, headers, rawBody) => {
    try {
      await load();
    } catch (error) {
      report("The preview's server couldn't start: " + (error && error.message ? error.message : error));
      return jsonResponse(500, { error: "Something went wrong" });
    }
    const url = new URL(rawUrl, "http://preview.local");
    for (const route of routes) {
      if (route.method !== method) continue;
      const match = route.re.exec(url.pathname);
      if (!match) continue;
      const params = {};
      route.names.forEach((name, index) => { params[name] = decodeURIComponent(match[index + 1]); });
      let body;
      if (rawBody) {
        if ((headers["content-type"] || "").indexOf("json") >= 0) {
          try { body = JSON.parse(rawBody); } catch (error) { return jsonResponse(400, { error: error.message }); }
        }
      }
      const query = {};
      url.searchParams.forEach((value, key) => { query[key] = value; });
      const req = { method, path: url.pathname, url: url.pathname + url.search, params, query, body, headers, get: (name) => headers[String(name).toLowerCase()] };
      const { res, done, isSent } = makeResponse();
      try {
        const chain = route.handlers;
        let index = 0;
        const next = async () => {
          const handler = chain[index++];
          if (handler) await handler(req, res, next);
        };
        await next();
      } catch (error) {
        console.error(error);
        report(method + " " + url.pathname + " failed: " + (error && error.message ? error.message : error));
        if (!isSent()) return jsonResponse(500, { error: "Something went wrong" });
      }
      const result = await Promise.race([done, new Promise((resolve) => setTimeout(() => resolve(null), 3000))]);
      if (!result) {
        report(method + " " + url.pathname + " never sent a response");
        return jsonResponse(500, { error: "Something went wrong" });
      }
      const empty = result.status === 204 || result.status === 205 || result.status === 304;
      return new Response(empty ? null : result.body, { status: result.status, headers: result.headers });
    }
    return jsonResponse(404, { error: "Not found" });
  };

  const ownApi = (value) => {
    if (typeof value !== "string") return false;
    if (/^\/api(?:[\/?#]|$)/.test(value)) return true;
    try {
      const url = new URL(value, document.baseURI);
      return url.origin !== "null" && url.origin === new URL(document.baseURI).origin && /^\/api(?:\/|$)/.test(url.pathname);
    } catch (error) { return false; }
  };

  window.fetch = async (input, init) => {
    const isRequest = typeof Request !== "undefined" && input instanceof Request;
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : isRequest ? input.url : "";
    if (!ownApi(target)) return nativeFetch(input, init);
    const method = String((init && init.method) || (isRequest && input.method) || "GET").toUpperCase();
    const headers = {};
    new Headers((init && init.headers) || (isRequest ? input.headers : undefined)).forEach((value, key) => { headers[key] = value; });
    let body = init && init.body;
    if (body === undefined && isRequest) body = await input.clone().text();
    return dispatch(method, target, headers, typeof body === "string" ? body : body ? String(body) : "");
  };
})();`;
// </runtime>

/** Makes a value safe to embed inside an inline <script>. */
function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** The scripts that give a preview page its backend, to go first in <head>. */
export function previewApiScripts(files: Record<string, string>): string {
  let routes: string;
  try {
    routes = transform(files["server/routes.js"] ?? "export function registerRoutes() {}", { transforms: ["imports"] }).code;
  } catch (error) {
    // The page's first call to the API reports this in the preview.
    const message = error instanceof Error ? error.message : String(error);
    routes = `throw new Error(${JSON.stringify(`server/routes.js: ${message}`)});`;
  }
  const data = { schema: files["server/schema.sql"] ?? "", routes };
  return `<script>window.__V2C_API__ = ${embedJson(data)};</script><script>${PREVIEW_API_RUNTIME.replace(/<\/script/gi, "<\\/script")}</script>`;
}

/** The preview page with the project's backend, when it has one. */
export function withPreviewApi(html: string, files: Record<string, string>): string {
  if (typeof files["server/routes.js"] !== "string") return html;
  const scripts = previewApiScripts(files);
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${scripts}`) : `${scripts}${html}`;
}
