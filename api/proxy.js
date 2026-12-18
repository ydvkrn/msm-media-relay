const { Readable } = require("stream");
const { pipeline } = require("stream/promises");

const ALLOWED_HOST_SUFFIXES = [
  "streamvideo.co.in",
  "akkistudyx.in",
  "cloudfront.net",
  "pw.live",
  "penpencil.co",
  "penpencil.live",
];

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const IMMUTABLE_RE = /\.(mp4|m4s|m4a|m4v|ts|aac|key|cmfv|cmfa)(\?|$)/i;
const UPSTREAM_TIMEOUT_MS = 7500;

function isAllowedHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  if (!h || h === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":")) return false;
  return ALLOWED_HOST_SUFFIXES.some((suf) => h === suf || h.endsWith("." + suf));
}

function defaultOriginForHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  if (
    h === "streamvideo.co.in" ||
    h.endsWith(".streamvideo.co.in") ||
    h === "akkistudyx.in" ||
    h.endsWith(".akkistudyx.in")
  ) {
    return "https://pwratna.akkistudyx.in";
  }
  return "https://www.pw.live";
}

function buildUpstreamHeaders(targetOrigin, range, mode) {
  const h = {
    "User-Agent": CHROME_UA,
    "Accept": "*/*",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
    // Force identity so Node undici never decompresses gzip while leaving compressed Content-Length!
    "Accept-Encoding": "identity",
  };
  if (mode === "origin-referer" && targetOrigin) {
    h["Origin"] = targetOrigin;
    h["Referer"] = `${targetOrigin}/`;
    h["Sec-Fetch-Dest"] = "empty";
    h["Sec-Fetch-Mode"] = "cors";
    h["Sec-Fetch-Site"] = "cross-site";
  } else if (mode === "origin-only" && targetOrigin) {
    h["Origin"] = targetOrigin;
    h["Sec-Fetch-Dest"] = "empty";
    h["Sec-Fetch-Mode"] = "cors";
    h["Sec-Fetch-Site"] = "cross-site";
  } else if (mode === "referer-only" && targetOrigin) {
    h["Referer"] = `${targetOrigin}/`;
  }
  if (range) h["Range"] = range;
  return h;
}

function stripParamRaw(searchStr, dropKey) {
  const raw = String(searchStr || "").replace(/^\?/, "");
  if (!raw) return "";
  const kept = raw.split("&").filter((part) => {
    if (!part) return false;
    const eq = part.indexOf("=");
    const k = eq >= 0 ? part.slice(0, eq) : part;
    return k !== dropKey;
  });
  return kept.length ? `?${kept.join("&")}` : "";
}

