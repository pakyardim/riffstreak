// Gitar Tonu UI: talks to the local app server (src/app.ts).
const $ = (s) => document.querySelector(s);
const api = async (path, opts = {}) => {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, ...opts });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};
const toast = (text) => {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2200);
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Minimal markdown: **bold**, `code`, line breaks are kept by CSS.
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");

let state = null;
let sessionId = null;
let busy = false;

// ---------- tabs ----------
document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === "settings") runChecks();
  }),
);

// ---------- state ----------
async function load() {
  state = await api("/api/state");
  renderRig();
  renderLibrary();
  renderConfig();
}

const guitarById = (id) => state.guitars.find((g) => g.id === id);
const tuningsFor = (g) => state.tunings.filter((t) => t.notes.length === g.strings);

function renderRig(keepTuning) {
  const gSel = $("#guitar");
  const current = gSel.value || state.selected.guitar;
  gSel.innerHTML = state.guitars.map((g) => `<option value="${esc(g.id)}">${esc(g.name)} · ${g.strings} tel</option>`).join("");
  gSel.value = guitarById(current) ? current : state.guitars[0]?.id;
  const g = guitarById(gSel.value);
  const tSel = $("#tuning");
  const options = tuningsFor(g);
  const want = keepTuning ?? (gSel.value === state.selected.guitar ? state.selected.tuning : g.default_tuning);
  tSel.innerHTML = options.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} — ${esc(t.notes.join(" "))}</option>`).join("");
  tSel.value = options.some((t) => t.id === want) ? want : options.some((t) => t.id === g.default_tuning) ? g.default_tuning : options[0]?.id;
  $("#rig-info").textContent = [g.pickups, g.pickup_type === "active" ? "aktif manyetik" : "pasif manyetik", g.controls].filter(Boolean).join(" · ");
}
$("#guitar").addEventListener("change", () => renderRig(null));

// ---------- chat ----------
const log = $("#log");
function add(cls, html) {
  $("#empty")?.remove();
  const el = document.createElement("div");
  el.className = cls;
  el.innerHTML = html;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}
const STEP = {
  list_guitars: () => "Gitar ve akort bilgisi okunuyor",
  describe_gojira: () => "Gojira X ayarlarına bakılıyor",
  list_plugins: () => "Logic pluginleri taranıyor",
  describe_plugin: (i) => `${i?.name ?? "Plugin"} inceleniyor`,
  build_tone: (i) => `Ton yazılıyor: ${(i?.chain ?? []).map((s) => s.plugin.replace("Archetype ", "")).join(" → ")}`,
};

async function send(text) {
  if (busy || !text.trim()) return;
  busy = true;
  $("#send").disabled = true;
  add("msg user", esc(text));
  log.classList.add("working");
  const thinking = add("step", "Claude düşünüyor");
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: text, guitarId: $("#guitar").value, tuningId: $("#tuning").value, sessionId }),
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (chunk.startsWith("data: ")) onEvent(JSON.parse(chunk.slice(6)), thinking);
      }
    }
  } catch (err) {
    add("msg error", esc(err.message));
  } finally {
    busy = false;
    $("#send").disabled = false;
    log.classList.remove("working");
    thinking.remove();
  }
}

function onEvent(e, thinking) {
  if (e.kind === "session") sessionId = e.sessionId;
  if (e.kind === "text") add("msg claude", md(e.text));
  if (e.kind === "tool" && STEP[e.name]) add("step", esc(STEP[e.name](e.input)));
  if (e.kind === "tool_error") add("step", `Hata: ${esc(e.text)}`);
  if (e.kind === "tone") {
    const name = e.path.split("/").pop().replace(/\.cst$/, "");
    const card = add(
      "tone-card",
      `<div><strong>${esc(name)}</strong><span class="meta">${esc((e.chain ?? []).join(" → "))} · transpose ${e.transpose > 0 ? "+" : ""}${e.transpose} st</span></div>
       <button class="ghost">Finder'da göster</button>`,
    );
    card.querySelector("button").addEventListener("click", () => api("/api/reveal", { method: "POST", body: JSON.stringify({ path: e.path }) }));
  }
  if (e.kind === "done") {
    sessionId = e.sessionId ?? sessionId;
    if (e.error) add("msg error", esc(e.error));
  }
  if (e.kind === "error") add("msg error", esc(e.text));
  log.appendChild(thinking);
  log.scrollTop = log.scrollHeight;
}

$("#composer").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = $("#message").value;
  $("#message").value = "";
  autosize();
  send(text);
});
$("#message").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    $("#composer").requestSubmit();
  }
});
const autosize = () => {
  const t = $("#message");
  t.style.height = "auto";
  t.style.height = `${t.scrollHeight}px`;
};
$("#message").addEventListener("input", autosize);
$("#new-chat").addEventListener("click", () => {
  sessionId = null;
  log.innerHTML = "";
  add("empty", "<h2>Yeni ton</h2><p>Şarkıyı yaz.</p>").id = "empty";
  $("#message").focus();
});
document.querySelectorAll(".chip").forEach((c) =>
  c.addEventListener("click", () => {
    const t = $("#message");
    t.value = (t.value.trim() ? `${t.value.trim()}, ` : "") + c.textContent.toLowerCase();
    t.focus();
  }),
);

