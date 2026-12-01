// ============================================================
//  Meal Planner — all the behavior lives here.
//  Everything we choose is saved in this phone's browser
//  (localStorage), so it's still there next visit.
// ============================================================

const SAVE_KEY = "mealPlanner.v1";
const TARGET_NIGHTS = 4; // about 4 dinners a week
const MAX_NIGHTS = 5;

// ---------- Saved state ----------
let state = load();

function load() {
  const blank = {
    plan: [],          // meal ids for this week
    planWeek: null,    // which week the plan is for (date of that week's Wednesday)
    lastWeek: [],      // last week's meal ids (so we don't repeat them)
    loved: {},         // { mealId: true }
    custom: [],        // recipes we added ourselves
    crossedOff: {},    // grocery items already handled
  };
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY));
    return saved ? { ...blank, ...saved } : blank;
  } catch (e) {
    return blank;
  }
}

function save() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(state));
  } catch (e) {
    /* private browsing etc. — the app still works, it just won't remember */
  }
}

// ---------- Helpers ----------
function allMeals() {
  return BUILT_IN_MEALS.concat(state.custom);
}

function findMeal(id) {
  return allMeals().find((m) => m.id === id);
}

// Shopping day is Wednesday, so a "week" starts on Wednesday.
function currentWeekKey() {
  const d = new Date();
  const daysSinceWed = (d.getDay() - 3 + 7) % 7;
  d.setDate(d.getDate() - daysSinceWed);
  return d.toISOString().slice(0, 10);
}

// How likely a meal is to be picked. Bigger number = more often.
function weightOf(meal) {
  const base = { favorite: 4, batch: 2, prep: 2, quick: 2, try: 1, special: 0 }[meal.type] ?? 1;
  return state.loved[meal.id] ? base + 3 : base;
}

// Pick one meal at random, using the weights above.
function weightedPick(meals) {
  const total = meals.reduce((sum, m) => sum + weightOf(m), 0);
  if (total <= 0) return null;
  let roll = Math.random() * total;
  for (const m of meals) {
    roll -= weightOf(m);
    if (roll <= 0) return m;
  }
  return meals[meals.length - 1];
}

