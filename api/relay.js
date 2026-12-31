/**
 * S.A.G.E Mumbai AWS Relay v2.0 (Vercel Node.js Serverless — Region: bom1)
 *
 * Dual-Mode Zero-Cloudflare-ASN India Relay:
 *   Mode 1 (StudyParcham Primary Relay): /api/* & /data/* -> https://pw.studyparcham.in/*
 *           (Bypasses Cloudflare ASN 13335 IP tarpits/timeouts using genuine AWS Mumbai IP!)
 *   Mode 2 (Media & Segment Proxy):      /<host>/<path>   -> https://<host>/<path>
 *           (Works seamlessly as OWN_MEDIA_PROXY_BASE & S.A.G.E Cloud PROXY_BASE)
 *   Health Check:                        /health or /
 *
 * Vercel Environment Variable:
 *   RELAY_SECRET = (Exact same value as MSM Study Cloudflare RELAY_SECRET / MSM_RELAY_KEY)
 */

const crypto = require("node:crypto");
const { Readable } = require("node:stream");

const UPSTREAM_SP_ORIGIN = String(process.env.UPSTREAM_SP_ORIGIN || "https://pw.studyparcham.in").replace(/\/+$/, "");
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ALLOWED_HOST_SUFFIXES = [
  "studyparcham.in",
  "cloudfront.net",
  "pw.live",
  "penpencil.co",
  "penpencil.live",
  "akamaized.net",
  "akamaihd.net",
  "vidcloud.eu.org",
  "de5.net",
  "samfygros.com",
  "streamvideo.co.in",
  "akkistudyx.in",
  "sageplay.org",
  "workers.dev",
  "pages.dev"
];

