#!/usr/bin/env node
/**
 * Live-to-Static GitHub Pages Converter
 * --------------------------------------
 * Crawls a live Next.js deployment (default: https://www.aqibmehedi.com),
 * downloads all HTML pages from sitemap.xml, static Next.js chunks/fonts/CSS,
 * public media assets, and public API snapshots, and outputs a self-contained
 * static site directory ready for GitHub Pages (.nojekyll included).
 *
 * Usage:
 *   node sync-live-to-static.mjs [options]
 *
 * Options:
 *   --source <url>         Live site origin (default: https://www.aqibmehedi.com)
 *   --target <url>         Public GitHub Pages URL (default: https://aqibmehedi.github.io)
 *   --out <dir>            Output directory (default: ./static_out)
 *   --cname <domain>       Optional custom domain for CNAME file (e.g. www.aqibmehedi.com)
 *   --formspree <url>      Optional Formspree/Web3Forms endpoint for static contact form
 *   --concurrency <num>    Parallel download workers (default: 12)
 *   --skip-og              Skip pre-rendering /api/og PNGs (faster re-syncs)
 *   --skip-large-videos    Skip .mp4/.mov/.webm files larger than 45 MB
 */

import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { fileURLToPath } from "node:url";

// Avoid Windows/Node IPv6 hangs against Cloudflare origins
dns.setDefaultResultOrder("ipv4first");

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const opts = {
    source: "https://www.aqibmehedi.com",
    target: "https://aqibmehedi.github.io",
    out: path.resolve(__dirname, "..", "static_out"),
    cname: "",
    formspree: "",
    concurrency: 12,
    skipOg: false,
    skipLargeVideos: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--source" && argv[i + 1]) opts.source = argv[++i].replace(/\/+$/, "");
    else if (arg === "--target" && argv[i + 1]) opts.target = argv[++i].replace(/\/+$/, "");
    else if (arg === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (arg === "--cname" && argv[i + 1]) opts.cname = argv[++i].trim();
    else if (arg === "--formspree" && argv[i + 1]) opts.formspree = argv[++i].trim();
    else if (arg === "--concurrency" && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]) || 12);
    else if (arg === "--skip-og") opts.skipOg = true;
    else if (arg === "--skip-large-videos") opts.skipLargeVideos = true;
  }
  return opts;
}

const ipv4HttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16, family: 4 });
const ipv4HttpAgent = new http.Agent({ keepAlive: true, maxSockets: 16, family: 4 });

