/*
 * RasVibe API — api.rasvibe.xyz (Cloudflare Worker, এক ফাইল)
 *
 *  /movie?id=<ID>   → { id, title, year, poster }  — শুধু নাম, সাল আর পোস্টারের ঠিকানা
 *  /poster/<ID>     → মুভির পোস্টার ছবি (আমাদের ডোমেইন দিয়ে; আসল ছবির ঠিকানা লুকানো)
 *  /app             → অ্যাপ ভার্সন ও সোশ্যাল লিংক (Firebase থেকে)
 *
 * মুভি খোঁজা হয় শুধু লিস্টের প্রতিটা আইটেমের নিজস্ব "id" দিয়ে (যেমন 212402)।
 * ভিডিওর লিংক কখনো ব্রাউজারে পাঠানো হয় না।
 */

const MOVIES_JSON = "https://raw.githubusercontent.com/raselmia017/movie_capture/main/output_movies.json";
const APP_FIREBASE = "https://rasvibe-76ab2-default-rtdb.firebaseio.com/";
const IMAGE_RELAY = "https://wsrv.nl/?url=";

/* যে ওয়েবসাইটগুলো এই API ব্যবহার করতে পারবে */
const ALLOWED_ORIGINS = ["https://rasvibe.xyz", "https://www.rasvibe.xyz"];

const LIST_TTL = 600;          // মুভি লিস্ট ১০ মিনিট ক্যাশ
const MOVIE_TTL = 3600;        // একটি মুভির তথ্য ১ ঘণ্টা ক্যাশ
const POSTER_TTL = 7 * 86400;  // পোস্টার ৭ দিন ক্যাশ
const VIDEO_EXT = /\.(mp4|m3u8|mkv|avi|mov|webm|ts|flv|mpd)(\?|\||#|$)/i;
const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }), origin);
    if (request.method !== "GET" && request.method !== "HEAD") return withCors(json({ error: "method" }, 405, 0), origin);

    try {
      if (path === "/movie") return withCors(await apiMovie(url, ctx), origin);
      if (path.startsWith("/poster/")) return withCors(await poster(request, path.slice(8), ctx), origin);
      if (path === "/app") return withCors(await apiApp(), origin);
      if (path === "/") return withCors(json({ name: "RasVibe API", ok: true }, 200, 300), origin);
    } catch (e) {
      return withCors(json({ error: "server" }, 500, 0), origin);
    }
    return withCors(json({ error: "not_found" }, 404, 300), origin);
  }
};

/* ---------------- মুভি খোঁজা ---------------- */

async function findMovie(id, ctx) {
  if (!ID_RE.test(id)) return null;
  const cache = caches.default;
  const key = new Request("https://cache.rasvibe.internal/movie/" + encodeURIComponent(id));
  const hit = await cache.match(key);
  if (hit) { const v = await hit.json(); return v && v.id ? v : null; }

  const res = await fetch(MOVIES_JSON, { cf: { cacheTtl: LIST_TTL, cacheEverything: true } });
  if (!res.ok) throw new Error("list " + res.status);
  const movie = extract(await res.text(), id);

  ctx.waitUntil(cache.put(key, new Response(JSON.stringify(movie || {}), {
    headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + (movie ? MOVIE_TTL : 300) }
  })));
  return movie;
}

/* পুরো ৫MB লিস্ট পার্স না করে শুধু ওই আইডির আইটেমটুকু কেটে পড়া হয় (দ্রুত, কম CPU) */
function extract(text, id) {
  const re = new RegExp('"id"\\s*:\\s*"?' + id.replace(/-/g, "\\-") + '"?\\s*[,}]', "g");
  let m;
  while ((m = re.exec(text))) {
    const start = text.lastIndexOf("{", m.index);
    if (start < 0) continue;
    const end = objectEnd(text, start);
    if (end < 0) continue;
    try {
      const o = JSON.parse(text.slice(start, end + 1));
      if (String(o.id) !== id) continue;
      return { id: String(o.id), title: clean(o.title, 220), img: imageUrl(o.img || o.thumbnail || o.poster || "") };
    } catch (e) { /* পরেরটা দেখি */ }
  }
  return null;
}

