import { directionOf, makePlan, rateFor } from "./plan.js";
import { dataUrlToBlob, readPhoto, startRecording } from "./media.js";

const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");
const sheet = $("#sheet");
const MAX_RECORDING_S = 30;
const KG_PER_LB = 0.45359237;

const state = { tab: "day", date: today(), overview: null, meals: [] };

// --- Helpers ---

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n) => Math.round(n).toLocaleString("en-US");
function isoDate(d) {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}
function today() {
  return isoDate(new Date());
}
function shiftDate(date, days) {
  const d = new Date(`${date}T12:00`);
  d.setDate(d.getDate() + days);
  return isoDate(d);
}
function dateLabel(date) {
  if (date === today()) return "Today";
  if (date === shiftDate(today(), -1)) return "Yesterday";
  const d = new Date(`${date}T12:00`);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year });
}
const isUs = () => state.overview?.profile?.units !== "metric";
const weightText = (kg) => (isUs() ? `${(kg / KG_PER_LB).toFixed(1)} lb` : `${kg.toFixed(1)} kg`);
const latestKg = () => state.overview?.weights.at(-1)?.kg;
function currentPlan() {
  const { profile } = state.overview;
  return profile && latestKg() ? makePlan(profile, latestKg()) : null;
}

const OFFLINE = "You're offline. Connect to the internet and try again.";

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: body && !(body instanceof FormData) ? { "content-type": "application/json" } : {},
      body: body instanceof FormData ? body : body && JSON.stringify(body),
    });
  } catch {
    if (method === "GET") {
      const saved = await window.caches?.match(`/api/${path}`, { cacheName: "data" });
      if (saved) {
        showBanner("Offline. Showing the last saved copy.");
        return saved.json();
      }
    }
    throw new Error(OFFLINE);
  }
  if (res.ok) {
    showBanner("");
    // Keep a copy on the phone so past days can be read offline.
    if (method === "GET" && window.caches) {
      const copy = res.clone();
      caches.open("data").then((c) => c.put(`/api/${path}`, copy)).catch(() => {});
    }
    return res.json();
  }
  const { error } = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "login") {
    await clearSavedCopy();
    closeSheet();
    showLogin();
  }
  throw new Error(error ?? "Something went wrong. Try again.");
}

const clearSavedCopy = () => window.caches?.delete("data");

function showBanner(message) {
  $("#banner").textContent = message;
  $("#banner").hidden = !message;
}

// Runs an action with its button disabled, and shows any error in `errorEl`.
async function busy(button, label, errorEl, action) {
  const original = button.innerHTML;
  button.disabled = true;
  button.textContent = label;
  errorEl.textContent = "";
  try {
    await action();
  } catch (e) {
    errorEl.textContent = e.message;
    errorEl.scrollIntoView({ block: "nearest" });
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
}

// --- Login ---

function showLogin() {
  $("#tabs").hidden = true;
  view.innerHTML = `
    <h1>Calories</h1>
    <form>
      <label>Login code
        <input name="code" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" required>
      </label>
      <p class="error" role="alert"></p>
      <button class="primary">Log in</button>
    </form>`;
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const code = e.target.code.value;
    busy($("button", e.target), "Logging in…", $(".error", e.target), async () => {
      await api("POST", "login", { code });
      await start();
    });
  };
}

// --- Navigation ---

async function start() {
  state.overview = await api("GET", "overview");
  $("#tabs").hidden = false;
  await openTab(state.overview.profile ? "day" : "goals");
}

async function openTab(tab, date = today()) {
  state.tab = tab;
  for (const b of document.querySelectorAll("#tabs button")) {
    b.toggleAttribute("aria-current", b.dataset.tab === tab);
  }
  if (tab === "day") return openDay(date);
  if (tab === "history") renderHistory();
  if (tab === "goals") renderGoals();
  scrollTo(0, 0);
}

let dayRequest = 0;
async function openDay(date) {
  const request = ++dayRequest;
  state.date = date;
  let meals;
  try {
    meals = await api("GET", `meals?date=${date}`);
  } catch (e) {
    if (request === dayRequest && state.tab === "day" && !$("#tabs").hidden) renderDay(e.message);
    return;
  }
  if (request !== dayRequest || state.tab !== "day") return;
  state.meals = meals;
  renderDay();
}

