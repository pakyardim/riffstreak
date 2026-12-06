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
    if (b.dataset.tab === "tones") loadTones();
    if (b.dataset.tab === "songs") loadSongs();
  }),
);
const showTab = (name) => document.querySelector(`nav button[data-tab="${name}"]`).click();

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
  guitar_settings: (i) => `Gitar ayarı kaydediliyor: ${i?.tone ?? ""}`,
  list_tones: () => "Kayıtlı tonlara bakılıyor",
  prepare_song: (i) => `Parça indiriliyor: ${i?.artist ?? ""} - ${i?.song ?? ""}`,
  list_songs: () => "Parça klasörlerine bakılıyor",
  compare_tone: () => "Referans ile senin kaydın karşılaştırılıyor",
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
  if (e.kind === "notes" && e.notes?.settings) {
    const card = add("tone-card notes-card", `<div><strong>Gitar ayarı kaydedildi</strong><span class="meta">${esc(settingsLine(e.notes.settings))}</span></div><button class="ghost">Tonlar'da aç</button>`);
    card.querySelector("button").addEventListener("click", () => openTone(e.notes.file));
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

// ---------- audio files dropped on the chat (Ton Karşılaştır) ----------
const AUDIO = /\.(wav|aif|aiff|mp3|m4a|flac|caf)$/i;
async function uploadFile(file) {
  const res = await fetch("/api/upload", { method: "POST", headers: { "x-filename": encodeURIComponent(file.name) }, body: file });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data.path;
}
const tabTone = $("#tab-tone");
tabTone.addEventListener("dragover", (ev) => {
  ev.preventDefault();
  tabTone.classList.add("dropping");
});
tabTone.addEventListener("dragleave", (ev) => {
  if (!tabTone.contains(ev.relatedTarget)) tabTone.classList.remove("dropping");
});
tabTone.addEventListener("drop", async (ev) => {
  ev.preventDefault();
  tabTone.classList.remove("dropping");
  const files = [...ev.dataTransfer.files].filter((f) => AUDIO.test(f.name));
  if (!files.length) return toast("Ses dosyası bırak (wav, aif, mp3, m4a)");
  const t = $("#message");
  const lines = [];
  for (const f of files) {
    try {
      toast(`${f.name} yükleniyor…`);
      lines.push(`${f.name}: ${await uploadFile(f)}`);
    } catch (err) {
      toast(err.message);
    }
  }
  if (!lines.length) return;
  const hint = files.length >= 2 ? "Bu iki kaydı karşılaştır (ilki referans gitar, ikincisi benim tonumla kaydım) ve tonu düzelt:" : "Dosya:";
  t.value = `${t.value.trim() ? t.value.trim() + "\n" : ""}${hint}\n${lines.join("\n")}`;
  autosize();
  t.focus();
});

// ---------- tones ----------
let tones = [];
let selectedTone = null;
const toneTitle = (t) => t.file.replace(/\.cst$/, "");
const settingsLine = (s) =>
  [s?.pickup && `Manyetik: ${s.pickup}`, s?.volume && `Volume ${s.volume}`, s?.tone && `Tone ${s.tone}`].filter(Boolean).join(" · ") || "ayar kaydı yok";
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" }) : "");

async function loadTones() {
  tones = await api("/api/tones");
  renderToneList();
  if (selectedTone) renderTone(tones.find((t) => t.file === selectedTone));
}
function renderToneList() {
  const q = $("#tone-search").value.trim().toLowerCase();
  const list = tones.filter((t) => t.file !== "template.cst" && (!q || t.file.toLowerCase().includes(q)));
  $("#tone-list").innerHTML =
    list
      .map(
        (t) => `<li class="${t.file === selectedTone ? "selected" : ""}${t.exists ? "" : " gone"}" data-file="${esc(t.file)}"><div>${esc(toneTitle(t))}
          <small>${t.settings ? esc(settingsLine(t.settings)) : '<span class="muted">ayar kaydı yok</span>'}${t.exists ? "" : " · dosya yok"}</small></div></li>`,
      )
      .join("") || '<li class="muted">Ton yok</li>';
}
$("#tone-search").addEventListener("input", renderToneList);
$("#tone-list").addEventListener("click", (ev) => {
  const li = ev.target.closest("li[data-file]");
  if (!li) return;
  selectedTone = li.dataset.file;
  renderToneList();
  renderTone(tones.find((t) => t.file === selectedTone));
});
async function openTone(file) {
  selectedTone = file;
  showTab("tones");
}
const knob = (label, value) => `<div class="knob"><span>${label}</span><strong>${esc(value || "—")}</strong></div>`;
function renderTone(t) {
  const el = $("#tone-detail");
  if (!t) {
    el.innerHTML = '<div class="empty"><h2>Bir ton seç</h2></div>';
    return;
  }
  const s = t.settings ?? {};
  const facts = [
    t.guitar && ["Gitar", t.guitar],
    t.guitar_tuning && ["Gitarın akordu", t.guitar_tuning],
    t.song_tuning && ["Şarkının akordu", t.song_tuning],
    t.transpose !== undefined && ["Transpose", `${t.transpose > 0 ? "+" : ""}${t.transpose} yarım ton`],
    (t.modified || t.created) && ["Tarih", fmtDate(t.modified || t.created)],
  ].filter(Boolean);
  el.innerHTML = `
    <h2>${esc(toneTitle(t))}</h2>
    ${t.exists ? "" : '<p class="hint bad">Bu dosya ton klasöründe artık yok.</p>'}
    <h3>Gitar ayarı</h3>
    <div class="knobs">${knob("Manyetik", s.pickup)}${knob("Volume", s.volume)}${knob("Tone", s.tone)}</div>
    ${s.tips ? `<div class="tips">${md(s.tips)}</div>` : ""}
    ${!t.settings ? '<p class="hint">Bu ton için kayıtlı ayar yok. "Düzenle" ile kendin girebilir ya da soldan "Eski sohbetlerden al"ı deneyebilirsin.</p>' : ""}
    <form id="settings-form" class="form hidden">
      <div class="row3">
        <label>Manyetik<input name="pickup" value="${esc(s.pickup ?? "")}" placeholder="köprü, sap, ikisi"></label>
        <label>Volume<input name="volume" value="${esc(s.volume ?? "")}" placeholder="0–10"></label>
        <label>Tone<input name="tone" value="${esc(s.tone ?? "")}" placeholder="0–10"></label>
      </div>
      <label>Notlar ve ipuçları<textarea name="tips" rows="4">${esc(s.tips ?? "")}</textarea></label>
      <div class="actions"><button type="button" class="ghost" id="settings-cancel">Vazgeç</button><button type="submit">Kaydet</button></div>
    </form>
    ${t.chain?.length ? `<h3>Zincir</h3><p class="chain">${t.chain.map(esc).join(" → ")}</p>` : ""}
    ${facts.length ? `<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : ""}
    ${t.reply ? `<details class="reply"><summary>Claude'un cevabının tamamı</summary><div class="msg claude">${md(t.reply)}</div></details>` : ""}
    <div class="actions">
      <button type="button" class="ghost" id="settings-edit">Ayarı düzenle</button>
      ${t.exists ? '<button type="button" class="ghost" id="tone-reveal">Finder\'da göster</button>' : ""}
    </div>`;
  const form = $("#settings-form");
  $("#settings-edit").addEventListener("click", () => form.classList.remove("hidden"));
  $("#settings-cancel").addEventListener("click", () => form.classList.add("hidden"));
  $("#tone-reveal")?.addEventListener("click", () => api("/api/reveal", { method: "POST", body: JSON.stringify({ path: `${state.config.trackDir}/${t.file}` }) }));
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const settings = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v));
    await api("/api/tones/settings", { method: "POST", body: JSON.stringify({ file: t.file, settings }) });
    toast("Gitar ayarı kaydedildi");
    loadTones();
  });
}
$("#tone-import").addEventListener("click", async () => {
  const b = $("#tone-import");
  b.disabled = true;
  try {
    const r = await api("/api/tones/import", { method: "POST" });
    toast(r.updated.length ? `${r.updated.length} tonun ayarı eski sohbetlerden alındı` : "Yeni bir şey bulunamadı");
    await loadTones();
  } catch (err) {
    toast(err.message);
  } finally {
    b.disabled = false;
  }
});

// ---------- songs (Parça Hazırla) ----------
async function loadSongs() {
  $("#songs-dir").textContent = state.config.songsDir;
  const songs = await api("/api/songs");
  $("#song-list").innerHTML =
    songs
      .map(
        (s) => `<li><div>${esc(`${s.artist} - ${s.song}`)}
        <small>${s.audio ? esc(s.audio.split("/").pop()) : '<span class="bad">ses dosyası yok</span>'}${s.source?.channel ? ` · kaynak: ${esc(s.source.channel)}` : ""}</small>
        ${(s.tones ?? []).map((t) => `<button class="link" data-tone="${esc(t)}">${esc(t.replace(/\.cst$/, ""))}</button>`).join("")}</div>
        <div class="btns"><button class="ghost" data-reveal="${esc(s.audio || s.folder)}">Finder</button></div></li>`,
      )
      .join("") || '<li class="muted">Henüz parça yok</li>';
}
$("#song-list").addEventListener("click", (ev) => {
  const { reveal, tone } = ev.target.dataset;
  if (reveal) api("/api/reveal", { method: "POST", body: JSON.stringify({ path: reveal }) });
  if (tone) openTone(tone);
});
$("#song-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const data = Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v));
  const btn = $("#song-submit");
  btn.disabled = true;
  btn.textContent = "İndiriliyor…";
  $("#song-result").innerHTML = "";
  try {
    const s = await api("/api/songs", { method: "POST", body: JSON.stringify(data) });
    const others = (s.candidates ?? []).slice(1, 5);
    $("#song-result").innerHTML = `<div class="tone-card"><div><strong>${esc(s.audio.split("/").pop())}</strong>
      <span class="meta">${s.source ? `${esc(s.source.title)} · ${esc(s.source.channel)}${s.source.duration ? ` · ${Math.floor(s.source.duration / 60)}:${String(s.source.duration % 60).padStart(2, "0")}` : ""}` : "klasörde zaten vardı"}</span></div>
      <button class="ghost" data-reveal="${esc(s.audio)}">Finder'da göster</button></div>
      ${others.length ? `<p class="hint">Yanlış kayıt mı? Diğer adaylar (linki yukarıya yapıştırıp tekrar indir):</p><ul class="cands">${others.map((c) => `<li><a href="${esc(c.url)}" target="_blank">${esc(c.title)}</a> <span class="muted">${esc(c.channel)}</span></li>`).join("")}</ul>` : ""}`;
    $("#song-result [data-reveal]").addEventListener("click", (e) => api("/api/reveal", { method: "POST", body: JSON.stringify({ path: e.target.dataset.reveal }) }));
    f.url.value = "";
    loadSongs();
  } catch (err) {
    $("#song-result").innerHTML = `<div class="msg error">${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "İndir";
  }
});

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
  for (const k of ["claudePath", "model", "trackDir", "songsDir", "logicApp", "port"]) f[k].value = state.config[k] ?? "";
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