function requestBuffer(rawUrl, { method = "GET", headers = {}, timeoutMs = 20000, redirectsLeft = 4 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    const req = mod.request(
      parsed,
      {
        method,
        agent: isHttps ? ipv4HttpsAgent : ipv4HttpAgent,
        headers: {
          "User-Agent": "AqibMehedi-StaticSync/1.0",
          Accept: "*/*",
          ...headers,
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          const nextUrl = new URL(res.headers.location, rawUrl).toString();
          res.resume();
          requestBuffer(nextUrl, { method, headers, timeoutMs, redirectsLeft: redirectsLeft - 1 })
            .then(resolve)
            .catch(reject);
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timeout (${timeoutMs}ms): ${rawUrl}`));
    });
    req.on("error", reject);
    req.end();
  });
}

async function fetchWithRetry(rawUrl, opts = {}, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await requestBuffer(rawUrl, opts);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function writeSafeFile(filePath, data) {
  await ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, data);
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function isSameOriginUrl(raw, sourceOrigin) {
  if (!raw) return false;
  if (raw.startsWith("/") && !raw.startsWith("//")) return true;
  try {
    const u = new URL(raw);
    const srcHost = new URL(sourceOrigin).hostname.replace(/^www\./, "");
    const uHost = u.hostname.replace(/^www\./, "");
    return uHost === srcHost;
  } catch {
    return false;
  }
}

function toPathname(raw, sourceOrigin) {
  if (raw.startsWith("/") && !raw.startsWith("//")) {
    return raw.split("#")[0];
  }
  const u = new URL(raw, sourceOrigin);
  return u.pathname + u.search;
}

function isAssetPath(p) {
  const clean = p.split("?")[0].toLowerCase();
  if (clean === "/favicon.ico" || clean === "/manifest.json" || clean === "/site.webmanifest") return true;
  return /\.(?:png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|css|js|mp4|webm|mov|mp3|wav|ogg|pdf|json|xml|txt)$/i.test(clean);
}

function routeToOutputFile(outDir, routePath) {
  const clean = routePath.split("?")[0].split("#")[0];
  if (clean === "/" || clean === "") return path.join(outDir, "index.html");
  const trimmed = clean.replace(/^\/+|\/+$/g, "");
  if (/\.[a-z0-9]{2,6}$/i.test(trimmed)) {
    return path.join(outDir, trimmed);
  }
  return path.join(outDir, trimmed, "index.html");
}

function extractPathsFromHtml(html, sourceOrigin) {
  const assetUrls = new Set();
  const ogUrls = new Set();

  // Standard attributes + Next.js serialized JSON strings
  const attrRegex = /(?:src|href|content|poster|data-src)=["']([^"']+)["']/gi;
  for (const m of html.matchAll(attrRegex)) {
    const val = decodeHtmlEntities(m[1]).trim();
    if (!val || val.startsWith("data:") || val.startsWith("blob:") || val.startsWith("mailto:") || val.startsWith("tel:") || val.startsWith("#")) continue;
    if (!isSameOriginUrl(val, sourceOrigin)) continue;
    const rel = toPathname(val, sourceOrigin);
    if (rel.startsWith("/api/og?")) {
      ogUrls.add(rel);
    } else if (isAssetPath(rel)) {
      assetUrls.add(rel.split("?")[0]);
    }
  }

  // Inline / RSC embedded asset paths (JSON payloads inside Next.js scripts)
  const embeddedRegex = /\/(?:_next\/static|uploads|images|projects|showcase|resume|music)\/[^\s"'<>\\)]+/g;
  for (const m of html.matchAll(embeddedRegex)) {
    const clean = decodeHtmlEntities(m[0]).replace(/\\+$/, "");
    if (isAssetPath(clean)) {
      assetUrls.add(clean.split("?")[0]);
    }
  }

  // Embedded /api/og links in script metadata
  const ogRegex = /\/api\/og\?[^\s"'<>\\)]+/g;
  for (const m of html.matchAll(ogRegex)) {
    const decoded = decodeHtmlEntities(m[0]).replace(/\\u0026/g, "&");
    ogUrls.add(decoded);
  }

  return { assetUrls, ogUrls };
}

function extractCssUrls(cssText) {
  const urls = new Set();
  const re = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
  for (const m of cssText.matchAll(re)) {
    const u = m[1].trim();
    if (!u || u.startsWith("data:") || u.startsWith("http://") || u.startsWith("https://")) continue;
    if (u.startsWith("/")) urls.add(u.split("?")[0]);
  }
  return urls;
}

function buildStaticCompatScript({ formspreeUrl, hasMusic }) {
  return `/* Auto-generated static compatibility shim for GitHub Pages */
(function () {
  var STATIC_FILES = {
    "/api/blog/data": "/static-api/blog-data.json",
    "/api/settings/form-options": "/static-api/form-options.json",
    "/api/settings/whatsapp": "/static-api/whatsapp.json",
    "/api/chatbot/settings": "/static-api/chatbot-settings.json"${hasMusic ? ',\n    "/api/settings/music-stream": "/static-api/theme-music.bin"' : ""}
  };
  var FORMSPREE_URL = ${JSON.stringify(formspreeUrl || "")};
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (!origFetch) return;

  function jsonResponse(obj, status) {
    return Promise.resolve(
      new Response(JSON.stringify(obj), {
        status: status || 200,
        headers: { "Content-Type": "application/json" }
      })
    );
  }

  window.fetch = function (input, init) {
    var urlStr = typeof input === "string" ? input : (input && input.url) || "";
    var pathname = urlStr;
    try {
      pathname = new URL(urlStr, window.location.origin).pathname;
    } catch (e) {}

    if (Object.prototype.hasOwnProperty.call(STATIC_FILES, pathname)) {
      return origFetch(STATIC_FILES[pathname], { method: "GET" });
    }

    if (pathname === "/api/contact") {
      if (FORMSPREE_URL && init && init.body) {
        return origFetch(FORMSPREE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: init.body
        });
      }
      try {
        var payload = init && init.body ? JSON.parse(init.body) : {};
        var subject = encodeURIComponent("Portfolio Inquiry: " + (payload.service || "General"));
        var body = encodeURIComponent(
          "Name: " + (payload.name || "") + "\\nEmail: " + (payload.email || "") +
          "\\nBudget: " + (payload.budget || "") + "\\n\\n" + (payload.message || "")
        );
        window.open("mailto:aqibcareer007@gmail.com?subject=" + subject + "&body=" + body, "_blank");
      } catch (e) {}
      return jsonResponse({ success: true, mode: "static-mailto-fallback" }, 200);
    }

    if (pathname === "/api/chatbot/chat") {
      return jsonResponse({
        reply: "This site is running in static GitHub Pages mode. For real-time AI chat or project inquiries, please message Aqib directly on WhatsApp (+8801777818880) or use the Contact section below."
      }, 200);
    }

    if (pathname === "/api/chatbot/resume") {
      return jsonResponse({ messages: [], sessionId: null }, 200);
    }

    if (pathname === "/api/chatbot/ip") {
      return jsonResponse({ ip: "static-visitor" }, 200);
    }

    if (pathname === "/api/customer/me") {
      return jsonResponse({ user: null }, 200);
    }

    if (pathname === "/api/security/vpn-check" || pathname === "/api/security/block-vpn") {
      return jsonResponse({ isVpn: false, blocked: false, allowed: true }, 200);
    }

    if (pathname.indexOf("/api/track") === 0 || pathname.indexOf("/cdn-cgi/") === 0) {
      return jsonResponse({ ok: true }, 200);
    }

    if (
      (pathname.indexOf("/admin") === 0 || pathname.indexOf("/auth") === 0 || pathname.indexOf("/my-portal") === 0) &&
      urlStr.indexOf("_rsc=") !== -1
    ) {
      return new Response("", { status: 200, headers: { "Content-Type": "text/plain" } });
    }

    if (pathname.indexOf("/api/") === 0) {
      return jsonResponse({ ok: false, staticArchive: true }, 200);
    }

    return origFetch(input, init);
  };
})();
`;
}

function rewriteHtmlForStatic(html, { sourceOrigin, targetOrigin, ogMap }) {
  // CRITICAL: React Server Components (__next_f) use exact UTF-8 hex byte lengths (e.g. `f:T1f2d,...`).
  // Never alter string lengths inside `<script>self.__next_f.push(...)</script>` or `createFromReadableStream`
  // will throw `Error: Connection closed.` during hydration.
  const nextFBlocks = [];
  let out = html.replace(/<script\b[^>]*>self\.__next_f\.push\([\s\S]*?<\/script>/gi, (match) => {
    const token = `__NEXT_F_PLACEHOLDER_${nextFBlocks.length}__`;
    nextFBlocks.push(match);
    return token;
  });

  // Replace /api/og?... references longest-first with boundary check so prefixes never corrupt longer URLs
  const sortedOg = [...ogMap.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [ogUrl, staticOgPath] of sortedOg) {
    const escaped = ogUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const encodedAmp = ogUrl.replace(/&/g, "&amp;").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const unicodeAmp = ogUrl.replace(/&/g, "\\\\u0026").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const variant of [escaped, encodedAmp, unicodeAmp]) {
      out = out.replace(new RegExp(`https?://(?:www\\.)?aqibmehedi\\.com${variant}(?=["'\\s<\\\\)]|$)`, "g"), `${targetOrigin}${staticOgPath}`);
      out = out.replace(new RegExp(`${variant}(?=["'\\s<\\\\)]|$)`, "g"), staticOgPath);
    }
  }

  // Strip Cloudflare proxy-injected scripts (email-decode / RUM beacon) that break off-Cloudflare
  out = out.replace(/<script\b[^>]*src=["'][^"']*(?:email-decode\.min\.js|beacon\.min\.js)[^"']*["'][^>]*>\s*<\/script>/gi, "");

  // Rewrite canonical/meta/JSON-LD origin URLs outside __next_f from sourceOrigin to targetOrigin
  const srcHost = new URL(sourceOrigin).hostname.replace(/^www\./, "");
  const originPattern = new RegExp(`https?://(?:www\\.)?${srcHost.replace(/\./g, "\\.")}`, "gi");
  out = out.replace(originPattern, targetOrigin);

  // Inject static-compat.js right at the start of <head> so it wraps fetch before React hydrates
  if (!out.includes("/static-compat.js")) {
    out = out.replace(/<head([^>]*)>/i, `<head$1><script src="/static-compat.js"></script>`);
  }

  // Restore untouched __next_f blocks
  out = out.replace(/__NEXT_F_PLACEHOLDER_(\d+)__/g, (_, i) => nextFBlocks[Number(i)]);

  return out;
}

async function runPool(items, concurrency, worker, progressLabel = "") {
  let idx = 0;
  let done = 0;
  const total = items.length;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await worker(current);
      done++;
      if (progressLabel && (done % 25 === 0 || done === total)) {
        console.log(`   [${progressLabel}] ${done}/${total}`);
      }
    }
  });
  await Promise.all(runners);
}