function nightsIn(ids) {
  return ids.reduce((sum, id) => sum + (findMeal(id)?.nights || 1), 0);
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

// ---------- 1. Plan My Week ----------
function planMyWeek() {
  const week = currentWeekKey();
  // If the saved plan is from an earlier week, it becomes "last week".
  // (Re-planning within the same week keeps last week's list as-is.)
  if (state.planWeek && state.planWeek !== week && state.plan.length) {
    state.lastWeek = state.plan.slice();
  }

  let pool = allMeals().filter((m) => m.type !== "special" && !state.lastWeek.includes(m.id));
  // Not enough choices without last week's meals? Allow them back in.
  if (pool.length < 4) pool = allMeals().filter((m) => m.type !== "special");

  const picked = [];
  const nights = () => nightsIn(picked.map((m) => m.id));
  const remaining = () => pool.filter((m) => !picked.includes(m));
  const add = (m) => m && picked.push(m);

  // One big-batch (or prep-ahead) meal, one quick night, one favorite...
  add(weightedPick(remaining().filter((m) => m.type === "batch" || m.type === "prep")));
  add(weightedPick(remaining().filter((m) => m.type === "quick")));
  add(
    weightedPick(remaining().filter((m) => m.type === "favorite" && nights() + m.nights <= MAX_NIGHTS)) ||
      weightedPick(remaining().filter((m) => m.type === "favorite"))
  );
  // ...then top up until we have about 4 nights covered.
  while (nights() < TARGET_NIGHTS) {
    const options = remaining();
    if (!options.length) break;
    const fits = options.filter((m) => nights() + m.nights <= MAX_NIGHTS);
    add(weightedPick(fits.length ? fits : options));
  }

  state.plan = picked.map((m) => m.id);
  state.planWeek = week;
  state.crossedOff = {};
  save();
  render();
}

// ---------- 2. Grocery list ----------
function formatAmount(amt, unit) {
  if (amt == null) return "";
  const n = Math.round(amt * 100) / 100;
  const whole = Math.floor(n);
  const fraction = { 0.25: "¼", 0.5: "½", 0.75: "¾" }[Math.round((n - whole) * 100) / 100];
  const text = fraction ? (whole || "") + fraction : String(n); // 1.5 → "1½", 0.5 → "½"
  // "2 can" → "2 cans", "2 bunch" → "2 bunches" (but leave "lb", "oz", "carton (32 oz)" alone)
  if (unit && n > 1 && !/[()]|^(lb|oz|cups)$/.test(unit)) unit += /(ch|sh|x)$/.test(unit) ? "es" : "s";
  return text + (unit ? " " + unit : "");
}

// Combine every ingredient from the week's meals, merging duplicates.
function buildGroceryList() {
  const byStore = {};
  STORES.forEach((s) => (byStore[s] = {}));

  for (const id of state.plan) {
    const meal = findMeal(id);
    if (!meal) continue;
    for (const ing of meal.ingredients) {
      const store = STORES.includes(ing.store) ? ing.store : "Aldi";
      const key = ing.name.trim().toLowerCase();
      const item = (byStore[store][key] ||= { name: ing.name.trim(), amounts: {}, meals: [] });
      if (ing.amt != null) {
        item.amounts[ing.unit || ""] = (item.amounts[ing.unit || ""] || 0) + ing.amt;
      }
      if (!item.meals.includes(meal.name)) item.meals.push(meal.name);
    }
  }

  // Turn into sorted lists
  const result = {};
  for (const store of STORES) {
    result[store] = Object.entries(byStore[store])
      .map(([key, item]) => ({
        key: store + "|" + key,
        name: item.name,
        qty: Object.entries(item.amounts).map(([unit, amt]) => formatAmount(amt, unit)).join(" + "),
        meals: item.meals,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return result;
}

function groceryText() {
  const list = buildGroceryList();
  const lines = [];
  for (const store of STORES) {
    const items = list[store].filter((i) => !state.crossedOff[i.key]);
    if (!items.length) continue;
    lines.push(store === "Pantry" ? "PANTRY (check we have)" : store.toUpperCase());
    items.forEach((i) => lines.push(i.name + (i.qty ? " — " + i.qty : "")));
    lines.push("");
  }
  return lines.join("\n").trim();
}

async function copyList() {
  const text = groceryText();
  const btn = document.getElementById("copy-btn");
  if (!text) {
    flash(btn, "Nothing to copy");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    // Fallback for older browsers
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  flash(btn, "Copied! ✓");
}

function flash(btn, msg) {
  const original = btn.dataset.label || btn.textContent;
  btn.dataset.label = original;
  btn.textContent = msg;
  setTimeout(() => (btn.textContent = original), 1600);
}

// ---------- 3. Swap a meal ----------
let swappingIndex = null; // which slot we're swapping (null = adding a new one)

function openPicker(index) {
  swappingIndex = index;
  const dialog = document.getElementById("picker");
  const title = document.getElementById("picker-title");
  title.textContent = index == null ? "Add a dinner" : "Swap “" + findMeal(state.plan[index])?.name + "”";

  const options = allMeals().filter((m) => !state.plan.includes(m.id));
  const list = document.getElementById("picker-list");
  list.innerHTML = options
    .map(
      (m) => `
      <button class="pick-option" data-id="${m.id}">
        <span class="pick-name">${state.loved[m.id] ? "👍 " : ""}${escapeHtml(m.name)}</span>
        <span class="pick-meta">${TYPE_LABELS[m.type] || ""} · ${m.nights} night${m.nights > 1 ? "s" : ""}${
          state.lastWeek.includes(m.id) ? " · had last week" : ""
        }</span>
      </button>`
    )
    .join("");

  document.getElementById("picker-surprise").hidden = index == null;
  document.getElementById("picker-remove").hidden = index == null;
  dialog.showModal();
}

function choose(id) {
  if (swappingIndex == null) state.plan.push(id);
  else state.plan[swappingIndex] = id;
  if (!state.planWeek) state.planWeek = currentWeekKey();
  save();
  closePicker();
  render();
}

function surpriseSwap() {
  const current = findMeal(state.plan[swappingIndex]);
  const options = allMeals().filter(
    (m) => !state.plan.includes(m.id) && !state.lastWeek.includes(m.id) && m.type !== "special"
  );
  // Prefer something of the same kind (batch for batch, quick for quick)
  const sameKind = options.filter((m) => m.type === current?.type);
  const pick = weightedPick(sameKind.length ? sameKind : options) || options[0];
  if (pick) choose(pick.id);
}

function removeFromPlan() {
  state.plan.splice(swappingIndex, 1);
  save();
  closePicker();
  render();
}

function closePicker() {
  document.getElementById("picker").close();
}

// ---------- 4. Thumbs up ----------
function toggleLove(id) {
  if (state.loved[id]) delete state.loved[id];
  else state.loved[id] = true;
  save();
  render();
}

// ---------- 5. Add our own recipe ----------
function addRecipe(event) {
  event.preventDefault();
  const form = event.target;
  const name = form.name.value.trim();
  if (!name) return;

  const store = form.store.value;
  const ingredients = form.ingredients.value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ name: line, amt: null, unit: "", store }));

  state.custom.push({
    id: "custom-" + Date.now(),
    name,
    link: form.link.value.trim(),
    type: form.type.value,
    nights: Number(form.nights.value) || 1,
    cook: "",
    how: "",
    ingredients,
    custom: true,
  });
  save();
  form.reset();
  render();
  const btn = form.querySelector("button[type=submit]");
  flash(btn, "Added! ✓");
}

// Ask "are you sure?" by making the button need a second tap.
// (Pop-up confirm boxes don't work everywhere, so we do it in the page.)
function tapAgainToConfirm(btn, question) {
  const reset = () => {
    clearTimeout(btn._timer);
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.label;
    btn.classList.remove("armed");
  };
  if (btn.dataset.armed) {
    reset();
    return true;
  }
  btn.dataset.armed = "1";
  btn.dataset.label = btn.textContent;
  btn.textContent = question;
  btn.classList.add("armed");
  btn._timer = setTimeout(reset, 3000);
  return false;
}

function deleteRecipe(id, btn) {
  const meal = findMeal(id);
  if (!meal || !tapAgainToConfirm(btn, "Tap again to delete")) return;
  state.custom = state.custom.filter((m) => m.id !== id);
  state.plan = state.plan.filter((p) => p !== id);
  delete state.loved[id];
  save();
  render();
}

// ---------- Drawing the page ----------
function mealCard(meal, opts = {}) {
  const loved = !!state.loved[meal.id];
  const link = meal.link
    ? `<a class="recipe-link" href="${escapeHtml(meal.link)}" target="_blank" rel="noopener">Open recipe ↗</a>`
    : "";
  return `
    <article class="card">
      <div class="card-top">
        <div>
          <h3>${escapeHtml(meal.name)}</h3>
          <p class="meta">
            <span class="tag tag-${meal.type}">${TYPE_LABELS[meal.type] || ""}</span>
            ${meal.nights > 1 ? `<span class="tag">${meal.nights} nights</span>` : ""}
            ${meal.cook ? `<span class="cook">${escapeHtml(meal.cook)}</span>` : ""}
          </p>
        </div>
        <button class="love ${loved ? "on" : ""}" data-love="${meal.id}"
          aria-pressed="${loved}" aria-label="We loved this">👍</button>
      </div>
      ${meal.how ? `<details><summary>How to make it</summary><p>${escapeHtml(meal.how)}</p></details>` : ""}
      ${link}
      <div class="card-actions">${opts.actions || ""}</div>
    </article>`;
}

function render() {
  // --- This week's plan ---
  const planEl = document.getElementById("plan");
  const summary = document.getElementById("plan-summary");
  if (!state.plan.length) {
    planEl.innerHTML = `<p class="empty">Tap <strong>Plan My Week</strong> to pick this week's dinners.</p>`;
    summary.textContent = "";
  } else {
    planEl.innerHTML = state.plan
      .map((id, i) => {
        const meal = findMeal(id);
        if (!meal) return "";
        return mealCard(meal, { actions: `<button class="btn small" data-swap="${i}">Swap</button>` });
      })
      .join("");
    const n = nightsIn(state.plan);
    summary.textContent = `${state.plan.length} meals · covers about ${n} dinner${n === 1 ? "" : "s"}`;
  }
  document.getElementById("add-dinner").hidden = !state.plan.length;

  // --- Grocery list ---
  const groceryEl = document.getElementById("grocery");
  const list = buildGroceryList();
  const hasItems = STORES.some((s) => list[s].length);
  document.getElementById("copy-btn").hidden = !hasItems;
  groceryEl.innerHTML = hasItems
    ? STORES.filter((s) => list[s].length)
        .map(
          (store) => `
        <div class="store">
          <h3>${store === "Pantry" ? "Pantry <small>check we have it</small>" : store}</h3>
          <ul>
            ${list[store]
              .map(
                (item) => `
              <li>
                <label class="${state.crossedOff[item.key] ? "done" : ""}">
                  <input type="checkbox" data-item="${escapeHtml(item.key)}" ${state.crossedOff[item.key] ? "checked" : ""}>
                  <span class="item-name">${escapeHtml(item.name)}${item.qty ? ` <span class="qty">${escapeHtml(item.qty)}</span>` : ""}</span>
                  <span class="for">${escapeHtml(item.meals.join(", "))}</span>
                </label>
              </li>`
              )
              .join("")}
          </ul>
        </div>`
        )
        .join("")
    : `<p class="empty">Your grocery list shows up here once you plan the week.</p>`;

  // --- All meals ---
  const order = ["favorite", "batch", "quick", "prep", "try", "special"];
  const meals = allMeals().slice().sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  document.getElementById("all-meals").innerHTML = meals
    .map((meal) => {
      const inPlan = state.plan.includes(meal.id);
      const actions =
        (inPlan
          ? `<span class="in-plan">✓ In this week</span>`
          : `<button class="btn small" data-add="${meal.id}">Add to this week</button>`) +
        (meal.custom ? `<button class="btn small ghost" data-delete="${meal.id}">Delete</button>` : "");
      return mealCard(meal, { actions });
    })
    .join("");
}

// ---------- Wiring up buttons ----------
document.getElementById("plan-btn").addEventListener("click", (e) => {
  const alreadyPlanned = state.plan.length && state.planWeek === currentWeekKey();
  if (alreadyPlanned && !tapAgainToConfirm(e.currentTarget, "Tap again to replace this week's plan")) return;
  planMyWeek();
});
document.getElementById("add-dinner").addEventListener("click", () => openPicker(null));
document.getElementById("copy-btn").addEventListener("click", copyList);
document.getElementById("recipe-form").addEventListener("submit", addRecipe);
document.getElementById("picker-close").addEventListener("click", closePicker);
document.getElementById("picker-surprise").addEventListener("click", surpriseSwap);
document.getElementById("picker-remove").addEventListener("click", removeFromPlan);

// One click handler for buttons inside the lists (they get redrawn often)
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.love) toggleLove(t.dataset.love);
  else if (t.dataset.swap != null) openPicker(Number(t.dataset.swap));
  else if (t.dataset.add) {
    state.plan.push(t.dataset.add);
    if (!state.planWeek) state.planWeek = currentWeekKey();
    save();
    render();
  } else if (t.dataset.delete) deleteRecipe(t.dataset.delete, t);
  else if (t.classList.contains("pick-option")) choose(t.dataset.id);
});

// Crossing items off the grocery list
document.getElementById("grocery").addEventListener("change", (e) => {
  const key = e.target.dataset.item;
  if (!key) return;
  if (e.target.checked) state.crossedOff[key] = true;
  else delete state.crossedOff[key];
  save();
  e.target.closest("label").classList.toggle("done", e.target.checked);
});

render();
