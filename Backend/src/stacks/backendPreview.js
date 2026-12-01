import { transform } from "esbuild";

/**
 * The backend of a full-stack project, inside a preview.
 *
 * A preview can't run the generated Express server, and the AI's code is
 * never run on this server. Instead the page itself carries a small copy of
 * the backend: SQLite compiled to WebAssembly (sql.js, loaded from the CDN
 * the previews already use) with the project's schema.sql applied, and a
 * minimal stand-in for Express that runs the project's own server/routes.js
 * and answers fetch("/api/…") calls. It lives in the page's memory, so data
 * lasts until the preview reloads. It mirrors the real server's behaviour
 * where code can tell the difference: parameters can only be strings,
 * numbers or null, and req.body is undefined when nothing was sent.
 *
 * The runtime below is plain browser JavaScript with no backticks, so it can
 * sit inside a template string. The app's own preview has an
 * identical copy (Frontend/visual2code/lib/previewApi.ts); a test keeps
 * them the same.
 */

export const SQL_JS_VERSION = "1.17.0";

// <runtime>
export const PREVIEW_API_RUNTIME = String.raw`(() => {
  "use strict";
  const api = window.__V2C_API__;
  if (!api || window.__v2cApiInstalled) return;
  window.__v2cApiInstalled = true;
  const SQL_BASE = "https://cdn.jsdelivr.net/npm/sql.js@__SQL_JS_VERSION__/dist/";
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
})();`.replace("__SQL_JS_VERSION__", SQL_JS_VERSION);
// </runtime>

/**
 * The scripts that give a preview page its backend, to go first in <head>:
 * the project's schema and routes (as plain JavaScript), then the runtime.
 */
export async function previewApiScripts(files) {
  const routes = await transform(files["server/routes.js"] ?? "export function registerRoutes() {}", { loader: "js", format: "cjs", target: "es2022" });
  const data = {
    schema: files["server/schema.sql"] ?? "",
    routes: routes.code,
  };
  return `<script>window.__V2C_API__ = ${embedJson(data)};</script><script>${PREVIEW_API_RUNTIME.replace(/<\/script/gi, "<\\/script")}</script>`;
}

/** Makes a value safe to embed inside an inline <script>. */
function embedJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Adds the backend scripts to a preview page, right after <head>. */
export function withPreviewApi(html, scripts) {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${scripts}`) : `${scripts}${html}`;
}
