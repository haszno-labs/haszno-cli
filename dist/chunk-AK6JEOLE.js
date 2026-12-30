#!/usr/bin/env node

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

export {
  HasznoApiError,
  DAILY_LIMIT_CODES,
  docsUrl,
  isReadMethod,
  uncertainWrite,
  lostWriteError,
  CodedError,
  invalidResponse,
  NetworkError
};
//# sourceMappingURL=chunk-AK6JEOLE.js.map