async function reload() {
  state.overview = await api("GET", "overview");
  await openTab(state.tab, state.date);
}

// --- Day ---

const track = (value, max, color) =>
  `<div class="track" ${color ? `style="--c:var(--${color})"` : ""}><i style="width:${max > 0 ? Math.min(100, (value / max) * 100) : 0}%"></i></div>`;

function renderDay(error) {
  const plan = currentPlan();
  const meals = error ? [] : state.meals;
  const sum = (k) => meals.reduce((t, m) => t + m[k], 0);
  const eaten = sum("calories");
  const left = plan ? plan.calories - Math.round(eaten) : 0;

  view.innerHTML = `
    <div class="daybar">
      <button data-shift="-1" aria-label="Previous day">‹</button>
      <h1>${dateLabel(state.date)}</h1>
      <button data-shift="1" aria-label="Next day" ${state.date >= today() ? "disabled" : ""}>›</button>
    </div>
    ${error ? `<p class="card">${esc(error)}</p>` : `
    <section class="card num">
      ${plan
        ? `<div class="hero">${fmt(Math.abs(left))} <small>calories ${left < 0 ? "over" : "left"}</small></div>
           <p class="muted">${fmt(eaten)} eaten of ${fmt(plan.calories)}</p>
           ${track(eaten, plan.calories)}`
        : `<div class="hero">${fmt(eaten)} <small>calories eaten</small></div>
           <p class="muted">Fill in Goals to see how much to eat each day.</p>`}
      <div class="macros">
        ${["protein", "carbs", "fat"].map((k) => `
          <div>${k[0].toUpperCase() + k.slice(1)}
            <b>${fmt(sum(k))}${plan ? ` <span>/ ${plan[k]} g</span>` : " g"}</b>
            ${plan ? track(sum(k), plan[k], k) : ""}
          </div>`).join("")}
      </div>
    </section>
    <h2>Meals</h2>
    ${meals.length
      ? `<ul class="rows">${meals.map((m) => `
          <li><button class="row" data-meal="${esc(m.id)}">
            ${m.thumb ? `<img src="${esc(m.thumb)}" alt="">` : ""}
            <div><strong>${esc(m.name)}</strong>
              <span class="muted num">P ${fmt(m.protein)} · C ${fmt(m.carbs)} · F ${fmt(m.fat)} g</span></div>
            <span class="num">${fmt(m.calories)}</span>
          </button></li>`).join("")}</ul>`
      : `<p class="empty">No meals logged ${state.date === today() ? "yet today" : "this day"}.</p>`}
    <div class="addbar"><button class="primary" id="add">Add meal</button></div>`}`;

  for (const b of view.querySelectorAll("[data-shift]")) b.onclick = () => openDay(shiftDate(state.date, Number(b.dataset.shift)));
  for (const b of view.querySelectorAll("[data-meal]")) b.onclick = () => openMeal(state.meals.find((m) => m.id === b.dataset.meal));
  if ($("#add")) $("#add").onclick = () => openMeal();
}

// --- Add or edit a meal ---

// Cleans up right away: the dialog's own "close" event can arrive after the sheet has been opened again.
let cleanUpSheet;
function closeSheet() {
  cleanUpSheet?.();
  cleanUpSheet = null;
  sheet.close();
  sheet.innerHTML = "";
}
sheet.addEventListener("cancel", (e) => {
  if (e.target !== sheet) return; // file inputs send "cancel" too
  e.preventDefault();
  closeSheet();
});