// ---------- library ----------
function renderLibrary() {
  $("#guitar-list").innerHTML = state.guitars
    .map(
      (g) => `<li><div>${esc(g.name)}${g.custom ? '<span class="tag">senin</span>' : ""}
        <small>${g.strings} tel · ${esc(g.pickups || "")} · ${g.pickup_type === "active" ? "aktif" : "pasif"}</small></div>
        <div class="btns"><button class="ghost" data-edit="${esc(g.id)}">Düzenle</button>${g.custom ? `<button class="ghost" data-del-guitar="${esc(g.id)}">Sil</button>` : ""}</div></li>`,
    )
    .join("");
  $("#tuning-list").innerHTML = state.tunings
    .map(
      (t) => `<li><div>${esc(t.name)}${t.custom ? '<span class="tag">senin</span>' : ""}<small>${esc(t.notes.join(" "))}</small></div>
        ${t.custom ? `<div class="btns"><button class="ghost" data-del-tuning="${esc(t.id)}">Sil</button></div>` : ""}</li>`,
    )
    .join("");
  fillTuningOptions();
}
function fillTuningOptions() {
  const f = $("#guitar-form");
  const n = Number(f.strings.value) || 6;
  const prev = f.default_tuning.value;
  const opts = state.tunings.filter((t) => t.notes.length === n);
  f.default_tuning.innerHTML = opts.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("") || '<option value="">Bu tel sayısı için akort yok, önce ekle</option>';
  if (opts.some((t) => t.id === prev)) f.default_tuning.value = prev;
}
$("#guitar-form").strings.addEventListener("input", fillTuningOptions);

$("#guitar-list").addEventListener("click", async (ev) => {
  const edit = ev.target.dataset.edit;
  const del = ev.target.dataset.delGuitar;
  if (edit) {
    const g = guitarById(edit);
    const f = $("#guitar-form");
    for (const k of ["id", "name", "strings", "pickups", "controls", "notes", "pickup_type"]) f[k].value = g[k] ?? "";
    fillTuningOptions();
    f.default_tuning.value = g.default_tuning;
    f.name.focus();
  }
  if (del && confirm("Bu gitar silinsin mi?")) {
    state = await api(`/api/guitars/${encodeURIComponent(del)}`, { method: "DELETE" });
    renderLibrary();
    renderRig();
  }
});
$("#tuning-list").addEventListener("click", async (ev) => {
  const del = ev.target.dataset.delTuning;
  if (del && confirm("Bu akort silinsin mi?")) {
    state = await api(`/api/tunings/${encodeURIComponent(del)}`, { method: "DELETE" });
    renderLibrary();
    renderRig();
  }
});
$("#guitar-form").addEventListener("reset", () => setTimeout(fillTuningOptions));
$("#guitar-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const data = Object.fromEntries(new FormData(f));
  data.strings = Number(data.strings);
  try {
    await api("/api/guitars", { method: "POST", body: JSON.stringify(data) });
    f.reset();
    await load();
    toast("Gitar kaydedildi");
  } catch (err) {
    toast(err.message);
  }
});
$("#tuning-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const notes = f.notes.value.trim().split(/[\s,]+/).filter(Boolean);
  try {
    await api("/api/tunings", { method: "POST", body: JSON.stringify({ name: f.name.value, notes }) });
    f.reset();
    await load();
    toast("Akort kaydedildi");
  } catch (err) {
    toast(err.message);
  }
});

// ---------- settings ----------
function renderConfig() {
  const f = $("#config-form");
  for (const k of ["claudePath", "model", "trackDir", "logicApp", "port"]) f[k].value = state.config[k] ?? "";
  $("#data-dir").textContent = `Senin gitarların, akortların ve ayarların şurada: ${state.dataDir}`;
}
$("#config-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const data = Object.fromEntries(new FormData(ev.target));
  data.port = Number(data.port);
  state = await api("/api/config", { method: "POST", body: JSON.stringify(data) });
  renderConfig();
  toast("Kaydedildi. Port değiştiyse uygulamayı yeniden aç.");
  runChecks();
});
async function runChecks() {
  $("#checks").innerHTML = "<li>Kontrol ediliyor…</li>";
  const checks = await api("/api/checks");
  $("#checks").innerHTML = checks
    .map((c) => `<li><span class="${c.ok ? "ok" : "bad"}">${c.ok ? "✓" : "✗"}</span><span>${esc(c.name)}</span><small>${esc(c.detail)}</small></li>`)
    .join("");
}
$("#recheck").addEventListener("click", runChecks);

// Light theme follows the system unless the page is dark-only.
if (matchMedia("(prefers-color-scheme: light)").matches) document.documentElement.dataset.theme = "light";

load().catch((err) => add("msg error", `Uygulama sunucusuna bağlanılamadı: ${esc(err.message)}`));
