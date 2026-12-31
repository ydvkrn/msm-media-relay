export const config = {
  runtime: "edge",
  regions: ["bom1"] // Strictly pinned to Mumbai, India (Zero Node.js Serverless Fast Origin Transfer!)
};

const UPSTREAM_SP_ORIGIN = String(
  process.env.UPSTREAM_SP_ORIGIN || "https://pw.studyparcham.in"
).replace(/\/+$/, "");

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Relay-Region, X-Relay-Mode, X-Relay-Route, X-Relay-Diag, X-MSM-Final-Url"
};

function cleanSecretToken(val) {
  return String(val || "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();
}

function getConfiguredSecrets() {
  return String(process.env.RELAY_SECRET || "")
    .split(/[,\n]+/)
    .map(cleanSecretToken)
    .filter(Boolean);
}

function timingSafeEqual(a, b) {
  const aa = cleanSecretToken(a);
  const bb = cleanSecretToken(b);
  if (!aa || aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) {
    diff |= aa.charCodeAt(i) ^ bb.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResp(obj, status = 200, extraHeaders = null) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Relay-Region": "bom1",
      ...CORS_HEADERS,
      ...(extraHeaders || {})
    }
  });
}

function isBlockedHost(hostname) {
  const h = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!h || !h.includes(".")) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "metadata.google.internal" ||
    h === "169.254.169.254" ||
    h === "::1"
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Strips internal Vercel rewrite params (__target, __r, __mode) while preserving
 * exact byte-for-byte encoding of upstream query params (CloudFront Policy/Signature, ?seg=...).
 */
function extractRouteAndQuery(reqUrl) {
  const parsed = new URL(reqUrl);
  const rawSearch = parsed.search ? parsed.search.slice(1) : "";
  const keptPairs = [];
  let rewriteTarget = "";
  let mode = "";

  if (rawSearch) {
    for (const part of rawSearch.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const k = eq >= 0 ? part.slice(0, eq) : part;
      const v = eq >= 0 ? part.slice(eq + 1) : "";
      if ((k === "__target" || k === "__r") && !rewriteTarget) {
        try {
          rewriteTarget = decodeURIComponent(v);
        } catch (_) {
          rewriteTarget = v;
        }
        continue;
      }
      if (k === "__mode") {
        mode = v.toLowerCase();
        continue;
      }
      keptPairs.push(part);
    }
  }

  let routePath = rewriteTarget;
  if (!routePath) {
    routePath = parsed.pathname
      .replace(/^\/api\/(?:proxy|relay)\/?/, "")
      .replace(/^\/+/, "");
  } else {
    routePath = routePath.replace(/^\/+/, "");
  }

  return {
    mode,
    routePath,
    cleanQuery: keptPairs.join("&")
  };
}

