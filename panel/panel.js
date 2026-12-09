const TOKEN = document.querySelector('meta[name="dws-token"]').content;
const STORAGE_KEY = "dws.panel.auto";
const FEATURED = ["seaside-breeze", "sunlit-atelier", "windborne-terrace", "lucy-lunar-morning"];

const els = {
  gallery: document.getElementById("gallery"),
  empty: document.getElementById("empty"),
  status: document.getElementById("status"),
  statusText: document.getElementById("status-text"),
  master: document.getElementById("master-toggle"),
  launch: document.getElementById("btn-launch"),
  disable: document.getElementById("btn-disable"),
  autoToggle: document.getElementById("auto-toggle"),
  lightSelect: document.getElementById("light-select"),
  darkSelect: document.getElementById("dark-select"),
  systemHint: document.getElementById("system-hint"),
  footerNote: document.getElementById("footer-note"),
  toast: document.getElementById("toast"),
  modal: document.getElementById("modal"),
  modalText: document.getElementById("modal-text"),
  modalConfirm: document.getElementById("modal-confirm"),
  modalCancel: document.getElementById("modal-cancel"),
};

const state = {
  themes: [],
  status: null,
  busy: false,
  pending: null,
  signature: "",
  auto: loadAuto(),
};

const media = window.matchMedia("(prefers-color-scheme: dark)");

function loadAuto() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    return {
      enabled: Boolean(saved.enabled),
      light: typeof saved.light === "string" ? saved.light : "seaside-breeze",
      dark: typeof saved.dark === "string" ? saved.dark : "cyberpunk-neon",
    };
  } catch {
    return { enabled: false, light: "seaside-breeze", dark: "cyberpunk-neon" };
  }
}

function saveAuto() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.auto));
}

function themeName(id) {
  return state.themes.find((theme) => theme.id === id)?.name || id;
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-dws-token": TOKEN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({ error: "响应解析失败" }));
  if (!response.ok) throw new Error(payload.error || `请求失败 (${response.status})`);
  return payload;
}

let toastTimer = null;
function toast(message, kind = "") {
  els.toast.textContent = message;
  els.toast.className = `toast ${kind}`;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, kind === "err" ? 7000 : 4200);
}

function setBusy(busy, label) {
  state.busy = busy;
  els.master.disabled = busy;
  els.launch.disabled = busy;
  els.disable.disabled = busy;
  els.autoToggle.disabled = busy;
  els.gallery.classList.toggle("is-busy", busy);
  for (const card of els.gallery.querySelectorAll(".card")) card.classList.toggle("busy", busy);
  if (busy) {
    els.status.dataset.state = "busy";
    els.statusText.textContent = label || "正在应用皮肤…";
  }
}

function renderStatus() {
  const status = state.status;
  if (!status) {
    els.status.dataset.state = "idle";
    els.statusText.textContent = "正在读取状态…";
    return;
  }
  els.master.checked = Boolean(status.active);
  if (status.running && status.active) {
    els.status.dataset.state = "on";
    els.statusText.textContent = `「${themeName(status.skinId)}」已生效`;
  } else if (status.active) {
    els.status.dataset.state = "off";
    els.statusText.textContent = `「${themeName(status.skinId)}」待生效`;
  } else {
    els.status.dataset.state = "off";
    els.statusText.textContent = "官方外观";
  }
  if (!status.appRunning) {
    els.statusText.textContent += " · 豆包未启动";
  }
}

function orderedThemes() {
  const featured = FEATURED.map((id) => state.themes.find((theme) => theme.id === id)).filter(Boolean);
  const rest = state.themes.filter((theme) => !FEATURED.includes(theme.id));
  return [...featured, ...rest];
}

