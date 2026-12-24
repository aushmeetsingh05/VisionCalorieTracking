import { estimate, EstimateError } from "./estimate.js";

const SESSION_DAYS = 365;
const DAY_MS = 86_400_000;

class BadRequest extends Error {}

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

async function sha256(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function cookie(request, value, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

const sessionToken = (request) => /(?:^|;\s*)session=([\w-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];

async function currentUser(request, env) {
  const token = sessionToken(request);
  if (!token) return null;
  return env.DB.prepare(
    "SELECT u.id, u.name, u.profile FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?"
  )
    .bind(await sha256(token), Date.now())
    .first();
}

// --- Input checks ---

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequest("Invalid date.");
  return value;
}

function number(value, min, max, label) {
  if (typeof value !== "number" || !(value >= min && value <= max)) throw new BadRequest(`${label} must be between ${min} and ${max}.`);
  return value;
}

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function choice(value, options, label) {
  if (!options.includes(value)) throw new BadRequest(`Choose a valid ${label}.`);
  return value;
}

async function upload(file, max, label) {
  if (!(file instanceof File) || !file.size) return null;
  if (file.size > max) throw new BadRequest(`That ${label} is too large.`);
  return file.arrayBuffer();
}

function mealFields(body) {
  const thumb = body.thumb ?? null;
  if (thumb && (thumb.length > 300_000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(thumb))) throw new BadRequest("Invalid photo.");
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 50).map((i) => ({
    name: text(i?.name, 100),
    portion: text(i?.portion, 100),
    calories: number(i?.calories, 0, 20000, "Calories"),
    protein: number(i?.protein, 0, 2000, "Protein"),
    carbs: number(i?.carbs, 0, 2000, "Carbs"),
    fat: number(i?.fat, 0, 2000, "Fat"),
  }));
  return [
    date(body.date),
    text(body.name, 100) || "Meal",
    number(body.calories, 0, 20000, "Calories"),
    number(body.protein, 0, 2000, "Protein"),
    number(body.carbs, 0, 2000, "Carbs"),
    number(body.fat, 0, 2000, "Fat"),
    JSON.stringify(items),
    text(body.note, 2000),
    thumb,
  ];
}

const mealOut = (row) => ({ ...row, items: JSON.parse(row.items) });

// --- Routes ---

async function login(request, env, body) {
  const code = text(body.code, 100).toLowerCase().replace(/[^a-z0-9]/g, "");
  const user = code && (await env.DB.prepare("SELECT id FROM users WHERE code_hash = ?").bind(await sha256(code)).first());
  if (!user) return json({ error: "That code isn't right. Check it and try again." }, 401);

  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(
      await sha256(token),
      user.id,
      Date.now() + SESSION_DAYS * DAY_MS
    ),
  ]);
  return json({ ok: true }, 200, { "set-cookie": cookie(request, token, SESSION_DAYS * 86_400) });
}

async function logout(request, env) {
  const token = sessionToken(request);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "set-cookie": cookie(request, "", 0) });
}

async function overview(env, user) {
  const [weights, days] = await env.DB.batch([
    env.DB.prepare("SELECT date, kg FROM weights WHERE user_id = ? ORDER BY date").bind(user.id),
    env.DB.prepare(
      `SELECT date, COUNT(*) AS meals, SUM(calories) AS calories, SUM(protein) AS protein, SUM(carbs) AS carbs, SUM(fat) AS fat
       FROM meals WHERE user_id = ? GROUP BY date ORDER BY date DESC`
    ).bind(user.id),
  ]);
  return json({
    name: user.name,
    profile: user.profile ? JSON.parse(user.profile) : null,
    weights: weights.results,
    days: days.results,
  });
}

async function saveProfile(env, user, body) {
  const profile = {
    units: choice(body.units, ["us", "metric"], "unit"),
    sex: choice(body.sex, ["male", "female"], "sex"),
    birthYear: number(body.birthYear, 1900, new Date().getFullYear() - 13, "Birth year"),
    heightCm: number(body.heightCm, 100, 250, "Height (cm)"),
    goalKg: number(body.goalKg, 30, 350, "Goal weight (kg)"),
    activity: choice(body.activity, ["sitting", "feet", "physical"], "activity level"),
    workouts: number(body.workouts, 0, 14, "Workouts per week"),
    pace: choice(body.pace, ["slow", "steady", "fast"], "pace"),
  };
  const today = date(body.date);
  const kg = number(body.weightKg, 30, 350, "Weight (kg)");
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET profile = ? WHERE id = ?").bind(JSON.stringify(profile), user.id),
    weightStatement(env, user, today, kg),
  ]);
  return json({ ok: true });
}