function looksLikeHtmlError(bytes) {
  if (!bytes || !bytes.byteLength) return true;
  if (bytes[0] === 0x47) return false;
  if (bytes.byteLength >= 8) {
    const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (["ftyp", "moof", "styp", "moov", "mdat", "free", "skip", "sidx"].includes(box)) {
      return false;
    }
  }
  const sample = new TextDecoder()
    .decode(bytes.subarray(0, Math.min(bytes.byteLength, 256)))
    .trimStart()
    .toLowerCase();
  return /^(?:<!doctype\s+html|<html|<head|<body|<script|<title|<\?xml|\{\s*"error")/.test(sample);
}

async function fetchUpstreamAttempt(targetUrl, method, headersObj, bodyBuf, timeoutMs = 18000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const init = {
      method,
      headers: headersObj,
      redirect: "follow",
      signal: ctrl.signal
    };
    if (bodyBuf !== undefined && method !== "GET" && method !== "HEAD") {
      init.body = bodyBuf;
    }
    return await fetch(targetUrl, init);
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(request) {
  const method = String(request.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (!["GET", "HEAD", "POST"].includes(method)) {
    return jsonResp({ ok: false, error: "Method not allowed" }, 405);
  }

  const { mode, routePath, cleanQuery } = extractRouteAndQuery(request.url);
  const expectedSecrets = getConfiguredSecrets();

  // Public Health Endpoint (no secret required)
  if (mode === "health" || !routePath || routePath === "health" || routePath === "__health") {
    return jsonResp({
      ok: true,
      service: "sage-mumbai-edge-v2.5",
      region: "bom1",
      runtime: "edge",
      secretConfigured: expectedSecrets.length > 0,
      secretCount: expectedSecrets.length,
      upstream: UPSTREAM_SP_ORIGIN
    });
  }

  // Mandatory Relay Secret Gate (supports quote-stripped & comma-separated secrets)
  if (expectedSecrets.length > 0) {
    const provided = cleanSecretToken(request.headers.get("X-MSM-Relay-Key"));
    const authorized = Boolean(
      provided && expectedSecrets.some((sec) => timingSafeEqual(provided, sec))
    );
    if (!authorized) {
      return jsonResp({ ok: false, error: "Unauthorized relay key" }, 403);
    }
  }

  // Dual-Mode Routing:
  //   Mode 1 (sp-mirror):  /api/* & /data/* -> UPSTREAM_SP_ORIGIN/*
  //   Mode 2 (host-proxy): /<host>/<path>   -> https://<host>/<path>
  let targetUrl = "";
  let relayMode = "";

  if (/^(?:api|data)\//i.test(routePath)) {
    relayMode = "sp-mirror";
    targetUrl = `${UPSTREAM_SP_ORIGIN}/${routePath}${cleanQuery ? `?${cleanQuery}` : ""}`;
  } else {
    relayMode = "host-proxy";
    const normalized = routePath.replace(/^https?:\/+/i, "");
    const slashIdx = normalized.indexOf("/");
    if (slashIdx <= 0) {
      return jsonResp({ ok: false, error: "Invalid proxy path" }, 400);
    }
    targetUrl = `https://${normalized}${cleanQuery ? `?${cleanQuery}` : ""}`;
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch (_) {
    return jsonResp({ ok: false, error: "Malformed target URL" }, 400);
  }
  if (parsedTarget.protocol !== "https:" || isBlockedHost(parsedTarget.hostname)) {
    return jsonResp({ ok: false, error: "Host not permitted" }, 403);
  }

  const baseHeaders = {
    Accept: request.headers.get("Accept") || "*/*",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
    "User-Agent": CHROME_UA
  };

  // Forward essential API / Auth / Media headers (never leak X-MSM-Relay-Key upstream!)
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
    const val = request.headers.get(hName);
    if (val) baseHeaders[hName] = val;
  }

  // Browser CORS headers forwarded ONLY for custom-origin media hosts (never alters StudyParcham profiles!)
  const corsPassHeaders = {};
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
    const val = request.headers.get(hName);
    if (val) corsPassHeaders[hName] = val;
  }

  const hostLow = parsedTarget.hostname.toLowerCase();
  const isCf = hostLow.endsWith("cloudfront.net");
  const isSp = relayMode === "sp-mirror" || /(?:^|\.)studyparcham\.(?:in|site)$/i.test(hostLow);
  const spOrig = isSp ? `${parsedTarget.protocol}//${parsedTarget.host}` : UPSTREAM_SP_ORIGIN;
  const customOrig = (request.headers.get("X-MSM-Origin") || "").trim().replace(/\/+$/, "");

  let bodyBuf;
  if (method === "POST") {
    try {
      bodyBuf = await request.arrayBuffer();
    } catch (_) {
      bodyBuf = undefined;
    }
  }

  let profiles;
  if (customOrig && /^https?:\/\//i.test(customOrig)) {
    const hasCustomCors = Object.keys(corsPassHeaders).length > 0;
    const customCorsBase = hasCustomCors ? { ...baseHeaders, ...corsPassHeaders } : { ...baseHeaders };
    profiles = [
      { tag: "custom-ref", headers: { ...customCorsBase, Origin: customOrig, Referer: `${customOrig}/` } },
      ...(hasCustomCors ? [{ tag: "custom-ref-plain", headers: { ...baseHeaders, Origin: customOrig, Referer: `${customOrig}/` } }] : []),
      { tag: "clean", headers: { ...baseHeaders } }
    ];
  } else if (isSp && method === "POST") {
    profiles = [
      { tag: "sp-post", headers: { ...baseHeaders, Origin: spOrig, Referer: `${spOrig}/` } }
    ];
  } else if (isSp) {
    // Clean first (proven working on Mumbai bom1), then same-origin Referer, then SP Origin+Referer
    profiles = [
      { tag: "sp-clean", headers: { ...baseHeaders } },
      {
        tag: "sp-same-origin",
        headers: {
          ...baseHeaders,
          Referer: `${spOrig}/video`,
          "Sec-Fetch-Dest": "empty",
          "Sec-Fetch-Mode": "cors",
          "Sec-Fetch-Site": "same-origin"
        }
      },
      { tag: "sp-ref", headers: { ...baseHeaders, Origin: spOrig, Referer: `${spOrig}/` } }
    ];
  } else if (isCf) {
    profiles = [
      { tag: "cf-pw", headers: { ...baseHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } },
      { tag: "cf-clean", headers: { ...baseHeaders } }
    ];
  } else {
    profiles = [
      { tag: "clean", headers: { ...baseHeaders } },
      { tag: "pw-ref", headers: { ...baseHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } }
    ];
  }

  let lastStatus = 502;
  const diag = [];

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    const hasNext = i < profiles.length - 1;
    try {
      const up = await fetchUpstreamAttempt(targetUrl, method, prof.headers, bodyBuf, hasNext ? 14000 : 20000);
      if (up.ok || up.status === 206) {
        const upCt = (up.headers.get("Content-Type") || "").toLowerCase();
        let outBody = up.body;

        // Guard against 200 OK HTML WAF pages disguised as binary segments
        if (
          relayMode === "host-proxy" &&
          method !== "HEAD" &&
          upCt.includes("text/html") &&
          up.body &&
          typeof up.body.getReader === "function"
        ) {
          const reader = up.body.getReader();
          const first = await reader.read();
          if (first.done || !first.value || !first.value.byteLength || looksLikeHtmlError(first.value)) {
            await reader.cancel().catch(() => {});
            lastStatus = 403;
            diag.push(`${prof.tag}:html`);
            continue;
          }
          outBody = new ReadableStream({
            start(controller) {
              controller.enqueue(first.value);
            },
            async pull(controller) {
              try {
                const { done, value } = await reader.read();
                if (done) {
                  controller.close();
                  return;
                }
                if (value && value.byteLength) controller.enqueue(value);
              } catch (err) {
                controller.error(err);
              }
            },
            async cancel(reason) {
              await reader.cancel(reason).catch(() => {});
            }
          });
        }

        const outHeaders = new Headers({
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow",
          "X-Relay-Region": "bom1",
          "X-Relay-Mode": relayMode,
          "X-Relay-Route": prof.tag,
          ...CORS_HEADERS
        });
        if (up.url && up.url !== parsedTarget.href) {
          outHeaders.set("X-MSM-Final-Url", up.url);
        }
        for (const hName of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified", "Retry-After"]) {
          const val = up.headers.get(hName);
          if (val) outHeaders.set(hName, val);
        }
        return new Response(method === "HEAD" ? null : outBody, {
          status: up.status,
          headers: outHeaders
        });
      }

      lastStatus = up.status;
      diag.push(`${prof.tag}:${up.status}`);
      try {
        await up.body?.cancel();
      } catch (_) {}
      if (![403, 502, 503].includes(up.status)) break;
    } catch (_) {
      lastStatus = 504;
      diag.push(`${prof.tag}:timeout`);
    }
  }

  return jsonResp(
    {
      ok: false,
      error: `Mumbai edge relay upstream failed (HTTP ${lastStatus})`,
      diag: diag.join(","),
      region: "bom1"
    },
    lastStatus,
    { "X-Relay-Diag": diag.join(",").slice(0, 200) }
  );
}