function renderGallery() {
  const themes = orderedThemes();
  els.gallery.textContent = "";
  els.empty.hidden = themes.length > 0;
  const current = state.status?.skinId || null;
  themes.forEach((theme, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `card${theme.id === current ? " current" : ""}`;
    card.dataset.id = theme.id;
    card.style.animationDelay = `${Math.min(index * 22, 260)}ms`;
    card.setAttribute("aria-label", `应用皮肤 ${theme.name}`);

    const media = document.createElement("div");
    media.className = "card-media";
    if (theme.hasBackground) {
      const img = document.createElement("img");
      img.src = `/thumb/${theme.id}`;
      img.alt = `${theme.name} 背景预览`;
      img.loading = "lazy";
      media.append(img);
    }
    if (index < 9) {
      const key = document.createElement("span");
      key.className = "badge";
      key.textContent = `${index + 1}`;
      media.append(key);
    }
    if (theme.id === current) {
      const badge = document.createElement("span");
      badge.className = "badge current";
      badge.style.left = "auto";
      badge.style.right = "10px";
      badge.textContent = "当前";
      media.append(badge);
    }

    const body = document.createElement("div");
    body.className = "card-body";
    const titleRow = document.createElement("div");
    titleRow.className = "card-title";
    const h3 = document.createElement("h3");
    h3.textContent = theme.name;
    const code = document.createElement("span");
    code.className = "card-id";
    code.textContent = theme.id;
    titleRow.append(h3, code);
    const desc = document.createElement("p");
    desc.className = "card-desc";
    desc.textContent = theme.description || "—";
    const hint = document.createElement("span");
    hint.className = "card-hint";
    hint.textContent = theme.id === current ? "已应用" : "点击应用 →";
    body.append(titleRow, desc, hint);

    card.append(media, body);
    card.addEventListener("click", () => applyTheme(theme.id));
    els.gallery.append(card);
  });
}

function renderAutoSelects() {
  const options = orderedThemes();
  for (const select of [els.lightSelect, els.darkSelect]) {
    const previous = select === els.lightSelect ? state.auto.light : state.auto.dark;
    select.textContent = "";
    for (const theme of options) {
      const option = document.createElement("option");
      option.value = theme.id;
      option.textContent = `${theme.name}（${theme.id}）`;
      select.append(option);
    }
    if (options.some((theme) => theme.id === previous)) select.value = previous;
    else if (options.length) select.value = options[0].id;
  }
  state.auto.light = els.lightSelect.value;
  state.auto.dark = els.darkSelect.value;
  els.autoToggle.checked = state.auto.enabled;
  renderSystemHint();
}

function renderSystemHint() {
  els.systemHint.textContent = `当前系统外观：${media.matches ? "深色" : "浅色"}`;
}

function autoTarget() {
  return media.matches ? state.auto.dark : state.auto.light;
}

async function refresh({ silent = true } = {}) {
  try {
    const payload = await api("/api/state");
    const firstLoad = state.themes.length === 0;
    state.themes = payload.themes;
    state.status = payload.status;
    if (firstLoad) {
      renderAutoSelects();
      els.footerNote.textContent = `皮肤目录：${payload.status.skinsDir}`;
    }
    const signature = `${state.themes.length}:${payload.status.skinId}`;
    if (firstLoad || signature !== state.signature) {
      state.signature = signature;
      renderGallery();
    }
    renderStatus();
  } catch (error) {
    if (!silent) toast(error.message, "err");
    els.status.dataset.state = "off";
    els.statusText.textContent = `无法连接换肤服务：${error.message}`;
  }
}

async function applyTheme(id) {
  if (state.busy) return;
  setBusy(true, `正在应用「${themeName(id)}」…`);
  try {
    const result = await api("/api/apply", { id });
    state.status = result.status;
    if (result.needsRestart) {
      state.pending = id;
      els.modalText.textContent = "豆包工作当前没有开启调试接口，需要重启后才能应用皮肤。\n\n请先保存正在进行的任务，再点击「立即重启并应用」；也可以稍后双击桌面「豆包工作皮肤」启动入口。";
      els.modal.hidden = false;
      setBusy(false);
      renderStatus();
      return;
    }
    if (!result.ok) throw new Error(result.output || "应用失败");
    toast(`已应用「${themeName(id)}」`, "ok");
    await refresh();
  } catch (error) {
    toast(error.message, "err");
  } finally {
    if (!state.pending) setBusy(false);
    renderStatus();
  }
}

async function restartAndApply() {
  if (!state.pending) return;
  els.modal.hidden = true;
  const id = state.pending;
  state.pending = null;
  setBusy(true, `正在重启豆包并应用「${themeName(id)}」…`);
  try {
    const result = await api("/api/apply", { id, force: true });
    state.status = result.status;
    if (!result.ok) throw new Error(result.output || "重启后应用失败");
    toast(`豆包已重启，「${themeName(id)}」已生效`, "ok");
    await refresh();
  } catch (error) {
    toast(error.message, "err");
  } finally {
    setBusy(false);
    renderStatus();
  }
}

