export const config = {
  runtime: "edge",
};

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

function buildUpstreamHeaders(targetOrigin, range, includeReferer) {
  const h = new Headers({
    "User-Agent": CHROME_UA,
    "Accept": "*/*",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "cross-site",
  });
  if (targetOrigin) {
    h.set("Origin", targetOrigin);
    if (includeReferer) h.set("Referer", `${targetOrigin}/`);
  }
  if (range) h.set("Range", range);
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

export default async function handler(req) {
  const url = new URL(req.url);

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, X-MSM-Relay-Key, X-MSM-Origin",
      },
    });
  }

  const pParam = (url.searchParams.get("__p") || "").replace(/^\/+/, "");
  if (!pParam && (url.pathname === "/" || url.pathname === "/health" || url.pathname === "/api/proxy") && !url.searchParams.has("url")) {
    return new Response(
      JSON.stringify({ ok: true, service: "msm-vercel-media-relay", ts: Date.now() }),
      { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
    );
  }

  const requiredSecret = (typeof process !== "undefined" && process.env && process.env.RELAY_SECRET)
    ? String(process.env.RELAY_SECRET).trim()
    : "";
  if (requiredSecret) {
    const provided = (req.headers.get("X-MSM-Relay-Key") || "").trim();
    if (provided !== requiredSecret) {
      return new Response("Forbidden", { status: 403 });
    }
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  let targetUrlStr = "";
  if (url.searchParams.has("url")) {
    targetUrlStr = String(url.searchParams.get("url") || "").trim();
  } else if (pParam && pParam.includes("/")) {
    const cleanSearch = stripParamRaw(url.search, "__p");
    targetUrlStr = `https://${pParam}${cleanSearch}`;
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
    return new Response("Bad target URL", { status: 400 });
  }

  if (!isAllowedHost(parsedTarget.hostname)) {
    return new Response("Host not allowed", { status: 403 });
  }

  const customOrigin = (req.headers.get("X-MSM-Origin") || "").trim().replace(/\/+$/, "");
  const targetOrigin = customOrigin || defaultOriginForHost(parsedTarget.hostname);
  const range = req.headers.get("Range") || "";
  const method = req.method === "HEAD" ? "HEAD" : "GET";

  try {
    let up = await fetch(parsedTarget.href, {
      method,
      headers: buildUpstreamHeaders(targetOrigin, range, false),
      redirect: "follow",
    });

    if (up.status === 403) {
      try { await up.body?.cancel(); } catch (_) {}
      up = await fetch(parsedTarget.href, {
        method,
        headers: buildUpstreamHeaders(targetOrigin, range, true),
        redirect: "follow",
      });
    }

    const outHeaders = new Headers({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, X-MSM-Final-Url",
    });

    for (const hName of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag"]) {
      const val = up.headers.get(hName);
      if (val) outHeaders.set(hName, val);
    }

    if (up.url && /^https:\/\//i.test(up.url)) {
      outHeaders.set("X-MSM-Final-Url", up.url);
    }

    const isImmutable = IMMUTABLE_RE.test(parsedTarget.pathname);
    outHeaders.set("Cache-Control", isImmutable ? "public, max-age=3600" : "no-store");

    return new Response(method === "HEAD" ? null : up.body, {
      status: up.status,
      headers: outHeaders,
    });
  } catch (err) {
    return new Response(`Relay upstream error: ${String(err)}`, { status: 502 });
  }
}