function cleanSecretToken(val) {
  return String(val || "").trim().replace(/^["']+|["']+$/g, "").trim();
}

function getConfiguredSecrets() {
  return String(process.env.RELAY_SECRET || "")
    .split(/[,\n]+/)
    .map(cleanSecretToken)
    .filter(Boolean);
}

function timingSafeMatch(a, b) {
  const aa = Buffer.from(cleanSecretToken(a), "utf8");
  const bb = Buffer.from(cleanSecretToken(b), "utf8");
  if (aa.length === 0 || aa.length !== bb.length) return false;
  return crypto.timingSafeEqual(aa, bb);
}

function isPrivateOrBlockedHost(hostname) {
  const h = String(hostname || "").toLowerCase().trim();
  if (!h || !h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h.includes("[")) return true;
  return !/^[a-z0-9.-]+$/.test(h);
}

function isHostAllowed(hostname) {
  const h = String(hostname || "").toLowerCase().trim();
  if (isPrivateOrBlockedHost(h)) return false;
  if (ALLOWED_HOST_SUFFIXES.some((s) => h === s || h.endsWith("." + s))) return true;
  const extra = String(process.env.EXTRA_ALLOWED_HOSTS || "")
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (extra.some((s) => h === s || h.endsWith("." + s))) return true;
  // When RELAY_SECRET is enforced, allow any valid public HTTPS media CDN hostname (zero SSRF)
  return Boolean(String(process.env.RELAY_SECRET || "").trim());
}

function extractPathAndRawQuery(req) {
  const rawUrl = String(req.url || "/");
  const qIdx = rawUrl.indexOf("?");
  const urlPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const rawQs = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : "";

  let routePath = "";
  const keptPairs = [];
  if (rawQs) {
    for (const part of rawQs.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const k = eq >= 0 ? part.slice(0, eq) : part;
      const v = eq >= 0 ? part.slice(eq + 1) : "";
      if (k === "__r" && !routePath) {
        try {
          routePath = decodeURIComponent(v);
        } catch (_) {
          routePath = v;
        }
        continue;
      }
      keptPairs.push(part);
    }
  }

  if (!routePath) {
    const cleanPath = urlPath.replace(/^\/+/, "");
    if (cleanPath && cleanPath !== "api/relay") {
      routePath = cleanPath;
    }
  }
  routePath = String(routePath || "").replace(/^\/+/, "");
  const cleanQuery = keptPairs.join("&");
  return { routePath, cleanQuery };
}

async function readRawBody(req) {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") return Buffer.from(req.body, "utf8");
  if (req.body && typeof req.body === "object" && !req.readable) {
    return Buffer.from(JSON.stringify(req.body), "utf8");
  }
  const chunks = [];
  for await (const ch of req) {
    chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
  }
  if (chunks.length) return Buffer.concat(chunks);
  if (req.body && typeof req.body === "object") {
    return Buffer.from(JSON.stringify(req.body), "utf8");
  }
  return undefined;
}

module.exports = async function handler(req, res) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("X-Relay-Region", process.env.VERCEL_REGION || "bom1");

  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.statusCode = 204;
    res.end();
    return;
  }

  const { routePath, cleanQuery } = extractPathAndRawQuery(req);

  // Public Health Endpoint (no secret required)
  if (!routePath || routePath === "health" || routePath === "__health") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(
      JSON.stringify({
        ok: true,
        service: "sage-mumbai-relay-v2.3",
        region: process.env.VERCEL_REGION || "bom1",
        runtime: "nodejs",
        secretConfigured: getConfiguredSecrets().length > 0,
        secretCount: getConfiguredSecrets().length,
        upstream: UPSTREAM_SP_ORIGIN
      })
    );
    return;
  }

  // Mandatory Relay Secret Gate (supports quote-stripped & comma-separated secrets)
  const expectedSecrets = getConfiguredSecrets();
  if (expectedSecrets.length > 0) {
    const provided = cleanSecretToken(req.headers["x-msm-relay-key"]);
    const authorized = Boolean(provided && expectedSecrets.some((sec) => timingSafeMatch(provided, sec)));
    if (!authorized) {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify({ ok: false, error: "Unauthorized relay key" }));
      return;
    }
  }

  // Determine Target URL (Mode 1: StudyParcham API/Data Mirror | Mode 2: /<host>/<path> Proxy)
  let targetUrl = "";
  let relayMode = "";

  if (/^(?:api|data)\//i.test(routePath)) {
    relayMode = "sp-mirror";
    targetUrl = `${UPSTREAM_SP_ORIGIN}/${routePath}${cleanQuery ? `?${cleanQuery}` : ""}`;
  } else {
    relayMode = "host-proxy";
    const normalized = routePath.replace(/^https?:\/\//i, "");
    const slashIdx = normalized.indexOf("/");
    if (slashIdx <= 0) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: "Invalid proxy path" }));
      return;
    }
    const targetHost = normalized.slice(0, slashIdx).toLowerCase();
    if (!isHostAllowed(targetHost)) {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: `Host not allowed: ${targetHost}` }));
      return;
    }
    targetUrl = `https://${normalized}${cleanQuery ? `?${cleanQuery}` : ""}`;
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch (_) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "Malformed target URL" }));
    return;
  }

  const fwdHeaders = {
    Accept: req.headers["accept"] || "*/*",
    "Accept-Encoding": "identity",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
    "User-Agent": CHROME_UA
  };

  // Forward essential API / Auth / Media headers cleanly (never leak private X-MSM-Relay-Key upstream!)
  const passthroughHeaders = [
    "content-type",
    "range",
    "cookie",
    "authorization",
    "x-sp-time",
    "x-sp-signature",
    "client-id",
    "client-type",
    "client-version",
    "version",
    "randomid"
  ];
  for (const hName of passthroughHeaders) {
    const v = req.headers[hName];
    if (v) fwdHeaders[hName] = Array.isArray(v) ? v.join("; ") : String(v);
  }
  const corsFwdHeaders = {};
  for (const hName of [
    "accept-language",
    "cache-control",
    "pragma",
    "sec-ch-ua",
    "sec-ch-ua-mobile",
    "sec-ch-ua-platform",
    "sec-fetch-dest",
    "sec-fetch-mode",
    "sec-fetch-site"
  ]) {
    const v = req.headers[hName];
    if (v) corsFwdHeaders[hName] = Array.isArray(v) ? v.join("; ") : String(v);
  }

  const customOrigin = String(req.headers["x-msm-origin"] || "").trim().replace(/\/+$/, "");
  const isSpTarget = relayMode === "sp-mirror" || /(?:^|\.)studyparcham\.in$/i.test(parsedTarget.hostname);
  const isCfTarget = /(?:^|\.)cloudfront\.net$/i.test(parsedTarget.hostname);
  const method = String(req.method || "GET").toUpperCase();
  const bodyBuf = await readRawBody(req);

  // Ordered header profiles: on StudyParcham GET/HEAD, try clean headers first (matches working api/proxy.js!),
  // then Referer-only, then PW origin fallback if upstream returns 403/502/503.
  let headerProfiles;
  if (customOrigin && /^https?:\/\//i.test(customOrigin)) {
    const hasCustomCors = Object.keys(corsFwdHeaders).length > 0;
    const customCorsBase = hasCustomCors ? { ...fwdHeaders, ...corsFwdHeaders } : { ...fwdHeaders };
    headerProfiles = [
      { tag: "custom-ref", headers: { ...customCorsBase, Origin: customOrigin, Referer: `${customOrigin}/` } },
      ...(hasCustomCors ? [{ tag: "custom-ref-plain", headers: { ...fwdHeaders, Origin: customOrigin, Referer: `${customOrigin}/` } }] : []),
      { tag: "clean", headers: { ...fwdHeaders } }
    ];
  } else if (isSpTarget && (method === "GET" || method === "HEAD")) {
    headerProfiles = [
      { tag: "sp-clean", headers: { ...fwdHeaders } },
      { tag: "sp-ref", headers: { ...fwdHeaders, Referer: `${UPSTREAM_SP_ORIGIN}/` } },
      { tag: "sp-pw", headers: { ...fwdHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } }
    ];
  } else if (isSpTarget) {
    headerProfiles = [
      { tag: "sp-post", headers: { ...fwdHeaders, Origin: UPSTREAM_SP_ORIGIN, Referer: `${UPSTREAM_SP_ORIGIN}/` } }
    ];
  } else if (isCfTarget) {
    headerProfiles = [
      { tag: "cf-pw", headers: { ...fwdHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } },
      { tag: "cf-clean", headers: { ...fwdHeaders } }
    ];
  } else {
    headerProfiles = [
      { tag: "clean", headers: { ...fwdHeaders } },
      { tag: "pw-ref", headers: { ...fwdHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } }
    ];
  }

  const totalTimeoutMs = Math.max(6000, Math.min(26000, Number(process.env.RELAY_TIMEOUT_MS || 22000)));
  const deadlineAt = Date.now() + totalTimeoutMs;
  let up = null;
  let winProfile = headerProfiles[0].tag;
  let lastFetchErr = null;

  try {
    for (let pi = 0; pi < headerProfiles.length; pi++) {
      const remMs = deadlineAt - Date.now();
      if (remMs < 1500) break;
      const prof = headerProfiles[pi];
      const hasNext = pi < headerProfiles.length - 1;
      const perTryMs = hasNext ? Math.min(12000, remMs) : remMs;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), perTryMs);
      try {
        const cand = await fetch(parsedTarget.href, {
          method,
          headers: prof.headers,
          body: bodyBuf,
          redirect: "follow",
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (cand.ok || cand.status === 206 || !hasNext || ![403, 502, 503].includes(cand.status)) {
          if (up && up.body && !up.bodyUsed) { try { up.body.cancel().catch(() => {}); } catch (_) {} }
          up = cand;
          winProfile = prof.tag;
          break;
        }
        if (up && up.body && !up.bodyUsed) { try { up.body.cancel().catch(() => {}); } catch (_) {} }
        up = cand;
        winProfile = prof.tag;
      } catch (err) {
        clearTimeout(timer);
        lastFetchErr = err;
        if (!hasNext) break;
      }
    }

    if (!up) {
      throw lastFetchErr || new Error("Upstream fetch failed");
    }

    res.statusCode = up.status;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Relay-Mode", relayMode);
    res.setHeader("X-Relay-Profile", winProfile);
    if (up.url && up.url !== parsedTarget.href) {
      res.setHeader("X-MSM-Final-Url", up.url);
    }

    const upCt = up.headers.get("content-type");
    if (upCt) res.setHeader("Content-Type", upCt);
    const upEnc = (up.headers.get("content-encoding") || "").toLowerCase();
    const upCl = up.headers.get("content-length");
    if (upCl && (!upEnc || upEnc === "identity")) {
      res.setHeader("Content-Length", upCl);
    }
    for (const h of ["content-range", "accept-ranges", "etag", "last-modified", "retry-after"]) {
      const val = up.headers.get(h);
      if (val) res.setHeader(h, val);
    }

    if (method === "HEAD" || !up.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(up.body);
    nodeStream.on("error", () => {
      if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
  } catch (err) {
    const isTimeout = err && (err.name === "AbortError" || /abort/i.test(String(err.message || "")));
    res.statusCode = isTimeout ? 504 : 502;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(
      JSON.stringify({
        ok: false,
        error: isTimeout ? "Upstream timed out via Mumbai relay" : `Relay fetch error: ${err?.message || "unknown"}`,
        region: process.env.VERCEL_REGION || "bom1"
      })
    );
  }
};

module.exports.config = {
  api: {
    bodyParser: false,
    responseLimit: false
  }
};