const weightStatement = (env, user, day, kg) =>
  env.DB.prepare(
    "INSERT INTO weights (user_id, date, kg) VALUES (?, ?, ?) ON CONFLICT (user_id, date) DO UPDATE SET kg = excluded.kg"
  ).bind(user.id, day, kg);

async function handle(request, env) {
  const { pathname, searchParams } = new URL(request.url);
  const method = request.method;
  let body = {};

  // Together with SameSite=Strict cookies, this stops other websites acting as the user.
  if (method !== "GET" && request.headers.get("sec-fetch-site") === "cross-site") throw new BadRequest("Not allowed.");

  const isEstimate = method === "POST" && pathname === "/api/estimate";
  if (method !== "GET" && !isEstimate) {
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw new BadRequest("Expected JSON.");
    if (Number(request.headers.get("content-length")) > 1_000_000) throw new BadRequest("That's too large to send.");
    try {
      body = await request.json();
    } catch {
      throw new BadRequest("Invalid JSON.");
    }
    if (!body || typeof body !== "object") throw new BadRequest("Invalid JSON.");
  }

  const route = `${method} ${pathname}`;
  if (route === "POST /api/login") return login(request, env, body);
  if (route === "POST /api/logout") return logout(request, env);

  const user = await currentUser(request, env);
  if (!user) return json({ error: "Please log in." }, 401);

  switch (route) {
    case "GET /api/overview":
      return overview(env, user);

    case "PUT /api/profile":
      return saveProfile(env, user, body);

    case "PUT /api/weight":
      await weightStatement(env, user, date(body.date), number(body.kg, 30, 350, "Weight (kg)")).run();
      return json({ ok: true });

    case "POST /api/estimate": {
      // Files arrive as form data, not JSON: parsing megabytes of JSON would
      // use up the free plan's 10 ms of processing time per request.
      if (Number(request.headers.get("content-length")) > 5_000_000) throw new BadRequest("That's too large to send.");
      const form = await request.formData().catch(() => {
        throw new BadRequest("Invalid form data.");
      });
      const input = {
        image: await upload(form.get("image"), 2_000_000, "photo"),
        audio: await upload(form.get("audio"), 2_000_000, "voice note"),
        text: text(form.get("text"), 2000),
      };
      if (!input.image && !input.audio && !input.text) throw new BadRequest("Add a photo, a voice note or a description first.");
      return json(await estimate(env, input));
    }

    case "GET /api/meals": {
      const { results } = await env.DB.prepare(
        "SELECT id, date, created_at, name, calories, protein, carbs, fat, items, note, thumb FROM meals WHERE user_id = ? AND date = ? ORDER BY created_at"
      )
        .bind(user.id, date(searchParams.get("date")))
        .all();
      return json(results.map(mealOut));
    }

    case "POST /api/meals": {
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO meals (id, user_id, created_at, date, name, calories, protein, carbs, fat, items, note, thumb) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
        .bind(id, user.id, Date.now(), ...mealFields(body))
        .run();
      return json({ id }, 201);
    }
  }

  const id = /^\/api\/meals\/([\w-]+)$/.exec(pathname)?.[1];
  if (id && (method === "PUT" || method === "DELETE")) {
    const result =
      method === "PUT"
        ? await env.DB.prepare(
            "UPDATE meals SET date = ?, name = ?, calories = ?, protein = ?, carbs = ?, fat = ?, items = ?, note = ?, thumb = ? WHERE id = ? AND user_id = ?"
          )
            .bind(...mealFields(body), id, user.id)
            .run()
        : await env.DB.prepare("DELETE FROM meals WHERE id = ? AND user_id = ?").bind(id, user.id).run();
    return result.meta.changes ? json({ ok: true }) : json({ error: "That meal no longer exists." }, 404);
  }
  return json({ error: "Not found." }, 404);
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (e) {
      if (e instanceof BadRequest) return json({ error: e.message }, 400);
      if (e instanceof EstimateError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Something went wrong on the server. Try again." }, 500);
    }
  },
};