function openMeal(meal) {
  const date = state.date;
  const draft = {
    photo: null, // full-size version, only kept until the meal is saved
    thumb: meal?.thumb ?? null,
    audio: null,
    result: meal ? { ...meal, items: [...meal.items] } : null,
  };
  let stopRecording = null;
  let timer;
  let open = true;

  sheet.innerHTML = `
    <div class="sheetbar"><h1>${meal ? "Edit meal" : "Add meal"}</h1><button class="link" id="cancel">Cancel</button></div>
    <div class="sheetbody">
      <label class="photo"><span></span><input type="file" accept="image/*" aria-label="Meal photo"></label>
      <label>Details (optional)
        <textarea id="note" maxlength="2000" placeholder="Cooked in 1 tbsp olive oil, ate about half">${esc(meal?.note ?? "")}</textarea>
      </label>
      <div class="voice"></div>
      <p class="error" id="error" role="alert"></p>
      <button class="primary" id="estimate"></button>
      <div id="result"></div>
      ${meal ? `<button class="link danger" id="delete">Delete meal</button>` : `<button class="link" id="manual">Enter the numbers myself</button>`}
    </div>`;
  const error = $("#error", sheet);
  const estimateButton = $("#estimate", sheet);
  const note = $("#note", sheet);

  function renderPhoto() {
    const box = $(".photo", sheet);
    box.classList.toggle("filled", Boolean(draft.thumb));
    $("span", box).outerHTML = draft.thumb
      ? `<span style="display:contents"><img src="${esc(draft.photo ?? draft.thumb)}" alt="Your meal"><em>Change photo</em></span>`
      : `<span>Take or choose a photo</span>`;
  }

  function renderVoice() {
    const box = $(".voice", sheet);
    if (draft.audio) {
      box.innerHTML = `<div class="voicenote"><span>Voice note added (${draft.audio.seconds}s)</span><button class="link">Remove</button></div>`;
      $("button", box).onclick = () => {
        draft.audio = null;
        renderVoice();
      };
      return;
    }
    box.innerHTML = `<button class="secondary">Record a voice note</button>`;
    $("button", box).onclick = record;
  }

  async function record() {
    const button = $(".voice button", sheet);
    error.textContent = "";
    button.disabled = true;
    let stop;
    try {
      stop = await startRecording();
    } catch (e) {
      error.textContent = e.message;
      renderVoice();
      return;
    }
    if (!open) return void stop().catch(() => {}); // closed while the permission prompt was up
    let seconds = 0;
    const label = () => (button.textContent = `Stop recording (${seconds}s)`);
    button.disabled = false;
    button.classList.add("recording");
    estimateButton.disabled = true;
    label();
    stopRecording = async () => {
      stopRecording = null;
      clearInterval(timer);
      button.disabled = true;
      try {
        draft.audio = await stop();
      } catch (e) {
        error.textContent = e.message;
      }
      estimateButton.disabled = false;
      renderVoice();
    };
    button.onclick = () => stopRecording?.();
    timer = setInterval(() => {
      seconds++;
      if (seconds >= MAX_RECORDING_S) stopRecording?.();
      else label();
    }, 1000);
  }

  function renderResult() {
    const r = draft.result;
    estimateButton.className = r ? "secondary" : "primary";
    estimateButton.textContent = r ? "Estimate again with these details" : "Estimate calories";
    if ($("#manual", sheet)) $("#manual", sheet).hidden = Boolean(r);
    if (!r) return;
    $("#result", sheet).innerHTML = `
      <form>
        ${r.tip ? `<p class="tip">To improve this, add to the details: ${esc(r.tip)}</p>` : ""}
        <label>Meal name<input name="name" maxlength="100" required value="${esc(r.name)}"></label>
        ${r.items.length ? `<ul class="rows">${r.items.map((i, n) => `
          <li class="row"><div><strong>${esc(i.name)}</strong><span class="muted">${esc(i.portion)}</span></div>
            <span class="num">${fmt(i.calories)}</span>
            <button type="button" data-remove="${n}" aria-label="Remove ${esc(i.name)}">×</button></li>`).join("")}</ul>` : ""}
        <div class="four">
          ${[["calories", "Calories", 20000], ["protein", "Protein g", 2000], ["carbs", "Carbs g", 2000], ["fat", "Fat g", 2000]].map(([k, label, max]) => `
            <label>${label}<input name="${k}" type="number" inputmode="decimal" min="0" max="${max}" step="any" required value="${r[k] === "" ? "" : Math.round(r[k])}"></label>`).join("")}
        </div>
        <p class="error" role="alert"></p>
        <button class="primary">Save meal</button>
      </form>`;
    const form = $("#result form", sheet);
    // Keep typed values, so removing an item doesn't undo them.
    const readForm = () => {
      r.name = form.name.value;
      for (const k of ["calories", "protein", "carbs", "fat"]) r[k] = form[k].value === "" ? "" : Number(form[k].value);
    };
    form.oninput = readForm;
    for (const b of form.querySelectorAll("[data-remove]")) {
      b.onclick = () => {
        const [item] = r.items.splice(Number(b.dataset.remove), 1);
        for (const k of ["calories", "protein", "carbs", "fat"]) r[k] = Math.max(0, r[k] - item[k]);
        renderResult();
      };
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      readForm();
      const { name, calories, protein, carbs, fat, items } = r;
      const body = { date: meal?.date ?? date, name, calories, protein, carbs, fat, items, note: note.value, thumb: draft.thumb };
      busy($(".primary", form), "Saving…", $(".error", form), async () => {
        await (meal ? api("PUT", `meals/${meal.id}`, body) : api("POST", "meals", body));
        closeSheet();
        await reload();
      });
    };
  }

  $(".photo input", sheet).onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    error.textContent = "";
    try {
      const { full, thumb } = await readPhoto(file);
      draft.photo = full;
      draft.thumb = thumb;
      renderPhoto();
    } catch (err) {
      error.textContent = err.message;
    }
  };

  estimateButton.onclick = async () => {
    if (!draft.thumb && !draft.audio && !note.value.trim()) {
      error.textContent = "Add a photo, a voice note or a description first.";
      return;
    }
    const { audio } = draft;
    await busy(estimateButton, "Estimating…", error, async () => {
      const form = new FormData();
      form.set("text", note.value);
      if (draft.thumb) form.set("image", dataUrlToBlob(draft.photo ?? draft.thumb), "meal.jpg");
      if (audio) form.set("audio", audio.blob, "note.wav");
      const result = await api("POST", "estimate", form);
      if (!open) return;
      if (audio && result.transcript) {
        // Turn the voice note into text, so it can be corrected and is kept with the meal.
        note.value = [note.value.trim(), result.transcript].filter(Boolean).join("\n");
        if (draft.audio === audio) draft.audio = null;
        renderVoice();
      }
      if (!result.isFood) throw new Error("No food was found. Try a clearer photo, or describe the meal.");
      draft.result = result;
    });
    if (!open) return;
    renderResult();
    if (draft.result && !error.textContent) $("#result", sheet).scrollIntoView({ behavior: "smooth" });
  };

  if ($("#manual", sheet)) {
    $("#manual", sheet).onclick = () => {
      draft.result = { name: "", items: [], calories: "", protein: "", carbs: "", fat: "" };
      renderResult();
      $("#result input", sheet).focus();
    };
  }
  if (meal) {
    $("#delete", sheet).onclick = (e) => {
      if (!confirm(`Delete "${meal.name}"?`)) return;
      busy(e.target, "Deleting…", error, async () => {
        await api("DELETE", `meals/${meal.id}`, {});
        closeSheet();
        await reload();
      });
    };
  }
  $("#cancel", sheet).onclick = closeSheet;
  cleanUpSheet = () => {
    open = false;
    stopRecording?.();
  };

  renderPhoto();
  renderVoice();
  renderResult();
  sheet.showModal();
  sheet.scrollTop = 0;
}

