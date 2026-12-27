// @ts-check
// Request-body boundary for the local HTTP server. Every JSON route reads through this
// module so a client cannot make the service buffer an unbounded body, and so malformed
// input fails with one predictable status instead of deep inside feature code.
import { Buffer } from "node:buffer";

/** Largest request body the service will buffer: 4 MiB. */
export const DEFAULT_BODY_LIMIT = 4 * 1024 * 1024;
/** A request body must finish arriving within this many milliseconds. */
export const DEFAULT_BODY_TIMEOUT_MS = 30_000;

/** An HTTP-boundary error: `status` is the status code the route should send. */
export class RequestBodyError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = "RequestBodyError";
    this.status = status;
    this.code = code;
  }
}

/**
 * @typedef {object} ReadOptions
 * @property {number} [limit] maximum bytes to buffer
 * @property {number} [timeoutMs] maximum time to wait for the body
 */

/**
 * Collect the request body with a hard byte ceiling and timeout.
 * @param {import("node:http").IncomingMessage} req
 * @param {ReadOptions} [options]
 * @returns {Promise<Buffer>}
 */
export function readBody(req, { limit = DEFAULT_BODY_LIMIT, timeoutMs = DEFAULT_BODY_TIMEOUT_MS } = {}) {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume(); // discard the rest without buffering it
    return Promise.reject(new RequestBodyError(413, "body_too_large", `request body exceeds ${limit} bytes`));
  }
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let settled = false;
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };
    /** @param {Error} error */
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, size));
    };
    /** @param {Buffer} chunk */
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.resume(); // drain what is already in flight, buffer nothing more
        fail(new RequestBodyError(413, "body_too_large", `request body exceeds ${limit} bytes`));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => succeed();
    /** @param {Error} error */
    const onError = (error) => fail(error);
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        req.resume();
        fail(new RequestBodyError(408, "body_timeout", "request body timed out"));
      }, timeoutMs);
    }
  });
}

/**
 * Parse a JSON body. An empty body returns `options.empty` when that property is present,
 * otherwise `{}`.
 * @param {import("node:http").IncomingMessage} req
 * @param {ReadOptions & { empty?: unknown }} [options]
 * @returns {Promise<unknown>}
 */
export async function readJson(req, options = {}) {
  const raw = await readBody(req, options);
  if (raw.length === 0) return Object.hasOwn(options, "empty") ? options.empty : {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new RequestBodyError(400, "invalid_json", "body is not JSON");
  }
}

/**
 * Parse a JSON object body. Routes that take an options object use this so arrays, strings and
 * `null` are rejected at the boundary instead of becoming odd property-less objects later.
 * @param {import("node:http").IncomingMessage} req
 * @param {ReadOptions} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function readJsonObject(req, options = {}) {
  const value = await readJson(req, options);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestBodyError(400, "invalid_body", "body must be a JSON object");
  }
  return /** @type {Record<string, any>} */ (value);
}