function objectEnd(s, i) {
  let depth = 0, inStr = false, esc = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") { if (--depth === 0) return i; }
  }
  return -1;
}

function clean(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function imageUrl(u) {
  u = String(u || "").split("|")[0].trim();
  if (!/^https?:\/\//i.test(u) || VIDEO_EXT.test(u)) return "";
  try { return encodeURI(decodeURI(u)); } catch (e) { return ""; }
}

/* ---------------- API ---------------- */

async function apiMovie(url, ctx) {
  const id = (url.searchParams.get("id") || "").trim();
  if (!ID_RE.test(id)) return json({ error: "bad_id" }, 400, 0);
  const m = await findMovie(id, ctx);
  if (!m) return json({ error: "not_found", id }, 404, 300);
  const y = m.title.match(/\((?:19|20)\d{2}\)/);
  return json({
    id: m.id,
    title: m.title,
    year: y ? y[0].slice(1, 5) : "",
    poster: m.img ? url.origin + "/poster/" + encodeURIComponent(m.id) : ""
  }, 200, 600);
}

async function apiApp() {
  const get = (k) => fetch(APP_FIREBASE + k + ".json", { cf: { cacheTtl: 300, cacheEverything: true } })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [v, fb, tg, wa] = await Promise.all([get("app_version"), get("Facebook"), get("Telegram"), get("WhatsApp")]);
  return json({ version: clean(v, 20), facebook: httpsOnly(fb), telegram: httpsOnly(tg), whatsapp: httpsOnly(wa) }, 200, 300);
}

function httpsOnly(u) { u = typeof u === "string" ? u.trim() : ""; return /^https:\/\//i.test(u) ? u : ""; }

/* ---------------- পোস্টার ---------------- */

async function poster(request, rawId, ctx) {
  let id;
  try { id = decodeURIComponent(rawId.replace(/\.(jpe?g|webp|png)$/i, "")); } catch (e) { id = ""; }
  if (!ID_RE.test(id)) return new Response("not found", { status: 404 });

  const cache = caches.default;
  const key = new Request(new URL("/poster/" + encodeURIComponent(id), request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;

  const m = await findMovie(id, ctx);
  if (!m || !m.img) return new Response("not found", { status: 404, headers: { "Cache-Control": "public, max-age=300" } });

  /* ছবিগুলো IP-ঠিকানার http সার্ভারে থাকে, যেখানে Cloudflare সরাসরি যেতে পারে না — তাই ভেতরে ভেতরে ইমেজ রিলে দিয়ে আনা হয় */
  const tries = [IMAGE_RELAY + encodeURIComponent(m.img) + "&w=720&output=jpg&q=80"];
  if (!/^https?:\/\/\d+\.\d+\.\d+\.\d+/.test(m.img)) tries.push(m.img);

  for (const src of tries) {
    try {
      const r = await fetch(src, { cf: { cacheTtl: POSTER_TTL, cacheEverything: true } });
      const type = r.headers.get("Content-Type") || "";
      if (!r.ok || !type.startsWith("image/")) continue;
      const res = new Response(r.body, {
        headers: { "Content-Type": type, "Cache-Control": "public, max-age=" + POSTER_TTL, "X-Content-Type-Options": "nosniff" }
      });
      ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    } catch (e) {}
  }
  return new Response("not found", { status: 404, headers: { "Cache-Control": "public, max-age=300" } });
}

/* ---------------- হেল্পার ---------------- */

function withCors(res, origin) {
  const h = new Headers(res.headers);
  h.set("Access-Control-Allow-Origin", ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  h.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  h.set("Vary", "Origin");
  return new Response(res.body, { status: res.status, headers: h });
}

function json(obj, status, maxAge) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": maxAge ? "public, max-age=" + maxAge : "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
