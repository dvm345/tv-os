// Watch library: D1 storage + TMDB lookup, both behind a passcode.
const STATUSES = new Set(["watchlist", "watching", "watched"]);
const MAX_BATCH = 200;

const reply = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
});

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

async function authorized(request, env) {
  const given = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
  // The header carries the passcode URI-encoded so any characters survive.
  let passcode = "";
  try { passcode = decodeURIComponent(given); } catch {}
  const [a, b] = await Promise.all([digest(passcode), digest(env.LIBRARY_PASSCODE)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const int = (v, max) => Math.min(max, Math.max(0, Math.trunc(Number(v)) || 0));

function clean(item) {
  if (!item || !str(item.id, 120) || !str(item.title, 300)) return null;
  return {
    id: str(item.id, 120),
    type: item.type === "tv" ? "tv" : "movie",
    title: str(item.title, 300),
    year: str(item.year, 4),
    poster: /^https:\/\/image\.tmdb\.org\//.test(item.poster || "") ? str(item.poster, 300) : "",
    overview: str(item.overview, 2000),
    genres: Array.isArray(item.genres) ? item.genres.slice(0, 10).map(g => str(g, 40)).filter(Boolean) : [],
    status: STATUSES.has(item.status) ? item.status : "watchlist",
    rating: int(item.rating, 10),
    watchedOn: /^\d{4}-\d{2}-\d{2}$/.test(item.watchedOn || "") ? item.watchedOn : "",
    note: str(item.note, 2000),
    season: int(item.season, 200),
    episode: int(item.episode, 5000),
    seasons: Array.isArray(item.seasons) ? item.seasons.slice(0, 200).map(s => ({ n: int(s?.n, 200), count: int(s?.count, 5000) })) : [],
    added: int(item.added, Number.MAX_SAFE_INTEGER) || Date.now(),
  };
}

async function database(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)").run();
  return env.DB;
}

async function tmdb(env, path, params = {}) {
  const url = new URL(`https://api.themoviedb.org/3/${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const headers = { accept: "application/json" };
  // Accepts either the short API key or the long read access token.
  if (env.TMDB_TOKEN.length > 40) headers.authorization = `Bearer ${env.TMDB_TOKEN}`;
  else url.searchParams.set("api_key", env.TMDB_TOKEN);
  const res = await fetch(url.toString(), { headers });
  if (!res.ok) throw new Error(`TMDB returned HTTP ${res.status}.`);
  return res.json();
}

const poster = p => (p ? `https://image.tmdb.org/t/p/w342${p}` : "");

export async function handleLibrary(request, env) {
  const url = new URL(request.url);
  if (!env.DB) return reply({ error: "No database is bound. Check d1_databases in wrangler.jsonc." }, 503);
  if (!env.LIBRARY_PASSCODE) return reply({ error: "Set the LIBRARY_PASSCODE secret to turn the library on." }, 503);
  if (!(await authorized(request, env))) return reply({ error: "Wrong passcode." }, 401);

  try {
    if (url.pathname.startsWith("/api/tmdb/")) {
      if (!env.TMDB_TOKEN) return reply({ error: "Title search is off until the TMDB_TOKEN secret is set." }, 503);
      if (url.pathname === "/api/tmdb/search") {
        const q = (url.searchParams.get("q") || "").trim().slice(0, 200);
        if (!q) return reply({ results: [] });
        const data = await tmdb(env, "search/multi", { query: q, include_adult: "false" });
        return reply({
          results: (data.results || []).filter(r => r.media_type === "movie" || r.media_type === "tv").slice(0, 12).map(r => ({
            id: `tmdb:${r.media_type}:${r.id}`,
            type: r.media_type,
            title: r.title || r.name,
            year: (r.release_date || r.first_air_date || "").slice(0, 4),
            poster: poster(r.poster_path),
            overview: r.overview || "",
          })),
        });
      }
      const match = url.pathname.match(/^\/api\/tmdb\/(movie|tv)\/(\d+)$/);
      if (!match) return reply({ error: "Not found." }, 404);
      const d = await tmdb(env, `${match[1]}/${match[2]}`);
      return reply({
        genres: (d.genres || []).map(g => g.name),
        seasons: (d.seasons || []).filter(s => s.season_number > 0).map(s => ({ n: s.season_number, count: s.episode_count })),
      });
    }

    const db = await database(env);
    if (url.pathname === "/api/library" && request.method === "GET") {
      const { results } = await db.prepare("SELECT data FROM items ORDER BY updated DESC").all();
      return reply({ items: results.map(r => JSON.parse(r.data)) });
    }
    if (url.pathname === "/api/library" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return reply({ error: "Expected JSON." }, 400); }
      if (!Array.isArray(body?.items) || body.items.length > MAX_BATCH) return reply({ error: `Send 1 to ${MAX_BATCH} items.` }, 400);
      const items = body.items.map(clean).filter(Boolean);
      if (!items.length) return reply({ error: "No valid items." }, 400);
      const sql = db.prepare("INSERT INTO items (id, data, updated) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data = ?2, updated = ?3");
      await db.batch(items.map(i => sql.bind(i.id, JSON.stringify(i), Date.now())));
      return reply({ items });
    }
    if (url.pathname === "/api/library" && request.method === "DELETE") {
      await db.prepare("DELETE FROM items WHERE id = ?1").bind(url.searchParams.get("id") || "").run();
      return reply({ ok: true });
    }
    return reply({ error: "Not found." }, 404);
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "Library request failed." }, 502);
  }
}
