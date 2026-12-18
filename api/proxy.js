// S.A.G.E Cloud — Mumbai (bom1) Zero-Limit Edge Media Relay v2.0
// - Pinned to Mumbai, India (bom1) to bypass USA/GitHub Actions geo-blocks on /api/fetch chunks
// - True Web ReadableStream pass-through (NO 4.5 MB Vercel Node.js payload limit — streams 8-20 MB chunks cleanly!)
// - Locked with RELAY_SECRET (X-MSM-Relay-Key) so nobody else can abuse your Vercel bandwidth!

export const config = {
  runtime: "edge",
  regions: ["bom1"],
};

const UPSTREAM_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range, X-MSM-Relay-Key, X-MSM-Origin, Authorization",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, X-MSM-Chunk-Ok, X-Sage-Relay",
};

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS,
    },
  });
}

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

function isSafePublicHost(hostname) {
  const h = String(hostname || "").trim().toLowerCase();
  if (!h || !h.includes(".") || h.length > 253) return false;
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".vercel.app")) return false;
  if (h.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
  if (!/^[a-z0-9.-]+$/.test(h)) return false;
  return true;
}

function extractTargetUrl(reqUrl, bodyJson = null) {
  if (bodyJson && typeof bodyJson.url === "string" && bodyJson.url.trim()) {
    return bodyJson.url.trim();
  }
  const direct = reqUrl.searchParams.get("url");
  if (direct && /^https?:\/\//i.test(direct.trim())) {
    return direct.trim();
  }
  let rawPath = reqUrl.searchParams.get("__p") || "";
  if (!rawPath) {
    const p = reqUrl.pathname || "";
    if (p && p !== "/" && !p.startsWith("/api/proxy")) {
      rawPath = p;
    }
  }
  rawPath = rawPath.replace(/^\/+/, "");
  if (!rawPath) return "";

  let target = /^https?:\/\//i.test(rawPath) ? rawPath : `https://${rawPath}`;
  // Preserve all original target query parameters (except internal __p)
  const fwdParams = new URLSearchParams();
  for (const [k, v] of reqUrl.searchParams.entries()) {
    if (k === "__p") continue;
    fwdParams.append(k, v);
  }
  const qs = fwdParams.toString();
  if (qs) {
    target += (target.includes("?") ? "&" : "?") + qs;
  }
  return target;
}

function buildHeaders(rangeHdr, { referer = "", origin = "" } = {}) {
  const h = new Headers({
    "User-Agent": UPSTREAM_UA,
    Accept: "*/*",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
  });
  if (referer) h.set("Referer", referer);
  if (origin) h.set("Origin", origin);
  if (rangeHdr) h.set("Range", rangeHdr);
  return h;
}

export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }

  const reqUrl = new URL(request.url);
  const rawPathCheck = (reqUrl.searchParams.get("__p") || "").replace(/^\/+/, "");
  if (
    request.method === "GET" &&
    (reqUrl.searchParams.get("health") === "1" || (!rawPathCheck && !reqUrl.searchParams.get("url") && (reqUrl.pathname === "/" || reqUrl.pathname === "/api/proxy")))
  ) {
    return jsonResp({
      ok: true,
      service: "sage-mumbai-relay",
      version: "2.0-edge-stream",
      region: "bom1",
      authConfigured: Boolean((process.env.RELAY_SECRET || process.env.MSM_RELAY_KEY || "").trim()),
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST") {
    return jsonResp({ ok: false, error: "Method not allowed" }, 405);
  }

  // Strict Relay Key Lock (prevents public leeching of your 100 GB Vercel quota!)
  const expectedSecret = (process.env.RELAY_SECRET || process.env.MSM_RELAY_KEY || "").trim();
  if (expectedSecret) {
    const hdrKey = (request.headers.get("X-MSM-Relay-Key") || "").trim();
    const authHdr = (request.headers.get("Authorization") || "").trim();
    const bearerKey = /^Bearer\s+/i.test(authHdr) ? authHdr.replace(/^Bearer\s+/i, "").trim() : "";
    const provided = hdrKey || bearerKey;
    if (!provided || !timingSafeEqual(provided, expectedSecret)) {
      return jsonResp({ ok: false, error: "Unauthorized relay key" }, 403);
    }
  }

  let bodyJson = null;
  if (request.method === "POST") {
    try {
      bodyJson = await request.json();
    } catch (_) {
      return jsonResp({ ok: false, error: "Invalid JSON body" }, 400);
    }
  }

  const targetStr = extractTargetUrl(reqUrl, bodyJson);
  let targetUrl;
  try {
    targetUrl = new URL(targetStr);
  } catch (_) {
    return jsonResp({ ok: false, error: "Invalid target URL" }, 400);
  }

  if (targetUrl.protocol !== "https:" || !isSafePublicHost(targetUrl.hostname)) {
    return jsonResp({ ok: false, error: "Target host not allowed" }, 403);
  }

  const rangeHdr = request.headers.get("Range") || "";
  const customOrigin = (request.headers.get("X-MSM-Origin") || "").trim().replace(/\/+$/, "");
  const isCf = /(?:^|\.)cloudfront\.net$/i.test(targetUrl.hostname);

  const attempts = [];
  if (customOrigin) {
    attempts.push({ tag: "custom-ref", referer: `${customOrigin}/`, origin: customOrigin });
  }
  if (isCf) {
    attempts.push({ tag: "cf-pw", referer: "https://www.pw.live/", origin: "https://www.pw.live" });
    attempts.push({ tag: "cf-bare", referer: "", origin: "" });
  } else {
    attempts.push({ tag: "bom-bare", referer: "", origin: "" });
    attempts.push({ tag: "bom-pw", referer: "https://www.pw.live/", origin: "https://www.pw.live" });
    attempts.push({ tag: "bom-self", referer: `${targetUrl.origin}/`, origin: targetUrl.origin });
  }

  let lastStatus = 502;
  const diag = [];

  for (const att of attempts) {
    try {
      const up = await fetch(targetUrl.href, {
        method: request.method === "HEAD" ? "HEAD" : "GET",
        headers: buildHeaders(rangeHdr, att),
        redirect: "follow",
      });

      if (up.ok || up.status === 206) {
        const ct = (up.headers.get("Content-Type") || "").toLowerCase();
        if (ct.includes("text/html")) {
          lastStatus = 403;
          diag.push(`${att.tag}:html`);
          try { await up.body?.cancel?.(); } catch (_) {}
          continue;
        }
        const outH = new Headers(CORS);
        for (const hName of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
          const val = up.headers.get(hName);
          if (val) outH.set(hName, val);
        }
        if (!outH.has("Content-Type")) outH.set("Content-Type", "application/octet-stream");
        outH.set("X-MSM-Chunk-Ok", "1");
        outH.set("X-Sage-Relay", `vercel-bom1:${att.tag}`);
        outH.set("Cache-Control", "no-store");
        return new Response(request.method === "HEAD" ? null : up.body, {
          status: up.status,
          headers: outH,
        });
      }

      lastStatus = up.status;
      diag.push(`${att.tag}:${up.status}`);
      try { await up.body?.cancel?.(); } catch (_) {}
    } catch (err) {
      diag.push(`${att.tag}:err`);
    }
  }

  return jsonResp(
    {
      ok: false,
      error: `Mumbai relay fetch failed (HTTP ${lastStatus}) [${diag.join(",")}]`,
      region: "bom1",
    },
    lastStatus >= 400 ? lastStatus : 502
  );
}