// --- History ---

function renderHistory() {
  const { days } = state.overview;
  const plan = currentPlan();
  const lastWeek = days.filter((d) => d.date < today() && d.date >= shiftDate(today(), -7));
  const average = lastWeek.reduce((t, d) => t + d.calories, 0) / lastWeek.length;
  view.innerHTML = `
    <h1>History</h1>
    ${lastWeek.length ? `<p>You averaged <strong class="num">${fmt(average)}</strong> calories on the ${lastWeek.length === 1 ? "one day" : `${lastWeek.length} days`} you logged in the past week.</p>` : ""}
    ${days.length
      ? `${plan ? `<p class="muted">Bars compare each day with your current target of ${fmt(plan.calories)}.</p>` : ""}
        <ul class="rows">${days.map((d) => `
          <li><button class="row" data-date="${d.date}"><div>
            <strong>${dateLabel(d.date)}</strong>
            <span class="muted num">P ${fmt(d.protein)} · C ${fmt(d.carbs)} · F ${fmt(d.fat)} g</span>
            ${plan ? track(d.calories, plan.calories) : ""}
          </div><span class="num">${fmt(d.calories)}</span></button></li>`).join("")}</ul>`
      : `<p class="empty">Days you log will show up here.</p>`}`;
  for (const b of view.querySelectorAll("[data-date]")) b.onclick = () => openTab("day", b.dataset.date);
}

