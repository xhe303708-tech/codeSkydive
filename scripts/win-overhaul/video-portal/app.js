// Local video portal UI: renders the media manifest, search / category filter, entry modal,
// and a player with play/pause, fullscreen and a seekable progress bar. Pure browser JS,
// no external CDN, no API calls.
const state = { items: [], activeCat: "全部", query: "", current: null };

const $ = (id) => document.getElementById(id);
const cardsEl = $("cards"), tabsEl = $("tabs");

const PALETTES = [
  ["#3b82f6", "#93c5fd"], ["#10b981", "#6ee7b7"], ["#f59e0b", "#fcd34d"],
  ["#8b5cf6", "#c4b5fd"], ["#ef4444", "#fca5a5"], ["#06b6d4", "#67e8f9"],
  ["#ec4899", "#f9a8d4"], ["#84cc16", "#d9f99d"], ["#f97316", "#fdba74"],
];

function posterSvg(item, i) {
  const [a, b] = PALETTES[i % PALETTES.length];
  const shapes = [];
  const n = 3 + (i % 3);
  for (let k = 0; k < n; k++) {
    const cx = 60 + ((i * 37 + k * 91) % 220);
    const cy = 50 + ((i * 53 + k * 67) % 110);
    const r = 18 + ((i + k) % 26);
    shapes.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${b}" opacity="0.55"/>`);
  }
  return `<svg viewBox="0 0 320 180" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="g${i}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="#0b0e14"/>
    </linearGradient></defs>
    <rect width="320" height="180" fill="url(#g${i})"/>${shapes.join("")}
    <text x="14" y="162" fill="#fff" font-size="14" opacity="0.9">${item.category} · clip ${i + 1}</text>
  </svg>`;
}

function fmt(sec) {
  if (!Number.isFinite(sec)) return "00:00";
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function visible() {
  return state.items.filter((it) => {
    const catOk = state.activeCat === "全部" || it.category === state.activeCat;
    const q = state.query.trim().toLowerCase();
    const qOk = !q || it.title.toLowerCase().includes(q) || (it.category || "").toLowerCase().includes(q);
    return catOk && qOk;
  });
}

function render() {
  cardsEl.innerHTML = "";
  const list = visible();
  if (!list.length) {
    cardsEl.innerHTML = `<div class="card-meta" style="grid-column:1/-1">没有匹配的视频。</div>`;
    return;
  }
  list.forEach((it, i) => {
    const card = document.createElement("div");
    card.className = "card";
    card.dataset.id = it.id;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `card-${it.id} ${it.title}`);
    card.innerHTML = `
      <div class="poster">${posterSvg(it, i)}<span class="duration">${fmt(it.duration)}</span></div>
      <div class="card-body">
        <div class="card-title">${it.title}</div>
        <div class="card-meta">${it.category} · ${it.src.split("/").pop()}</div>
      </div>`;
    card.addEventListener("click", () => openPlayer(it));
    cardsEl.appendChild(card);
  });
}

function openPlayer(it) {
  state.current = it;
  const v = $("video");
  v.src = it.src;
  $("player-title").textContent = it.title;
  $("time").textContent = `00:00 / ${fmt(it.duration)}`;
  cardsEl.classList.add("hidden");
  tabsEl.classList.add("hidden");
  document.querySelector(".topbar").classList.add("hidden");
  $("entry-modal").classList.add("hidden");
  $("player").classList.remove("hidden");
  v.play().catch(() => {});
}

function closePlayer() {
  const v = $("video");
  v.pause(); v.removeAttribute("src"); v.load();
  $("player").classList.add("hidden");
  cardsEl.classList.remove("hidden");
  tabsEl.classList.remove("hidden");
  document.querySelector(".topbar").classList.remove("hidden");
}

// Wire controls
$("search-btn").addEventListener("click", () => { state.query = $("search-input").value; render(); });
$("search-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { state.query = e.target.value; render(); } });
tabsEl.addEventListener("click", (e) => {
  const btn = e.target.closest(".tab");
  if (!btn) return;
  tabsEl.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  btn.classList.add("active");
  state.activeCat = btn.dataset.cat;
  render();
});
$("modal-close").addEventListener("click", () => $("entry-modal").classList.add("hidden"));
$("entry-modal").addEventListener("click", (e) => { if (e.target === $("entry-modal")) $("entry-modal").classList.add("hidden"); });
$("back").addEventListener("click", closePlayer);

const video = $("video");
$("play-pause").addEventListener("click", () => {
  if (video.paused) video.play(); else video.pause();
});
video.addEventListener("play", () => ($("play-pause").textContent = "暂停"));
video.addEventListener("pause", () => ($("play-pause").textContent = "播放"));
$("fullscreen").addEventListener("click", () => {
  const p = $("player");
  if (document.fullscreenElement) document.exitFullscreen();
  else p.requestFullscreen?.();
});
video.addEventListener("timeupdate", () => {
  if (!video.duration) return;
  $("progress").value = (video.currentTime / video.duration) * 100;
  $("time").textContent = `${fmt(video.currentTime)} / ${fmt(video.duration)}`;
});
$("progress").addEventListener("input", (e) => {
  if (video.duration) video.currentTime = (e.target.value / 100) * video.duration;
});

async function loadManifest() {
  try {
    const res = await fetch("media/manifest.json");
    if (!res.ok) throw new Error(`manifest ${res.status}`);
    state.items = await res.json();
  } catch (err) {
    state.items = [];
  }
  render();
}
loadManifest();
