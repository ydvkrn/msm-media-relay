export const config = {
  runtime: "edge",
  regions: ["bom1"] // Strictly pinned to Mumbai, India
};

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Accept, X-MSM-Relay-Key, X-MSM-Origin, Authorization",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Relay-Region, X-Relay-Route"
};

function timingSafeEqual(a, b) {
  const aa = String(a || "");
  const bb = String(b || "");
  if (!aa || aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) {
    diff |= aa.charCodeAt(i) ^ bb.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Relay-Region": "bom1",
      ...CORS_HEADERS
    }
  });
}

function isBlockedHost(hostname) {
  const h = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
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
  // Block RFC1918 / loopback / link-local IPv4 literals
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
 * Strips internal Vercel rewrite params (__target, __mode) while preserving
 * exact byte-for-byte encoding of upstream query params (CloudFront Policy/Signature, seg=...).
 */
function extractTargetAndQuery(reqUrl) {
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
      if (k === "__target") {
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

  let pathPart = rewriteTarget;
  if (!pathPart) {
    pathPart = parsed.pathname.replace(/^\/api\/proxy\/?/, "").replace(/^\/+/, "");
  } else {
    pathPart = pathPart.replace(/^\/+/, "");
  }

  // Handle accidental double protocol prefix (e.g. /https://host/path)
  pathPart = pathPart.replace(/^https?:\/+/i, "");

  if (!pathPart) {
    return { mode: mode || "health", targetUrl: "" };
  }

  const targetUrl = `https://${pathPart}${keptPairs.length ? "?" + keptPairs.join("&") : ""}`;
  return { mode, targetUrl };
}

function looksLikeHtmlError(bytes) {
  if (!bytes || !bytes.byteLength) return true;
  // MPEG-TS sync byte or MP4 box signatures are valid binary media
  if (bytes[0] === 0x47) return false;
  if (bytes.byteLength >= 8) {
    const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (["ftyp", "moof", "styp", "moov", "mdat", "free", "skip", "sidx"].includes(box)) return false;
  }
  const sample = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.byteLength, 256))).trimStart().toLowerCase();
  return /^(?:<!doctype\s+html|<html|<head|<body|<script|<title|<\?xml|\x7b\s*"error")/.test(sample);
}

async function fetchUpstreamAttempt(targetUrl, method, headersObj, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(targetUrl, {
      method,
      headers: headersObj,
      redirect: "follow",
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResp({ ok: false, error: "Method not allowed" }, 405);
  }

  const { mode, targetUrl } = extractTargetAndQuery(request.url);
  const expectedSecret = String(process.env.RELAY_SECRET || "").trim();

  if (mode === "health" || !targetUrl) {
    return jsonResp({
      ok: true,
      service: "sage-mumbai-relay",
      region: "bom1",
      runtime: "edge",
      authConfigured: Boolean(expectedSecret)
    });
  }

  // Strict Relay Auth (fail-closed: protects your 100 GB/month Vercel free quota!)
  if (!expectedSecret) {
    return jsonResp({ ok: false, error: "RELAY_SECRET env var not configured on Vercel." }, 503);
  }
  const reqKey = (request.headers.get("X-MSM-Relay-Key") || "").trim();
  if (!reqKey || !timingSafeEqual(reqKey, expectedSecret)) {
    return jsonResp({ ok: false, error: "Unauthorized relay key" }, 403);
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch (_) {
    return jsonResp({ ok: false, error: "Invalid target URL" }, 400);
  }
  if (parsedTarget.protocol !== "https:" || isBlockedHost(parsedTarget.hostname)) {
    return jsonResp({ ok: false, error: "Host not permitted" }, 403);
  }

  const hostLow = parsedTarget.hostname.toLowerCase();
  const isCf = hostLow.endsWith("cloudfront.net");
  const isSp = hostLow.includes("studyparcham");
  const rangeHdr = request.headers.get("Range") || "";
  const customOrig = (request.headers.get("X-MSM-Origin") || "").trim().replace(/\/+$/, "");
  const cookieHdr = (request.headers.get("Cookie") || "").trim();

  const baseHeaders = {
    Accept: "*/*",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
    "User-Agent": CHROME_UA
  };
  if (rangeHdr) baseHeaders.Range = rangeHdr;
  if (cookieHdr) baseHeaders.Cookie = cookieHdr;

  // Ordered header profiles by upstream host type
  const profiles = customOrig
    ? [
        { tag: "custom-ref", headers: { ...baseHeaders, Origin: customOrig, Referer: `${customOrig}/` } },
        { tag: "clean", headers: { ...baseHeaders } }
      ]
    : isCf
      ? [
          { tag: "cf-pw", headers: { ...baseHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } },
          { tag: "cf-clean", headers: { ...baseHeaders } }
        ]
      : isSp
        ? [
            { tag: "sp-clean", headers: { ...baseHeaders } },
            { tag: "sp-ref", headers: { ...baseHeaders, Origin: "https://pw.studyparcham.in", Referer: "https://pw.studyparcham.in/" } },
            { tag: "sp-pw", headers: { ...baseHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } }
          ]
        : [
            { tag: "clean", headers: { ...baseHeaders } },
            { tag: "pw-ref", headers: { ...baseHeaders, Origin: "https://www.pw.live", Referer: "https://www.pw.live/" } }
          ];

  let lastStatus = 502;
  const diag = [];

  for (const prof of profiles) {
    try {
      const up = await fetchUpstreamAttempt(targetUrl, request.method, prof.headers, 18000);
      if (up.ok || up.status === 206) {
        const upCt = (up.headers.get("Content-Type") || "").toLowerCase();
        let outBody = up.body;

        // Guard against 200 OK HTML WAF block pages disguised as video segments
        if (request.method !== "HEAD" && upCt.includes("text/html") && up.body && typeof up.body.getReader === "function") {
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
          "X-Relay-Region": "bom1",
          "X-Relay-Route": prof.tag,
          ...CORS_HEADERS
        });
        for (const hName of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
          const val = up.headers.get(hName);
          if (val) outHeaders.set(hName, val);
        }
        return new Response(request.method === "HEAD" ? null : outBody, {
          status: up.status,
          headers: outHeaders
        });
      }

      lastStatus = up.status;
      diag.push(`${prof.tag}:${up.status}`);
      try {
        await up.body?.cancel();
      } catch (_) {}
      if (up.status === 404 || up.status === 410) break;
    } catch (_) {
      lastStatus = 504;
      diag.push(`${prof.tag}:timeout`);
    }
  }

  return jsonResp(
    { ok: false, error: `Mumbai relay upstream failed (HTTP ${lastStatus})`, diag: diag.join(",") },
    lastStatus
  );
}
