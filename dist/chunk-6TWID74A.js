#!/usr/bin/env node
import {
  resolveConnection
} from "./chunk-HOIDK4EJ.js";

// src/client/error.ts
var HasznoApiError = class extends Error {
  constructor(status, message, code, requestId, docs) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.docs = docs;
    this.name = "HasznoApiError";
  }
  status;
  code;
  requestId;
  docs;
  /** The server's Retry-After in milliseconds, uncapped. */
  retryAfterMs;
};
function docsUrl(value) {
  return typeof value === "string" && value.startsWith("https://docs.haszno.com/") && !/[\s\p{Cc}\p{Cf}]/u.test(value) ? value : void 0;
}
function isReadMethod(method) {
  return ["GET", "HEAD"].includes(method.toUpperCase());
}
function uncertainWrite(message) {
  return `${message.replace(/[\s.]+$/, "")}. A m\u0171velet eredm\xE9nye bizonytalan: lehet, hogy a szerver v\xE9grehajtotta. Miel\u0151tt megism\xE9tled, olvas\xE1ssal ellen\u0151rizd, hogy megt\xF6rt\xE9nt-e.`;
}
function lostWriteError(cause) {
  const error = new Error(uncertainWrite(`H\xE1l\xF3zati hiba: ${String(cause)}`), { cause });
  if (cause instanceof Error) error.name = cause.name;
  return error;
}

// src/client/tool-context.ts
var TOOL_HEADER_RE = /^[a-zA-Z0-9_.:\- ]{1,80}$/;
var _currentCommandPath;
function setCurrentCommandPath(path) {
  _currentCommandPath = path;
}
function currentToolName() {
  if (_currentCommandPath !== void 0 && TOOL_HEADER_RE.test(_currentCommandPath)) {
    return _currentCommandPath;
  }
  return void 0;
}

// src/client/http.ts
var SHOP_TOKEN_PREFIX = "haszno_";
function isShopToken(key) {
  return !!key?.startsWith(SHOP_TOKEN_PREFIX);
}
var CLI_VERSION = "0.9.0";
function buildAuthHeader(conn) {
  if (conn.apiKey) {
    if (isShopToken(conn.apiKey)) return { Authorization: `Bearer ${conn.apiKey}` };
    return { "x-api-key": conn.apiKey };
  }
  if (conn.basicAuth) {
    const encoded = Buffer.from(conn.basicAuth).toString("base64");
    return { Authorization: `Basic ${encoded}` };
  }
  return {};
}
var MAX_RETRY_AFTER_MS = 1e4;
function retryAfterMs(response) {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return void 0;
  const ms = /^\d+$/.test(value) ? Number(value) * 1e3 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(ms, 0) : void 0;
}
async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function request(method, path, body, opts) {
  const conn = resolveConnection(opts, process.env, opts.readConfig);
  const url = `${conn.baseUrl}${path}`;
  const fetchFn = opts.fetch ?? fetch;
  const maxRetries = opts.retry === false ? 1 : opts.maxRetries ?? 3;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const timeoutMs = opts.timeoutMs ?? 3e4;
  const toolName = currentToolName();
  const headers = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "User-Agent": `haszno-cli/${CLI_VERSION}`,
    ...buildAuthHeader(conn),
    ...toolName ? { "X-Haszno-Tool": toolName } : {}
  };
  const read = isReadMethod(method);
  let lastError;
  let retryAfter;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) await sleep(retryAfter ?? retryDelayMs * Math.pow(2, attempt - 1));
    retryAfter = void 0;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchFn(url, {
        method,
        headers,
        body: body !== void 0 ? JSON.stringify(body) : void 0,
        signal: controller.signal
      });
    } catch (err) {
      if (!read) throw lostWriteError(err);
      lastError = err;
      continue;
    } finally {
      clearTimeout(timer);
    }
    if ((response.status === 429 || read && response.status >= 500) && attempt < maxRetries - 1) {
      const asked = retryAfterMs(response);
      retryAfter = asked === void 0 ? void 0 : Math.min(asked, MAX_RETRY_AFTER_MS);
      lastError = new HasznoApiError(response.status, `HTTP ${response.status}`);
      continue;
    }
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      let code;
      let requestId;
      let docs;
      try {
        const json = await response.json();
        docs = docsUrl(json.docs);
        message = json.error || json.message || message;
        if (json.code) code = json.code;
        if (json.requestId) requestId = json.requestId;
      } catch {
      }
      if (!requestId) {
        const hdr = response.headers.get("x-request-id");
        if (hdr) requestId = hdr;
      }
      if (!read && response.status >= 500) message = uncertainWrite(message);
      const error = new HasznoApiError(response.status, message, code, requestId, docs);
      error.retryAfterMs = retryAfterMs(response);
      throw error;
    }
    try {
      const text = await response.text();
      if (!text) return void 0;
      return JSON.parse(text);
    } catch (err) {
      if (!read) throw lostWriteError(err);
      throw err;
    }
  }
  if (lastError instanceof HasznoApiError) throw lastError;
  throw new Error(`Network error after ${maxRetries} attempts: ${String(lastError)}`);
}
function get(path, opts) {
  return request("GET", path, void 0, opts);
}
function post(path, body, opts) {
  return request("POST", path, body, opts);
}
function put(path, body, opts) {
  return request("PUT", path, body, opts);
}
function patch(path, body, opts) {
  return request("PATCH", path, body, opts);
}
function del(path, opts) {
  return request("DELETE", path, void 0, opts);
}

export {
  HasznoApiError,
  docsUrl,
  isReadMethod,
  uncertainWrite,
  lostWriteError,
  setCurrentCommandPath,
  SHOP_TOKEN_PREFIX,
  isShopToken,
  buildAuthHeader,
  request,
  get,
  post,
  put,
  patch,
  del
};
//# sourceMappingURL=chunk-6TWID74A.js.map