async function getDirectoryStats(dir) {
  let totalBytes = 0;
  let fileCount = 0;
  const largeFiles = [];

  async function walk(cur) {
    const entries = await fs.readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        const st = await fs.stat(full);
        fileCount++;
        totalBytes += st.size;
        if (st.size > 50 * 1024 * 1024) {
          largeFiles.push({ file: path.relative(dir, full), mb: +(st.size / 1024 / 1024).toFixed(2) });
        }
      }
    }
  }
  await walk(dir);
  return { fileCount, totalMB: +(totalBytes / 1024 / 1024).toFixed(2), largeFiles };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startTime = Date.now();
  console.log(`\n🚀 Live-to-Static Sync Starting`);
  console.log(`   Source : ${opts.source}`);
  console.log(`   Target : ${opts.target}`);
  console.log(`   Output : ${opts.out}\n`);

  // Clean previous output directory
  await fs.rm(opts.out, { recursive: true, force: true });
  await ensureDir(opts.out);

  // 1. Fetch sitemap.xml to discover all live routes
  console.log("1/5 Fetching sitemap.xml...");
  const sitemapRes = await fetchWithRetry(`${opts.source}/sitemap.xml`);
  if (sitemapRes.status !== 200) {
    throw new Error(`Failed to fetch sitemap.xml (HTTP ${sitemapRes.status})`);
  }
  const sitemapXml = sitemapRes.body.toString("utf8");
  const routeSet = new Set(["/"]);
  for (const m of sitemapXml.matchAll(/<loc>(.*?)<\/loc>/gi)) {
    try {
      const u = new URL(decodeHtmlEntities(m[1].trim()));
      routeSet.add(u.pathname || "/");
    } catch {}
  }
  const routes = [...routeSet].sort();
  console.log(`   Found ${routes.length} routes in sitemap.`);

  // 2. Crawl all HTML pages
  console.log(`2/5 Crawling ${routes.length} HTML routes (concurrency=${opts.concurrency})...`);
  const htmlPages = new Map();
  const assetPaths = new Set(["/favicon.ico"]);
  const ogPaths = new Set();
  const failedRoutes = [];

  await runPool(routes, opts.concurrency, async (routePath) => {
    const url = `${opts.source}${routePath}`;
    try {
      const res = await fetchWithRetry(url, { timeoutMs: 25000 });
      if (res.status !== 200) {
        failedRoutes.push({ routePath, status: res.status });
        return;
      }
      const html = res.body.toString("utf8");
      htmlPages.set(routePath, html);
      const { assetUrls, ogUrls } = extractPathsFromHtml(html, opts.source);
      for (const a of assetUrls) assetPaths.add(a);
      for (const o of ogUrls) ogPaths.add(o);
    } catch (err) {
      failedRoutes.push({ routePath, status: err.message });
    }
  }, "pages");
  console.log(`   Captured ${htmlPages.size}/${routes.length} HTML pages (${failedRoutes.length} skipped/failed).`);

  // 3. Snapshot public API endpoints + /api/og PNGs
  console.log("3/5 Snapshotting public APIs & OpenGraph images...");
  const staticApiDir = path.join(opts.out, "static-api");
  await ensureDir(staticApiDir);

  const apiSnapshots = [
    { endpoint: "/api/blog/data", file: "blog-data.json", method: "GET" },
    { endpoint: "/api/settings/form-options", file: "form-options.json", method: "GET" },
    { endpoint: "/api/settings/whatsapp", file: "whatsapp.json", method: "GET" },
    { endpoint: "/api/chatbot/settings", file: "chatbot-settings.json", method: "GET" },
  ];

  for (const snap of apiSnapshots) {
    try {
      const res = await fetchWithRetry(`${opts.source}${snap.endpoint}`, { method: snap.method });
      if (res.status === 200) {
        await writeSafeFile(path.join(staticApiDir, snap.file), res.body);
      } else {
        await writeSafeFile(path.join(staticApiDir, snap.file), "{}");
      }
    } catch {
      await writeSafeFile(path.join(staticApiDir, snap.file), "{}");
    }
  }

  // Snapshot background music if enabled/available (.bin avoids download-manager extensions hijacking .mp3)
  let hasMusic = false;
  try {
    const musicRes = await fetchWithRetry(`${opts.source}/api/settings/music-stream`, { method: "POST", timeoutMs: 30000 });
    if (musicRes.status === 200 && musicRes.body.length > 1000) {
      await writeSafeFile(path.join(staticApiDir, "theme-music.bin"), musicRes.body);
      hasMusic = true;
      console.log(`   Saved background music (${(musicRes.body.length / 1024 / 1024).toFixed(2)} MB).`);
    }
  } catch {}

  // Pre-render /api/og images as static PNGs
  const ogMap = new Map();
  if (!opts.skipOg) {
    await runPool([...ogPaths], opts.concurrency, async (ogUrl) => {
      try {
        const hash = crypto.createHash("sha1").update(ogUrl).digest("hex").slice(0, 16);
        const res = await fetchWithRetry(`${opts.source}${ogUrl}`);
        if (res.status === 200 && res.body.length > 100) {
          const staticRel = `/static-api/og/${hash}.png`;
          await writeSafeFile(path.join(opts.out, staticRel), res.body);
          ogMap.set(ogUrl, staticRel);
        }
      } catch {}
    }, "og-images");
  }
  console.log(`   Saved ${ogMap.size} static OpenGraph PNGs${opts.skipOg ? " (--skip-og)" : ""}.`);

  // Also inspect blog-data.json for additional coverImage / media paths
  try {
    const blogJsonRaw = await fs.readFile(path.join(staticApiDir, "blog-data.json"), "utf8");
    const blogData = JSON.parse(blogJsonRaw);
    for (const post of blogData.posts || []) {
      if (post.coverImage && post.coverImage.startsWith("/")) {
        assetPaths.add(post.coverImage.split("?")[0]);
      }
    }
  } catch {}

  // 4. Download all discovered static assets (+ CSS sub-assets)
  console.log(`4/5 Downloading ${assetPaths.size} static assets...`);
  const downloadedAssets = new Set();
  const extraCssAssets = new Set();
  const skippedAssets = [];

  async function downloadAsset(assetPath) {
    if (downloadedAssets.has(assetPath)) return;
    downloadedAssets.add(assetPath);

    if (opts.skipLargeVideos && /\.(mp4|mov|webm)$/i.test(assetPath)) {
      try {
        const head = await fetchWithRetry(`${opts.source}${assetPath}`, { method: "HEAD", timeoutMs: 10000 });
        const len = Number(head.headers["content-length"] || 0);
        if (len > 45 * 1024 * 1024) {
          skippedAssets.push({ assetPath, reason: `Skipped large video (${(len / 1024 / 1024).toFixed(1)} MB)` });
          return;
        }
      } catch {}
    }

    try {
      const res = await fetchWithRetry(`${opts.source}${assetPath}`, { timeoutMs: 45000 });
      if (res.status !== 200) {
        skippedAssets.push({ assetPath, reason: `HTTP ${res.status}` });
        return;
      }
      if (res.body.length >= 99 * 1024 * 1024) {
        skippedAssets.push({ assetPath, reason: `Exceeds GitHub 100MB limit (${(res.body.length / 1024 / 1024).toFixed(1)} MB)` });
        return;
      }
      const cleanRel = assetPath.replace(/^\/+/, "");
      await writeSafeFile(path.join(opts.out, cleanRel), res.body);

      if (assetPath.endsWith(".css")) {
        for (const sub of extractCssUrls(res.body.toString("utf8"))) {
          if (!downloadedAssets.has(sub)) extraCssAssets.add(sub);
        }
      }
    } catch (err) {
      skippedAssets.push({ assetPath, reason: err.message });
    }
  }

  await runPool([...assetPaths], opts.concurrency, downloadAsset, "assets");
  if (extraCssAssets.size > 0) {
    await runPool([...extraCssAssets], opts.concurrency, downloadAsset, "css-assets");
  }
  console.log(`   Downloaded ${downloadedAssets.size - skippedAssets.length} assets (${skippedAssets.length} skipped).`);

  // 5. Rewrite HTML pages, write static-compat.js, robots.txt, sitemap.xml, .nojekyll, 404.html, CNAME
  console.log("5/5 Writing static HTML & GitHub Pages metadata...");
  await writeSafeFile(
    path.join(opts.out, "static-compat.js"),
    buildStaticCompatScript({ formspreeUrl: opts.formspree, hasMusic })
  );

  for (const [routePath, html] of htmlPages.entries()) {
    const rewritten = rewriteHtmlForStatic(html, {
      sourceOrigin: opts.source,
      targetOrigin: opts.target,
      ogMap,
    });
    const outFile = routeToOutputFile(opts.out, routePath);
    await writeSafeFile(outFile, rewritten);
  }

  // Fallback 404.html (serve homepage or custom 404)
  try {
    const res404 = await fetchWithRetry(`${opts.source}/404-static-check`);
    const fallbackHtml = res404.body.length > 500 ? res404.body.toString("utf8") : htmlPages.get("/") || "<h1>404 Not Found</h1>";
    await writeSafeFile(
      path.join(opts.out, "404.html"),
      rewriteHtmlForStatic(fallbackHtml, { sourceOrigin: opts.source, targetOrigin: opts.target, ogMap })
    );
  } catch {
    if (htmlPages.has("/")) {
      await writeSafeFile(
        path.join(opts.out, "404.html"),
        rewriteHtmlForStatic(htmlPages.get("/"), { sourceOrigin: opts.source, targetOrigin: opts.target, ogMap })
      );
    }
  }

  // Rewritten sitemap.xml and robots.txt
  const srcHost = new URL(opts.source).hostname.replace(/^www\./, "");
  const originPattern = new RegExp(`https?://(?:www\\.)?${srcHost.replace(/\./g, "\\.")}`, "gi");
  await writeSafeFile(path.join(opts.out, "sitemap.xml"), sitemapXml.replace(originPattern, opts.target));
  await writeSafeFile(
    path.join(opts.out, "robots.txt"),
    `User-agent: *\nAllow: /\nSitemap: ${opts.target}/sitemap.xml\n`
  );
  await writeSafeFile(path.join(opts.out, ".nojekyll"), "");
  if (opts.cname) {
    await writeSafeFile(path.join(opts.out, "CNAME"), `${opts.cname}\n`);
  }

  const stats = await getDirectoryStats(opts.out);
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n✅ Static Export Complete in ${elapsed}s!`);
  console.log(`   Files : ${stats.fileCount}`);
  console.log(`   Size  : ${stats.totalMB} MB (GitHub Pages limit: 1024 MB)`);
  if (stats.largeFiles.length > 0) {
    console.log(`   Files >50MB (watch 100MB Git limit):`);
    for (const f of stats.largeFiles) console.log(`     - ${f.file}: ${f.mb} MB`);
  }
  if (failedRoutes.length > 0) {
    console.log(`   Failed routes (${failedRoutes.length}):`, failedRoutes.slice(0, 10));
  }
  if (skippedAssets.length > 0) {
    console.log(`   Skipped assets (${skippedAssets.length}):`, skippedAssets.slice(0, 10));
  }
}

main().catch((err) => {
  console.error("❌ Sync failed:", err);
  process.exit(1);
});

