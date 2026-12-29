#!/usr/bin/env node
import {
  resolveConnection
} from "./chunk-PEKQVHPX.js";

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
  /** Another document the refusal is about (`documentId` in the envelope). */
  documentId;
  /** Proposed request for owner approval after a rejected limit change. */
  approvalRequest;
  /** An earlier attempt of the same write got no clear answer: it may have been carried out although this one was refused. */
  mayHaveRun;
};
var DAILY_LIMIT_CODES = ["credit_limit", "daily_spend_cap", "cached_quota", "token_daily_cap", "agent_daily_cap", "new_sender_limit"];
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
var CodedError = class extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
  code;
};
var invalidResponse = (cause) => Object.assign(new CodedError("A szerver nem \xE9rtelmezhet\u0151 v\xE1laszt adott (nem JSON).", "invalid_response"), { cause });
var NetworkError = class extends Error {
  code = "network_error";
  /** For the person at the terminal; fetch hides the reason ("fetch failed") one level down. */
  text;
  constructor(cause, attempts = 1) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    const inner = cause instanceof Error ? cause.cause?.code : void 0;
    this.text = `A Haszno szervere nem \xE9rhet\u0151 el${attempts > 1 ? `, ${attempts} pr\xF3b\xE1lkoz\xE1s ut\xE1n sem` : ""} (${typeof inner === "string" ? inner : this.message}).`;
    if (cause instanceof Error) this.name = cause.name;
  }
};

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

// src/client/secure-url.ts
function isSecureUrl(url) {
  return url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}
function assertSecureUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("\xC9rv\xE9nytelen API-c\xEDm. Ellen\u0151rizd a --api-url / HASZNO_API_URL \xE9rt\xE9k\xE9t.");
  }
  if (!isSecureUrl(parsed)) {
    throw new Error("A Haszno API csak https c\xEDmen \xE9rhet\u0151 el (http csak ezen a g\xE9pen: localhost, 127.0.0.1).");
  }
}

// package.json
var package_default = {
  name: "@haszno/cli",
  version: "0.36.0",
  description: "Haszno CLI \u2014 query and act on your dropshipping data from the terminal",
  license: "MIT",
  type: "module",
  main: "./dist/index.js",
  types: "./dist/index.d.ts",
  bin: {
    haszno: "dist/index.js"
  },
  exports: {
    ".": {
      import: {
        types: "./dist/index.d.ts",
        default: "./dist/index.js"
      }
    }
  },
  files: [
    "dist",
    "README.md",
    "README.hu.md"
  ],
  scripts: {
    build: "tsup",
    bump: "npm version patch --no-git-tag-version && npm run build",
    "bump:minor": "npm version minor --no-git-tag-version && npm run build",
    dev: "tsup --watch",
    typecheck: "tsc --noEmit",
    test: "vitest run --passWithNoTests"
  },
  dependencies: {
    "@modelcontextprotocol/sdk": "^1.32.2",
    "@vercel/blob": "^2.9.0",
    commander: "^12.1.0",
    zod: "^4.0"
  },
  devDependencies: {
    "@types/node": "^22.20.5",
    tsup: "^8.3.0",
    typescript: "^5.5.4",
    vitest: "^2.1.4"
  },
  engines: {
    node: ">=20"
  },
  repository: {
    type: "git",
    url: "git+https://github.com/haszno-labs/haszno-cli.git"
  },
  publishConfig: {
    access: "public"
  }
};

// src/client/version.ts
var CLI_VERSION = package_default.version;