// --- Goals ---

function planCard(plan) {
  const weekly = weightText(plan.weeklyKg);
  const summary = {
    maintain: "This keeps you at your current weight.",
    lose: `About ${fmt(plan.maintenance - plan.calories)} below the ${fmt(plan.maintenance)} you burn, to lose around ${weekly} a week.`,
    gain: `About ${fmt(plan.calories - plan.maintenance)} above the ${fmt(plan.maintenance)} you burn, to gain around ${weekly} a week.`,
  }[plan.direction];
  const goalDate = plan.weeks && new Date(`${shiftDate(today(), plan.weeks * 7)}T12:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  return `
    <section class="card num">
      <div class="hero">${fmt(plan.calories)} <small>calories a day</small></div>
      <p>${plan.protein} g protein · ${plan.carbs} g carbs · ${plan.fat} g fat</p>
      <p class="muted">${summary}${goalDate ? ` You'd reach your goal around ${goalDate}.` : ""}</p>
      ${plan.note ? `<p class="muted">${esc(plan.note)}</p>` : ""}
      <p class="muted" style="margin:0">This is an estimate. If your weight isn't moving as expected after 2–3 weeks, adjust from there.</p>
    </section>`;
}

const option = (value, label, selected) => `<option value="${value}" ${String(value) === String(selected) ? "selected" : ""}>${label}</option>`;
const trim = (n) => String(Number(n.toFixed(1)));

function renderGoals() {
  const { profile: p, weights, name } = state.overview;
  const plan = currentPlan();
  view.innerHTML = `
    <h1>Goals</h1>
    ${plan ? planCard(plan) : `<p>Fill this in to see how many calories to eat each day.</p>`}
    ${plan ? `
      <h2>Weight</h2>
      <form id="weigh">
        <div class="inline">
          <label>Today's weight (${isUs() ? "lb" : "kg"})<input name="weight" type="number" inputmode="decimal" step="any" required></label>
          <button class="secondary">Save</button>
        </div>
        <p class="error" role="alert"></p>
      </form>
      <details><summary class="muted" style="margin:12px 0">Past weigh-ins (${weights.length})</summary>
        <ul class="rows">${[...weights].reverse().map((w) => `<li class="row"><div>${dateLabel(w.date)}</div><span class="num">${weightText(w.kg)}</span></li>`).join("")}</ul>
      </details>` : ""}
    <h2>About you</h2>
    <form id="profile"></form>
    <p style="margin-top:28px" class="muted">Logged in as ${esc(name)}. <button class="link" id="logout">Log out</button></p>
    <p class="error" id="logout-error" role="alert"></p>`;

  if (plan) {
    $("#weigh").onsubmit = (e) => {
      e.preventDefault();
      const kg = Number(e.target.weight.value) * (isUs() ? KG_PER_LB : 1);
      busy($("button", e.target), "Saving…", $(".error", e.target), async () => {
        await api("PUT", "weight", { date: today(), kg });
        await reload();
      });
    };
  }
  $("#logout").onclick = (e) =>
    busy(e.target, "Logging out…", $("#logout-error"), async () => {
      await api("POST", "logout", {});
      await clearSavedCopy();
      showLogin();
    });

  renderProfileForm($("#profile"), {
    units: p?.units ?? "us",
    sex: p?.sex,
    birthYear: p?.birthYear ?? "",
    heightCm: p?.heightCm,
    weightKg: latestKg(),
    goalKg: p?.goalKg,
    activity: p?.activity ?? "sitting",
    workouts: p?.workouts ?? 3,
    pace: p?.pace ?? "steady",
  });
}

function renderProfileForm(form, v) {
  const us = v.units === "us";
  const unit = us ? "lb" : "kg";
  const shown = (kg) => (kg ? trim(us ? kg / KG_PER_LB : kg) : "");
  const inches = v.heightCm ? Math.round(v.heightCm / 2.54) : null;
  const number = (name, label, value, attrs = "") =>
    `<label>${label}<input name="${name}" type="number" inputmode="decimal" step="any" required value="${value}" ${attrs}></label>`;

  form.innerHTML = `
    <label>Units<select name="units">${option("us", "Pounds, feet and inches", v.units)}${option("metric", "Kilograms and centimetres", v.units)}</select></label>
    <div class="pair">
      <label>Sex<select name="sex" required><option value="">Choose</option>${option("male", "Male", v.sex)}${option("female", "Female", v.sex)}</select></label>
      ${number("birthYear", "Birth year", v.birthYear, `min="1900" max="${new Date().getFullYear() - 13}"`)}
    </div>
    ${us
      ? `<div class="pair">${number("feet", "Height (ft)", inches ? Math.floor(inches / 12) : "", 'min="3" max="8"')}${number("inches", "Height (in)", inches ? inches % 12 : "", 'min="0" max="11.9"')}</div>`
      : number("cm", "Height (cm)", v.heightCm ? trim(v.heightCm) : "", 'min="100" max="250"')}
    <div class="pair">
      ${number("weight", `Current weight (${unit})`, shown(v.weightKg))}
      ${number("goal", `Goal weight (${unit})`, shown(v.goalKg))}
    </div>
    <label>Typical day, not counting workouts<select name="activity">
      ${option("sitting", "Mostly sitting", v.activity)}${option("feet", "On my feet a lot", v.activity)}${option("physical", "Physical work", v.activity)}</select></label>
    <label>Workouts per week<select name="workouts">${[...Array(15).keys()].map((n) => option(n, n, v.workouts)).join("")}</select></label>
    <label id="pace"></label>
    <p class="error" role="alert"></p>
    <button class="primary">Save goals</button>`;

  const toKg = (input) => (input.value === "" ? undefined : Number(input.value) * (us ? KG_PER_LB : 1));
  const read = () => {
    // An untouched field keeps its exact stored value instead of the rounded one on screen.
    const kg = (input, original) => (input.value === shown(original) ? original : toKg(input));
    const heightCm = us
      ? form.feet.value && form.inches.value
        ? (Number(form.feet.value) * 12 + Number(form.inches.value)) * 2.54
        : undefined
      : Number(form.cm.value) || undefined;
    return {
      units: v.units,
      sex: form.sex.value,
      birthYear: form.birthYear.value === "" ? "" : Number(form.birthYear.value),
      heightCm,
      weightKg: kg(form.weight, v.weightKg),
      goalKg: kg(form.goal, v.goalKg),
      activity: form.activity.value,
      workouts: Number(form.workouts.value),
      pace: form.pace?.value ?? v.pace,
    };
  };

  function renderPace() {
    const now = read();
    const direction = now.weightKg && now.goalKg ? directionOf(now.weightKg, now.goalKg) : "lose";
    const label = (name, pace) => {
      const kg = rateFor(direction, pace);
      return `${name}, ${us ? `${(kg / KG_PER_LB).toFixed(1)} lb` : `${kg} kg`} a week`;
    };
    $("#pace").hidden = direction === "maintain";
    $("#pace").innerHTML = `Pace<select name="pace">
      ${option("slow", label("Slow", "slow"), now.pace)}${option("steady", label("Steady", "steady"), now.pace)}${option("fast", label("Fast", "fast"), now.pace)}</select>`;
  }
  renderPace();
  form.weight.onchange = form.goal.onchange = renderPace;
  form.units.onchange = () => renderProfileForm(form, { ...read(), units: form.units.value });

  form.onsubmit = (e) => {
    e.preventDefault();
    busy($(".primary", form), "Saving…", $(".error", form), async () => {
      await api("PUT", "profile", { ...read(), date: today() });
      await reload();
      scrollTo(0, 0);
    });
  };
}

// --- Start ---

for (const b of document.querySelectorAll("#tabs button")) b.onclick = () => openTab(b.dataset.tab);

// Coming back to the app on a new day should show the new day.
let lastSeen = today();
document.addEventListener("visibilitychange", () => {
  if (document.hidden || $("#tabs").hidden || lastSeen === today()) return;
  const wasToday = state.date === lastSeen;
  lastSeen = today();
  if (state.tab === "day" && wasToday && !sheet.open) openDay(today());
});

navigator.serviceWorker?.register("/sw.js").catch(() => {});
navigator.storage?.persist?.().catch(() => {});

start().catch((e) => {
  if (e.message !== "Please log in.") {
    view.innerHTML = `<h1>Calories</h1><p>${esc(e.message)}</p><button class="secondary">Try again</button>`;
    $("button", view).onclick = () => location.reload();
  }
});