async function fetchWithTimeout(urlStr, opts, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(urlStr, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, X-MSM-Relay-Key, X-MSM-Origin");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Accept-Ranges, X-MSM-Final-Url, X-MSM-Relay-Runtime, X-MSM-Cf-Mitigated"
  );
  res.setHeader("X-MSM-Relay-Runtime", "vercel-nodejs-v2");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const url = new URL(req.url || "/", "https://localhost");
  let pParam = String(url.searchParams.get("__p") || "").replace(/^\/+/, "");
  if (pParam.includes("%2F") || pParam.includes("%2f")) {
    try { pParam = decodeURIComponent(pParam).replace(/^\/+/, ""); } catch (_) {}
  }

  if (
    !pParam &&
    (url.pathname === "/" || url.pathname === "/health" || url.pathname === "/api/proxy") &&
    !url.searchParams.has("url")
  ) {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(
      JSON.stringify({
        ok: true,
        service: "msm-vercel-node-relay-v2",
        locked: Boolean(String(process.env.RELAY_SECRET || "").trim()),
        ts: Date.now(),
      })
    );
    return;
  }

  const requiredSecret = String(process.env.RELAY_SECRET || "").trim();
  if (requiredSecret) {
    const provided = String(req.headers["x-msm-relay-key"] || "").trim();
    if (provided !== requiredSecret) {
      res.status(403).send("Forbidden");
      return;
    }
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  let targetUrlStr = "";
  if (url.searchParams.has("url")) {
    targetUrlStr = String(url.searchParams.get("url") || "").trim();
  } else if (pParam && pParam.includes("/")) {
    const cleanSearch = stripParamRaw(url.search, "__p");
    targetUrlStr = /^https?:\/\//i.test(pParam)
      ? `${pParam}${pParam.includes("?") ? "" : cleanSearch}`
      : `https://${pParam}${cleanSearch}`;
  } else {
    const stripped = url.pathname.replace(/^\/+/, "");
    if (stripped && !stripped.startsWith("api/") && stripped.includes("/")) {
      targetUrlStr = `https://${stripped}${url.search}`;
    }
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrlStr);
    if (parsedTarget.protocol !== "https:") throw new Error("https only");
  } catch (_) {
    res.status(400).send("Bad target URL");
    return;
  }

  if (!isAllowedHost(parsedTarget.hostname)) {
    res.status(403).send("Host not allowed");
    return;
  }

  const customOrigin = String(req.headers["x-msm-origin"] || "").trim().replace(/\/+$/, "");
  const targetOrigin = customOrigin || defaultOriginForHost(parsedTarget.hostname);
  const range = String(req.headers["range"] || "");
  const method = req.method === "HEAD" ? "HEAD" : "GET";

  try {
    // Try most compatible browser header set first; abort immediately if Cloudflare WAF challenge triggers!
    const modes = ["origin-referer", "origin-only", "clean"];
    let up = null;
    for (let i = 0; i < modes.length; i++) {
      up = await fetchWithTimeout(
        parsedTarget.href,
        {
          method,
          headers: buildUpstreamHeaders(targetOrigin, range, modes[i]),
          redirect: "follow",
        },
        UPSTREAM_TIMEOUT_MS
      );
      const cfMitigated = up.headers.get("cf-mitigated") || "";
      if (up.status !== 403 || cfMitigated || i === modes.length - 1) break;
      try { await up.body?.cancel(); } catch (_) {}
    }

    const cfMitigated = up.headers.get("cf-mitigated") || "";
    if (cfMitigated) {
      res.setHeader("X-MSM-Cf-Mitigated", cfMitigated);
    }

    const hasContentEncoding = Boolean(up.headers.get("content-encoding"));
    for (const hName of ["content-type", "content-range", "accept-ranges", "etag"]) {
      const val = up.headers.get(hName);
      if (val) res.setHeader(hName, val);
    }
    // Only copy Content-Length when upstream was NOT compressed (avoids ERR_CONTENT_LENGTH_MISMATCH!)
    if (!hasContentEncoding) {
      const cl = up.headers.get("content-length");
      if (cl) res.setHeader("content-length", cl);
    }

    if (up.url && /^https:\/\//i.test(up.url)) {
      res.setHeader("X-MSM-Final-Url", up.url);
    }

    const isImmutable = IMMUTABLE_RE.test(parsedTarget.pathname);
    res.setHeader("Cache-Control", isImmutable ? "public, max-age=3600" : "no-store");

    if (up.status === 403 && method !== "HEAD") {
      const errTxt = await up.text().catch(() => "");
      const titleM = errTxt.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
      console.log(
        JSON.stringify({
          tag: "RELAY_403",
          host: parsedTarget.hostname,
          server: up.headers.get("server") || "",
          cfMitigated,
          cfRay: up.headers.get("cf-ray") || "",
          title: titleM ? titleM[1].trim() : "",
          len: errTxt.length,
          preview: errTxt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180),
        })
      );
      res.status(403).send(errTxt);
      return;
    }

    res.status(up.status);
    if (method === "HEAD" || !up.body) {
      res.end();
      return;
    }

    // CRITICAL FIX: Await pipeline() so Vercel does NOT freeze/kill the function before streaming finishes!
    const nodeStream = Readable.fromWeb(up.body);
    try {
      await pipeline(nodeStream, res);
    } catch (_) {
      if (!res.writableEnded) {
        try { res.end(); } catch (__) {}
      }
    }
  } catch (err) {
    const isTimeout = err && err.name === "AbortError";
    if (!res.headersSent) {
      res.status(isTimeout ? 504 : 502).send(isTimeout ? "Relay upstream timeout" : `Relay upstream error: ${String(err)}`);
    } else if (!res.writableEnded) {
      try { res.end(); } catch (_) {}
    }
  }
};