async function disableSkin() {
  if (state.busy) return;
  setBusy(true, "正在恢复官方外观…");
  try {
    const result = await api("/api/disable");
    if (!result.ok) throw new Error(result.output || "恢复失败");
    toast("已恢复官方外观", "ok");
    await refresh();
  } catch (error) {
    toast(error.message, "err");
  } finally {
    setBusy(false);
    renderStatus();
  }
}

async function launchApp() {
  if (state.busy) return;
  setBusy(true, "正在启动豆包工作…");
  try {
    const result = await api("/api/apply", {});
    state.status = result.status;
    if (result.needsRestart) {
      state.pending = state.auto.enabled ? autoTarget() : (state.status?.skinId || FEATURED[0]);
      els.modalText.textContent = "豆包工作正在运行但没有可用的调试接口，需要重启。\n\n请保存正在进行的任务后重启，或稍后双击桌面「豆包工作皮肤」启动入口。";
      els.modal.hidden = false;
      return;
    }
    if (!result.ok) throw new Error(result.output || "启动失败");
    toast("豆包工作已启动", "ok");
    await refresh();
  } catch (error) {
    toast(error.message, "err");
  } finally {
    setBusy(false);
    renderStatus();
  }
}

function cycle(step) {
  const themes = orderedThemes();
  if (!themes.length) return;
  const currentId = state.status?.skinId;
  const index = themes.findIndex((theme) => theme.id === currentId);
  const next = index === -1 ? (step > 0 ? 0 : themes.length - 1) : (index + step + themes.length) % themes.length;
  applyTheme(themes[next].id);
}

function maybeAutoApply() {
  renderSystemHint();
  if (!state.auto.enabled || state.busy) return;
  const target = autoTarget();
  if (!target || target === state.status?.skinId) return;
  applyTheme(target);
}

async function toggleMaster() {
  if (els.master.checked) {
    const target = state.auto.enabled ? autoTarget() : (state.status?.skinId || FEATURED[0]);
    await applyTheme(target);
  } else {
    await disableSkin();
  }
}

function bind() {
  els.master.addEventListener("change", toggleMaster);
  els.disable.addEventListener("click", disableSkin);
  els.launch.addEventListener("click", launchApp);
  els.modalConfirm.addEventListener("click", restartAndApply);
  els.modalCancel.addEventListener("click", () => {
    els.modal.hidden = true;
    state.pending = null;
    els.master.checked = Boolean(state.status?.active);
    renderStatus();
  });

  els.autoToggle.addEventListener("change", () => {
    state.auto.enabled = els.autoToggle.checked;
    saveAuto();
    if (state.auto.enabled) maybeAutoApply();
  });
  els.lightSelect.addEventListener("change", () => {
    state.auto.light = els.lightSelect.value;
    saveAuto();
    maybeAutoApply();
  });
  els.darkSelect.addEventListener("change", () => {
    state.auto.dark = els.darkSelect.value;
    saveAuto();
    maybeAutoApply();
  });

  media.addEventListener("change", maybeAutoApply);

  document.addEventListener("keydown", (event) => {
    if (event.target instanceof Element && event.target.closest("input, select, textarea, button")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key;
    if (key === "ArrowLeft") { event.preventDefault(); cycle(-1); }
    else if (key === "ArrowRight") { event.preventDefault(); cycle(1); }
    else if (key === " ") { event.preventDefault(); els.master.checked = !els.master.checked; toggleMaster(); }
    else if (key.toLowerCase() === "r") { disableSkin(); }
    else if (key.toLowerCase() === "a") { els.autoToggle.checked = !els.autoToggle.checked; els.autoToggle.dispatchEvent(new Event("change")); }
    else if (/^[1-9]$/.test(key)) {
      const theme = orderedThemes()[Number(key) - 1];
      if (theme) applyTheme(theme.id);
    }
  });
}

bind();
refresh();
setInterval(() => { if (!state.busy && els.modal.hidden) refresh(); }, 12_000);