// src/client/http.ts
var SHOP_TOKEN_PREFIX = "haszno_";
function isShopToken(key) {
  return !!key?.startsWith(SHOP_TOKEN_PREFIX);
}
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
  assertSecureUrl(url);
  const fetchFn = opts.fetch ?? fetch;
  const maxRetries = opts.retry === false ? 1 : opts.maxRetries ?? 3;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const timeoutMs = opts.timeoutMs ?? 3e4;
  const toolName = opts.anonymous ? void 0 : currentToolName();
  const headers = {
    "Content-Type": "application/json",
    "Accept": opts.bytes ? "*/*" : "application/json",
    "User-Agent": `haszno-cli/${CLI_VERSION}`,
    ...opts.anonymous ? {} : buildAuthHeader(conn),
    ...toolName ? { "X-Haszno-Tool": toolName } : {},
    ...opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}
  };
  const read = isReadMethod(method) || opts.changesNothing === true;
  const repeatable = read || opts.idempotencyKey !== void 0;
  let lastError;
  let retryAfter;
  let uncertain = false;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) await sleep(retryAfter ?? retryDelayMs * Math.pow(2, attempt - 1));
    retryAfter = void 0;
    let response;
    try {
      response = await fetchFn(url, {
        method,
        headers,
        body: body !== void 0 ? JSON.stringify(body) : void 0,
        redirect: "error",
        // Unlike a timer cleared when the headers arrive, this also covers reading the body.
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      if (!repeatable) throw lostWriteError(err);
      lastError = err;
      uncertain = !read;
      continue;
    }
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      let code;
      let requestId;
      let docs;
      let documentId;
      let approvalRequest;
      try {
        const json = await response.json();
        docs = docsUrl(json.docs);
        message = json.error || json.message || message;
        if (json.code) code = json.code;
        if (code === "credit_limit_needs_owner") approvalRequest = json.request;
        if (json.requestId) requestId = json.requestId;
        if (Number.isSafeInteger(json.documentId)) documentId = json.documentId;
      } catch {
      }
      const again = response.status === 429 ? !DAILY_LIMIT_CODES.includes(code ?? "") : repeatable && response.status >= 500 || code === "idempotency_in_progress";
      if (again && attempt < maxRetries - 1) {
        const asked = retryAfterMs(response);
        retryAfter = asked === void 0 ? void 0 : Math.min(asked, MAX_RETRY_AFTER_MS);
        lastError = new HasznoApiError(response.status, message, code, requestId, docs);
        if (!read && response.status !== 429) uncertain = true;
        continue;
      }
      if (!requestId) {
        const hdr = response.headers.get("x-request-id");
        if (hdr) requestId = hdr;
      }
      if (!read && response.status >= 500) message = uncertainWrite(message);
      const error = new HasznoApiError(response.status, message, code, requestId, docs);
      if (approvalRequest !== void 0) error.approvalRequest = approvalRequest;
      error.retryAfterMs = retryAfterMs(response);
      error.documentId = documentId;
      if (uncertain) error.mayHaveRun = true;
      throw error;
    }
    try {
      if (opts.bytes) return Buffer.from(await response.arrayBuffer());
      const text = await response.text();
      if (!text) return void 0;
      return JSON.parse(text);
    } catch (err) {
      if (read && err instanceof SyntaxError) throw invalidResponse(err);
      if (!repeatable || !read && attempt >= maxRetries - 1) throw lostWriteError(err);
      lastError = err;
      uncertain = !read;
    }
  }
  if (lastError instanceof HasznoApiError) throw lastError;
  if (!read) throw lostWriteError(lastError);
  throw new NetworkError(lastError, maxRetries);
}
function get(path, opts) {
  return request("GET", path, void 0, opts);
}
function getFile(path, opts) {
  return request("GET", path, void 0, { ...opts, bytes: true });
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
  package_default,
  HasznoApiError,
  DAILY_LIMIT_CODES,
  docsUrl,
  isReadMethod,
  uncertainWrite,
  lostWriteError,
  CodedError,
  invalidResponse,
  NetworkError,
  setCurrentCommandPath,
  isSecureUrl,
  assertSecureUrl,
  CLI_VERSION,
  SHOP_TOKEN_PREFIX,
  isShopToken,
  buildAuthHeader,
  MAX_RETRY_AFTER_MS,
  retryAfterMs,
  request,
  get,
  getFile,
  post,
  put,
  patch,
  del
};
//# sourceMappingURL=chunk-LEQSJ23N.js.map