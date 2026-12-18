#!/usr/bin/env node
/**
 * 豆包工作换肤 — 核心注入器
 * ============================
 * 通过本地 CDP（Chrome DevTools Protocol）连接豆包工作的渲染进程，
 * 注入 CSS 覆盖和背景层，实现换肤。不改安装包，不破坏签名，可一键恢复。
 *
 * 用法:
 *   node src/injector.mjs --once    --port 9342 --skin skins/seaside-breeze
 *   node src/injector.mjs --watch   --port 9342 --skin skins/seaside-breeze
 *   node src/injector.mjs --verify  --port 9342 --skin skins/seaside-breeze
 *   node src/injector.mjs --restore --port 9342
 *
 * 需要 Node.js 22+（内置 WebSocket）
 */

import fs from "node:fs/promises";
import { readFileSync, watch as watchFs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildSplitThemeCss, discoverThemes, loadTheme, SKIN_VERSION } from "./theme.mjs";
import { CdpSession, connectAllPages, isDoubaoWorkPage, isInspectablePageTarget, listPageTargets } from "./cdp.mjs";
import { clearRuntimeState, readRuntimeState, rememberTheme, writeRuntimeState } from "./runtime.mjs";

// 注入的节点 ID（用于识别和清理）
const STYLE_NODE_ID = "doubao-work-skin-style";
const VARS_NODE_ID = "doubao-work-skin-vars";
const BG_NODE_ID = "doubao-work-skin-bg";
const TAG_NODE_ID = "doubao-work-skin-tag";
const TAG_POPUP_ID = "doubao-work-skin-tag-popup";
const TAG_STYLE_NODE_ID = "doubao-work-skin-tag-style";
const CONFIG_GLOBAL = "__DOUBAO_WORK_SKIN_CONFIG__";
const MARKER_GLOBAL = "__DOUBAO_WORK_SKIN_ACTIVE__";

// 页面 → 注入器 的反向通道（CDP Runtime binding）
const BINDING_SWITCH = "__dwsSwitchSkin";
const BINDING_RESTORE = "__dwsRestoreSkin";
const BINDING_IMPORT = "__dwsImportSkin";
const BINDING_DELETE = "__dwsDeleteSkin";

// 每条 CDP 会话使用独立的 binding 名：watch 重启或页面重连后，页面里旧会话留下
// 的同名函数仍在，事件却发不回已关闭的会话；CDP 也不会用同名 addBinding 接管旧函数。
// 所以固定名只作为页面标签读取的别名入口，实际事件走当前会话专属的名字。
function bindingNamesFor(session) {
  if (!session.__dwsSuffix) {
    session.__dwsSuffix = "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  const suffix = session.__dwsSuffix;
  return {
    switch: BINDING_SWITCH + suffix,
    restore: BINDING_RESTORE + suffix,
    import: BINDING_IMPORT + suffix,
    delete: BINDING_DELETE + suffix,
  };
}

const FEATURED_SKINS = ["seaside-breeze", "sunlit-atelier", "windborne-terrace", "lucy-lunar-morning"];
const TAG_CSS = readFileSync(new URL("./floating-tag.css", import.meta.url), "utf8").replace(/^\uFEFF/, "");
const TAG_JS = readFileSync(new URL("./floating-tag.js", import.meta.url), "utf8");
// 页面内 UI 模块的构建标识：内容不变时不重复注入，避免每次切换都重建标签。
const TAG_BUILD = createHash("sha1").update(TAG_JS).digest("hex").slice(0, 12);

// 只读 theme.json 里的轻量信息，供页面内画廊使用（不加载背景 base64）。
export async function readSkinSummaries(skinsDir) {
  const names = await discoverThemes({ skinsDir });
  const summaries = [];
  for (const name of names) {
    try {
      const theme = JSON.parse(await fs.readFile(path.join(skinsDir, name, "theme.json"), "utf8"));
      summaries.push({
        id: name,
        name: theme.name || name,
        accent: theme.colors?.accent || "#8b7bff",
        accentAlt: theme.colors?.["accent-alt"] || "#4fd1a5",
        appearance: theme.appearance === "dark" ? "dark" : "light",
        // 供页面点击色卡时立即预变色（无需等后台注入）。
        colors: theme.colors || {},
      });
    } catch {
      // 损坏或非主题目录直接跳过
    }
  }
  const rank = (id) => {
    const index = FEATURED_SKINS.indexOf(id);
    return index === -1 ? FEATURED_SKINS.length : index;
  };
  summaries.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  return summaries;
}

// 导入皮肤时的配色兜底与校验
const THEME_COLOR_KEYS = [
  "bg-primary", "bg-secondary", "bg-tertiary", "text-primary", "text-secondary", "text-tertiary",
  "accent", "accent-alt", "border", "sidebar-bg", "card-bg", "input-bg", "selection-color",
];

const DEFAULT_THEME_COLORS = {
  "bg-primary": "#e6efee",
  "bg-secondary": "#eef3f1",
  "bg-tertiary": "#f7f5ef",
  "text-primary": "#2a3a3a",
  "text-secondary": "#5a6a6a",
  "text-tertiary": "#8a9a9a",
  "accent": "#5ba8a0",
  "accent-alt": "#d4a574",
  "border": "rgba(91, 140, 143, 0.20)",
  "sidebar-bg": "rgba(233, 241, 239, 0.84)",
  "card-bg": "rgba(247, 248, 244, 0.89)",
  "input-bg": "rgba(247, 248, 244, 0.95)",
  "selection-color": "#e8fff8",
};

function sanitizeColor(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text.length > 64) return null;
  return /^(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))$/i.test(text) ? text : null;
}

// ============================================================
// 参数解析
// ============================================================
function parseArgs(argv) {
  const opts = {
    mode: null,       // once / watch / verify / restore
    port: null,
    skinDir: null,
    timeoutMs: 20000,
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--once") opts.mode = "once";
    else if (arg === "--watch") opts.mode = "watch";
    else if (arg === "--verify") opts.mode = "verify";
    else if (arg === "--restore") opts.mode = "restore";
    else if (arg === "--port") opts.port = Number(argv[++i]);
    else if (arg === "--skin") opts.skinDir = argv[++i];
    else if (arg === "--timeout-ms") opts.timeoutMs = Number(argv[++i]);
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!opts.mode) throw new Error("必须指定模式: --once / --watch / --verify / --restore");
  if (!opts.port) throw new Error("必须指定 --port");
  if ((opts.mode === "once" || opts.mode === "watch" || opts.mode === "verify") && !opts.skinDir) {
    throw new Error("必须指定 --skin 目录");
  }
  return opts;
}

// ============================================================
// 参数解析
// 必须完全自包含，不能引用外部变量
// ============================================================
export function pageBootstrapScript() {
  return `
(function() {
  if (!window.${MARKER_GLOBAL}) {
    window.${MARKER_GLOBAL} = {
      version: "${SKIN_VERSION}",
      appliedAt: Date.now(),
      originalBodyBackground: document.body ? document.body.style.background : "",
      originalTheme: document.documentElement.getAttribute("data-theme")
    };
  }

  function applySkin(config) {
    if (!config) return;
    window.${MARKER_GLOBAL}.version = "${SKIN_VERSION}";
    // 1. 创建/更新 style 节点（挂在 head）。基础规则多数皮肤共用，内容不变时跳过写入，
    //    切换皮肤只更新下面的窄小变量样式表，避免整份 CSS 反复解析。
    let style = document.getElementById("${STYLE_NODE_ID}");
    if (!style) {
      style = document.createElement("style");
      style.id = "${STYLE_NODE_ID}";
      document.head.appendChild(style);
    }
    if (style.textContent !== (config.css || "")) style.textContent = config.css || "";

    let vars = document.getElementById("${VARS_NODE_ID}");
    if (!vars) {
      vars = document.createElement("style");
      vars.id = "${VARS_NODE_ID}";
      document.head.appendChild(vars);
    }
    if (vars.textContent !== (config.themeVars || "")) vars.textContent = config.themeVars || "";

    // 2. 大尺寸背景图通过独立 img 节点承载，避免 Chromium 丢弃超长 CSS 声明。
    //    背景 data URL 优先复用页面缓存，切换时只需传主题 ID（大幅降低注入体积）。
    if (!window.__DWS_BG_CACHE__) window.__DWS_BG_CACHE__ = {};
    if (config.backgroundDataUrl) window.__DWS_BG_CACHE__[config.themeId] = config.backgroundDataUrl;
    const backgroundSrc = config.backgroundDataUrl || window.__DWS_BG_CACHE__[config.themeId] || "";
    let bg = document.getElementById("${BG_NODE_ID}");
    if (backgroundSrc) {
      if (!bg) {
        bg = document.createElement("img");
        bg.id = "${BG_NODE_ID}";
        bg.alt = "";
        bg.setAttribute("aria-hidden", "true");
      }
      if (bg.getAttribute("src") !== backgroundSrc) bg.src = backgroundSrc;
      bg.style.setProperty("display", "block", "important");
      bg.style.setProperty("position", "absolute", "important");
      bg.style.setProperty("inset", "0", "important");
      bg.style.setProperty("width", "100%", "important");
      bg.style.setProperty("height", "100%", "important");
      bg.style.setProperty("z-index", "0", "important");
      bg.style.setProperty("pointer-events", "none", "important");
      bg.style.setProperty("object-fit", "cover", "important");
      bg.style.setProperty("object-position", config.backgroundPosition || "50% 50%", "important");
      const blur = Math.min(30, Math.max(0, Number(config.backgroundBlur) || 0));
      bg.style.setProperty("filter", blur ? "blur(" + blur + "px)" : "none", "important");
      bg.style.setProperty("transform", blur ? "scale(1.06)" : "none", "important");
      const host = document.querySelector('[data-testid="chat-route-layout"]');
      if (host && bg.parentElement !== host) host.prepend(bg);
      if (!host && bg) bg.remove();
    } else if (bg) {
      bg.remove();
    }

    // 3. 使用应用原生主题令牌，避免自行覆盖所有组件状态。
    if (config.appearance === "dark" || config.appearance === "light") {
      document.documentElement.setAttribute("data-theme", config.appearance);
    }

    // 4. 可见背景节点由上面的 img 承载；页面重建和节点丢失由 watch 轮询自愈，
    //    不在页面内注册不可逆的 MutationObserver。
    window.${MARKER_GLOBAL}.appliedAt = Date.now();
    window.${MARKER_GLOBAL}.themeId = config.themeId || null;
    try { installTag(config); } catch (error) { console.error("[dws] 标签渲染失败", error); }
  }

  // ── 页面内悬浮「皮肤」标签与画廊弹窗（实现见 floating-tag.js）──
  function installTag(config) {
    if (window.__DWS_TAG__) {
      try { window.__DWS_TAG__.install(config); } catch (error) { console.error("[dws] 标签渲染失败", error); }
    }
  }

  function toggleTagPopup(config) {
    config = config || window.${CONFIG_GLOBAL};
    const existing = document.getElementById("${TAG_POPUP_ID}");
    if (existing) { existing.remove(); return; }
    if (!config || !document.body) return;

    const popup = document.createElement("div");
    popup.id = "${TAG_POPUP_ID}";
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "豆包皮肤画廊");
    popup.addEventListener("click", function (event) { event.stopPropagation(); });

    const head = document.createElement("div");
    head.className = "dws-tag-head";
    const title = document.createElement("p");
    title.className = "dws-tag-title";
    title.textContent = "皮肤画廊";
    const sub = document.createElement("p");
    sub.className = "dws-tag-sub";
    sub.textContent = "点击立即切换";
    head.appendChild(title);
    head.appendChild(sub);
    popup.appendChild(head);

    const grid = document.createElement("div");
    grid.className = "dws-tag-grid";
    const themes = Array.isArray(config.themes) ? config.themes : [];
    for (let index = 0; index < themes.length; index++) {
      const theme = themes[index];
      const card = document.createElement("button");
      card.type = "button";
      card.className = "dws-tag-card";
      card.style.setProperty("--card-a", theme.accent || "#8b7bff");
      card.style.setProperty("--card-b", theme.accentAlt || "#4fd1a5");
      const isCurrent = theme.id === config.themeId;
      if (isCurrent) card.setAttribute("data-current", "1");
      const name = document.createElement("span");
      name.className = "dws-tag-name";
      name.textContent = theme.name || theme.id;
      const code = document.createElement("span");
      code.className = "dws-tag-id";
      code.textContent = theme.id;
      card.appendChild(name);
      card.appendChild(code);
      if (isCurrent) {
        const badge = document.createElement("span");
        badge.className = "dws-tag-badge";
        badge.textContent = "当前";
        card.appendChild(badge);
      }
      card.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        const switchFn = window["${BINDING_SWITCH}"];
        if (typeof switchFn === "function") {
          switchFn(JSON.stringify({ id: theme.id }));
          popup.remove();
        } else {
          sub.textContent = "换肤服务未就绪，请稍后重试";
        }
      });
      grid.appendChild(card);
    }
    if (!themes.length) {
      const empty = document.createElement("p");
      empty.className = "dws-tag-sub";
      empty.textContent = "未发现可用皮肤";
      grid.appendChild(empty);
    }
    popup.appendChild(grid);

    const foot = document.createElement("div");
    foot.className = "dws-tag-foot";
    const hint = document.createElement("span");
    hint.className = "dws-tag-hint";
    hint.textContent = "Esc 关闭";
    const restore = document.createElement("button");
    restore.type = "button";
    restore.className = "dws-tag-restore";
    restore.textContent = "恢复官方外观";
    restore.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      const restoreFn = window["${BINDING_RESTORE}"];
      if (typeof restoreFn === "function") {
        popup.remove();
        restoreFn("restore");
      } else {
        hint.textContent = "换肤服务未就绪";
      }
    });
    foot.appendChild(hint);
    foot.appendChild(restore);
    popup.appendChild(foot);
    document.body.appendChild(popup);

    const removePopup = function () {
      popup.remove();
      document.removeEventListener("mousedown", closeOnOutside, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
    const closeOnOutside = function (event) {
      const tag = document.getElementById("${TAG_NODE_ID}");
      if (!popup.contains(event.target) && event.target !== tag) removePopup();
    };
    const closeOnEscape = function (event) {
      if (event.key === "Escape") removePopup();
    };
    setTimeout(function () {
      document.addEventListener("mousedown", closeOnOutside, true);
      document.addEventListener("keydown", closeOnEscape);
    }, 0);
  }

  function removeTag() {
    if (window.__DWS_TAG__) {
      try { window.__DWS_TAG__.remove(); } catch {}
      return;
    }
    document.getElementById("${TAG_POPUP_ID}")?.remove();
    document.getElementById("${TAG_NODE_ID}")?.remove();
    document.getElementById("${TAG_STYLE_NODE_ID}")?.remove();
  }

  function removeSkin() {
    const state = window.${MARKER_GLOBAL};
    delete window.${CONFIG_GLOBAL};
    const style = document.getElementById("${STYLE_NODE_ID}");
    if (style) style.remove();
    const vars = document.getElementById("${VARS_NODE_ID}");
    if (vars) vars.remove();
    // 兼容旧版注入：仍清理可能残留的占位 bg 节点与旧 observer 句柄。
    const bg = document.getElementById("${BG_NODE_ID}");
    if (bg) bg.remove();
    removeTag();
    if (document.body) {
      document.body.style.background = state?.originalBodyBackground || "";
    }
    const originalTheme = state?.originalTheme;
    if (originalTheme == null) document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", originalTheme);
    delete window.${MARKER_GLOBAL};
    delete window.__doubaoWorkSkin;
  }

  // 暴露全局接口
  window.__doubaoWorkSkin = { apply: applySkin, remove: removeSkin };

  // 如果已有配置，立即应用
  if (window.${CONFIG_GLOBAL}) {
    applySkin(window.${CONFIG_GLOBAL});
  }
})();
`;
}

// ============================================================
// 核心操作
// ============================================================
export async function injectToSession(session, skin, { timeoutMs = 30_000, themes = [] } = {}) {
  const split = buildSplitThemeCss({ ...skin, backgroundDataUrl: null }, { skinVersion: SKIN_VERSION });
  // 页面已缓存该皮肤背景时不再传输图片：注入体积从数百 KB 降到几 KB。
  let backgroundCached = false;
  try {
    backgroundCached = Boolean(await session.evaluate(
      `Boolean(window.__DWS_BG_CACHE__ && window.__DWS_BG_CACHE__[${JSON.stringify(skin.theme.id || null)}])`,
      false,
      2_000,
    ));
  } catch {}
  const config = {
    css: split.base,
    themeVars: split.vars,
    backgroundDataUrl: backgroundCached ? null : (skin.backgroundDataUrl || null),
    backgroundPosition: `${Math.round(Number(skin.theme.background?.focusX ?? 0.5) * 100)}% ${Math.round(Number(skin.theme.background?.focusY ?? 0.5) * 100)}%`,
    backgroundBlur: Number(skin.theme.background?.blur) || 0,
    themeId: skin.theme.id || null,
    themeName: skin.theme.name || null,
    appearance: skin.theme.appearance || null,
    injectedAt: new Date().toISOString(),
    themes,
    tagCss: TAG_CSS,
  };

  // 页面内标签通过 binding 反向调用注入器。用本会话专属的 binding 名，
  // 再把页面标签读取的固定名指向它们（见下方 evaluate）。
  const bindingNames = bindingNamesFor(session);
  try { await session.send("Runtime.enable", {}, 3_000); } catch {}
  if (!session.__dwsBound) {
    for (const name of Object.values(bindingNames)) {
      try { await session.send("Runtime.addBinding", { name }, 3_000); } catch (error) {
        console.error(`[watch] addBinding ${name} 失败: ${error.message}`);
      }
    }
    session.__dwsBound = true;
  }
  // 先加载标签模块（幂等）。仅当模块内容变化或页面重载丢失时才重新注入，
  // 避免每次切换皮肤都销毁并重建页面内 UI。
  try {
    const needsTag = await session.evaluate(
      `window.__DWS_TAG_BUILD__ !== ${JSON.stringify(TAG_BUILD)}`,
      false,
      3_000,
    );
    if (needsTag) {
      await session.evaluate(TAG_JS, false, 5_000);
      await session.evaluate(`window.__DWS_TAG_BUILD__ = ${JSON.stringify(TAG_BUILD)}`, false, 3_000);
    }
  } catch {}

  // 身份检查与页面写入放在同一次执行中，避免两次调用之间导航到无关页面。
  return await session.evaluate(`
    (function() {
      if (!(${isDoubaoWorkPage.toString()})()) return false;
      const applyStartedAt = performance.now();
      window.${CONFIG_GLOBAL} = ${JSON.stringify(config)};
      // 把标签使用的固定名别名到当前会话的 binding；旧会话残留的函数被覆盖。
      const bindings = ${JSON.stringify(bindingNames)};
      if (typeof window[bindings.switch] === "function") window.${BINDING_SWITCH} = window[bindings.switch];
      if (typeof window[bindings.restore] === "function") window.${BINDING_RESTORE} = window[bindings.restore];
      if (typeof window[bindings.import] === "function") window.${BINDING_IMPORT} = window[bindings.import];
      if (typeof window[bindings.delete] === "function") window.${BINDING_DELETE} = window[bindings.delete];
      ${pageBootstrapScript()}
      // pageBootstrapScript 末尾会在已有 config 时自动 apply；这里不再重复调用，
      // 避免每次切换都把整套 CSS 应用两遍。
      return { ok: window.${MARKER_GLOBAL} ? true : false, applyMs: Math.round(performance.now() - applyStartedAt), bgCached: ${backgroundCached} };
    })();
  `, true, timeoutMs);
}

export async function verifySession(session, skin) {
  try {
    const result = await session.evaluate(`
      (function() {
        const marker = window.${MARKER_GLOBAL};
        const style = document.getElementById("${STYLE_NODE_ID}");
        const bg = document.getElementById("${BG_NODE_ID}");
        return {
          isAppPage: (${isDoubaoWorkPage.toString()})(),
          hasMarker: !!marker,
          markerVersion: marker?.version || null,
          markerTheme: marker?.themeId || null,
          hasStyle: !!style,
          hasVars: Boolean(document.getElementById("${VARS_NODE_ID}")),
          hasBg: !!bg,
          hasTag: Boolean(document.getElementById("${TAG_NODE_ID}")),
          hasChatLayout: Boolean(document.querySelector('[data-testid="chat-route-layout"]')),
          styleLength: style ? style.textContent.length : 0,
        };
      })();
    `);
    return result;
  } catch (e) {
    return { error: e.message };
  }
}

export async function restoreSession(session) {
  try {
    const cleanup = await session.evaluate(`
      (function() {
        // 兼容旧版曾注入的 iframe；没有本工具痕迹的页面不作任何写入。
        if (!window.${MARKER_GLOBAL} && !window.${CONFIG_GLOBAL} &&
            !document.getElementById("${STYLE_NODE_ID}") && !document.getElementById("${BG_NODE_ID}") &&
            !document.getElementById("${TAG_NODE_ID}")) {
          return { skipped: true };
        }
        // 先删除配置，确保旧版 MutationObserver 即使仍存活也不会重新注入。
        delete window.${CONFIG_GLOBAL};
        const state = window.${MARKER_GLOBAL};
        if (state && state.observer) {
          try { state.observer.disconnect(); } catch {}
        }
        // 兼容调用页面中已存在的旧版/新版清理 API，但不信任它能彻底清理。
        if (window.__doubaoWorkSkin && typeof window.__doubaoWorkSkin.remove === "function") {
          try { window.__doubaoWorkSkin.remove(); } catch {}
        }
        // 无条件二次清理，覆盖旧版 API 删除后又被观察器回注的情况。
        const originalTheme = state?.originalTheme;
        const originalBodyBackground = state?.originalBodyBackground;
        delete window.${CONFIG_GLOBAL};
        document.getElementById("${STYLE_NODE_ID}")?.remove();
        document.getElementById("${BG_NODE_ID}")?.remove();
        document.getElementById("${TAG_POPUP_ID}")?.remove();
        document.getElementById("${TAG_NODE_ID}")?.remove();
        document.getElementById("${TAG_STYLE_NODE_ID}")?.remove();
        if (state) {
          if (document.body) document.body.style.background = originalBodyBackground || "";
          if (originalTheme == null) document.documentElement.removeAttribute("data-theme");
          else document.documentElement.setAttribute("data-theme", originalTheme);
        }
        delete window.${MARKER_GLOBAL};
        delete window.__doubaoWorkSkin;
        return {
          style: Boolean(document.getElementById("${STYLE_NODE_ID}")),
          bg: Boolean(document.getElementById("${BG_NODE_ID}")),
          marker: Boolean(window.${MARKER_GLOBAL}),
          config: Boolean(window.${CONFIG_GLOBAL}),
          api: Boolean(window.__doubaoWorkSkin),
          dataTheme: document.documentElement.getAttribute("data-theme"),
          inlineBodyBackground: document.body ? document.body.style.background : null
        };
      })();
    `);
    if (cleanup?.style || cleanup?.bg || cleanup?.marker || cleanup?.config || cleanup?.api) {
      throw new Error(`页面残留未清除: ${JSON.stringify(cleanup)}`);
    }
    return cleanup;
  } catch (e) {
    return { error: e.message };
  }
}

// ============================================================
// 模式实现
// ============================================================
export async function runOnce(opts, {
  connect = connectAllPages,
  load = loadTheme,
  inject = injectToSession,
  now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  log = console.log,
} = {}) {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("timeout-ms 必须是正数");
  const skin = await load({ skinDir: opts.skinDir });
  const themes = await readSkinSummaries(path.dirname(path.resolve(opts.skinDir)));
  log(`[once] 皮肤: ${skin.theme.name || skin.theme.id} (v${skin.theme.version || "?"})`);
  log(`[once] 连接 CDP ${opts.port}，等待聊天页就绪（最多 ${timeoutMs / 1000} 秒）...`);
  const deadline = now() + timeoutMs;
  let lastIssue = "尚未出现符合条件的聊天布局";

  do {
    // CDP 可用并不代表聊天页已加载；每轮重新发现，覆盖 launcher -> chat 和页面重建。
    const sessions = await connect(opts.port, {
      listTimeoutMs: Math.max(1, Math.min(2_000, deadline - now())),
      openTimeoutMs: Math.max(1, Math.min(2_000, deadline - now())),
      onConnectionError: (_target, error) => { lastIssue = error.message; },
    });
    let success = 0;
    try {
      for (const session of sessions) {
        if (now() >= deadline) break;
        try {
          if (await inject(session, skin, { timeoutMs: Math.max(1, Math.min(5_000, deadline - now())), themes })) success++;
        } catch (error) {
          // 启动期间 target 可能被替换或执行上下文销毁，下一轮连接新页面。
          lastIssue = error.message;
        }
      }
    } finally {
      for (const session of sessions) session.close();
    }
    if (success > 0) {
      log(`[once] 完成: ${success} 个聊天页注入成功`);
      return;
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(300, remaining));
  } while (now() < deadline);

  throw new Error(`等待豆包工作聊天页就绪超时（${timeoutMs / 1000} 秒）：${lastIssue}。请确认应用已进入聊天界面后重试。`);
}

export async function runVerify(opts, { connect = connectAllPages, load = loadTheme } = {}) {
  console.log(`[verify] 验证皮肤注入 (端口 ${opts.port})...`);
  const skin = await load({ skinDir: opts.skinDir });
  let connectionFailed = false;
  const sessions = await connect(opts.port, {
    onConnectionError: (_target, error) => {
      connectionFailed = true;
      console.error(`  连接页面失败: ${error.message}`);
    },
  });
  if (sessions.length === 0) {
    throw new Error("未找到豆包工作页面 target");
  }

  let allPass = !connectionFailed;
  let appPages = 0;
  for (const session of sessions) {
    const result = await verifySession(session, skin);
    if (result.error) {
      console.log(`  ✘ 页面 target: ${result.error}`);
      allPass = false;
    } else if (result.isAppPage) {
      appPages++;
      const expectsBackground = Boolean(skin.backgroundDataUrl && result.hasChatLayout);
      const pass = result.hasMarker && result.hasStyle && result.markerTheme === skin.theme.id && (!expectsBackground || result.hasBg);
      const status = pass ? "✔" : "✘";
      console.log(`  ${status} 页面 target`);
      console.log(`      marker=${result.hasMarker} style=${result.hasStyle}(${result.styleLength}字节) bg=${result.hasBg} theme=${result.markerTheme}`);
      if (!pass) allPass = false;
    }
    session.close();
  }

  if (allPass && appPages > 0) {
    console.log("[verify] ✅ 全部验证通过");
    return;
  } else {
    throw new Error(appPages === 0 ? "未找到可验证的豆包工作聊天页" : "部分验证未通过");
  }
}

export async function runRestore(opts, { connect = connectAllPages } = {}) {
  console.log(`[restore] 恢复官方外观 (端口 ${opts.port})...`);
  let connectionFailed = false;
  const sessions = await connect(opts.port, {
    targetFilter: isInspectablePageTarget,
    onConnectionError: (_target, error) => {
      connectionFailed = true;
      console.error(`  连接页面失败: ${error.message}`);
    },
  });
  if (sessions.length === 0) {
    if (connectionFailed) throw new Error("页面连接失败，无法确认外观已恢复");
    console.log("[restore] 未找到页面 target（应用可能已退出）");
    return;
  }

  let allPass = !connectionFailed;
  for (const session of sessions) {
    const result = await restoreSession(session);
    if (result.error) {
      console.log(`  ✘ 恢复失败: ${result.error}`);
      allPass = false;
    } else {
      console.log(`  ✔ 已恢复: 页面 target`);
    }
    session.close();
  }
  if (!allPass) throw new Error("部分页面恢复未通过");
  console.log("[restore] 完成");
}

async function runWatch(opts) {
  const skinsRoot = path.dirname(path.resolve(opts.skinDir));
  console.log(`[watch] 守护模式启动 (端口 ${opts.port}, 皮肤 ${opts.skinDir})`);
  let skin = await loadTheme({ skinDir: opts.skinDir });
  let themes = await readSkinSummaries(skinsRoot);
  const sessions = new Map();
  let syncing = false;
  let switchingNow = false;
  // 切换后的状态保存/文件监听重建放到后台串行队列，不阻塞下一次点击。
  let persisting = Promise.resolve();
  function enqueuePersist(task) {
    persisting = persisting.then(task).catch((error) => {
      console.error(`[watch] 切换状态保存失败: ${error.message}`);
    });
  }
  let restoring = false;
  let switching = Promise.resolve();
  let importing = Promise.resolve();
  let warming = false;
  let watcher = null;
  let healthCheck = null;
  const themeCache = new Map();

  async function loadSkinTheme(id) {
    if (themeCache.has(id)) return themeCache.get(id);
    const theme = await loadTheme({ skinsDir: skinsRoot, name: id });
    themeCache.set(id, theme);
    return theme;
  }

  // 逐个预热其他皮肤，点色卡时不再每次读 2MB 背景图。
  async function warmThemeCache() {
    if (warming || restoring) return;
    warming = true;
    try {
      const names = await discoverThemes({ skinsDir: skinsRoot });
      for (const name of names) {
        if (restoring) break;
        if (!themeCache.has(name)) {
          try {
            themeCache.set(name, await loadTheme({ skinsDir: skinsRoot, name }));
          } catch {}
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    } finally {
      warming = false;
    }
  }

  // 页面内标签通过 CDP binding 请求切换 / 恢复，不依赖本地 HTTP 面板。
  // binding 名带会话后缀（见 bindingNamesFor），这里按固定名前缀匹配。
  function onBindingCalled(params) {
    if (restoring) return;
    const name = String(params?.name || "");
    if (name.startsWith(`${BINDING_SWITCH}-`)) {
      try {
        const data = JSON.parse(String(params.payload || "{}"));
        if (data && typeof data.id === "string") requestSwitch(data.id);
      } catch {}
    } else if (name.startsWith(`${BINDING_RESTORE}-`)) {
      requestRestore();
    } else if (name.startsWith(`${BINDING_IMPORT}-`)) {
      try {
        requestImport(JSON.parse(String(params.payload || "{}")));
      } catch (error) {
        console.error(`[watch] 导入参数解析失败: ${error.message}`);
      }
    } else if (name.startsWith(`${BINDING_DELETE}-`)) {
      const id = String(params.payload || "").trim();
      if (id) requestDelete(id);
    }
  }

  async function switchSkin(id) {
    if (restoring) return;
    const startedAt = Date.now();
    // 立刻标记切换中：健康检查不再发起新的注入；已经在跑的那次会在稍后
    // 读取到更新后的 skin，因此不需要等待它（本机上一次健康检查可能耗时数秒）。
    switchingNow = true;
    try {
      const names = await discoverThemes({ skinsDir: skinsRoot });
      if (!names.includes(id)) {
        console.error(`[watch] 页面请求了未知皮肤: ${id}`);
        return;
      }
      const loadedAt = Date.now();
      const next = await loadSkinTheme(id);
      skin = next;
      themes = await readSkinSummaries(skinsRoot);
      const injectedAt = Date.now();
      for (const session of sessions.values()) {
        try {
          await injectToSession(session, skin, { themes });
        } catch (error) {
          console.error(`[watch] 页面内切换注入失败: ${error.message}`);
        }
      }
      // 记住选择、同步运行状态、重建文件监听都放在后台队列：
      // 注入完成即可响应下一次点击（这些收尾在本机可能耗时数秒）。
      const elapsed = Date.now() - startedAt;
      enqueuePersist(async () => {
        const beganAt = Date.now();
        await rememberTheme(id).catch(() => {});
        const state = await readRuntimeState().catch(() => null);
        if (state) {
          await writeRuntimeState({
            ...state,
            skinName: id,
            skinDir: next.directoryPath,
            themeId: id,
            switchedAt: new Date().toISOString(),
          }).catch(() => {});
        }
        if (watcher) {
          try { watcher.close(); } catch {}
          watcher = watchSkinDir(next.directoryPath);
        }
        if (Date.now() - beganAt > 500) {
          console.log(`[watch] 切换状态保存耗时 ${Date.now() - beganAt}ms`);
        }
      });
      console.log(`[watch] 页面内已切换到「${next.theme.name}」(装载 ${loadedAt - startedAt}ms, 注入 ${injectedAt - loadedAt}ms, 总计 ${elapsed}ms)`);
    } finally {
      switchingNow = false;
    }
  }

  // 连点合并：正在切换时只记住最后一次目标，避免逐个排队放大等待。
  let latestSwitch = null;

  function requestSwitch(id) {
    if (switchingNow) {
      latestSwitch = id;
      return;
    }
    switching = switching
      .then(async () => {
        await switchSkin(id);
        while (!restoring && latestSwitch && latestSwitch !== (skin.theme.id || null)) {
          const nextId = latestSwitch;
          latestSwitch = null;
          await switchSkin(nextId);
        }
      })
      .catch((error) => console.error(`[watch] 页面内切换失败: ${error.message}`));
  }

  function requestImport(payload) {
    importing = importing
      .then(() => importSkin(payload))
      .catch((error) => console.error(`[watch] 导入皮肤失败: ${error.message}`));
  }

  // 页面内导入：图片 + 页面采样出的配色 → 写入 skins/<id>/ 并立即应用。
  async function importSkin(payload) {
    if (restoring) return;
    const name = String(payload?.name || "").trim().slice(0, 30) || "自定义皮肤";
    const dataUrl = String(payload?.imageDataUrl || "");
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl);
    if (!match) throw new Error("图片格式不支持，请选择 PNG / JPEG / WebP");
    const buffer = Buffer.from(match[2], "base64");
    if (!buffer.length) throw new Error("图片内容为空");
    if (buffer.length > 20 * 1024 * 1024) throw new Error("图片超过 20MB，请压缩后再导入");

    const ext = match[1] === "jpeg" ? "jpg" : match[1];
    const id = `custom-${Date.now().toString(36)}`;
    const dir = path.join(skinsRoot, id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `background.${ext}`), buffer);

    const colors = {};
    for (const key of THEME_COLOR_KEYS) {
      colors[key] = sanitizeColor(payload?.colors?.[key]) || DEFAULT_THEME_COLORS[key];
    }
    const clampFocus = (value) => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : 0.5;
    };
    const theme = {
      id,
      name,
      version: "1.0.0",
      description: String(payload?.description || "由页面标签导入的自定义皮肤").slice(0, 80),
      appearance: payload?.appearance === "dark" ? "dark" : "light",
      background: {
        image: `background.${ext}`,
        focusX: clampFocus(payload?.focusX),
        focusY: clampFocus(payload?.focusY),
        blur: Math.min(30, Math.max(0, Number(payload?.blur) || 0)),
      },
      colors,
    };
    await fs.writeFile(path.join(dir, "theme.json"), `${JSON.stringify(theme, null, 2)}\n`);

    // 单图导入也套用内置皮肤的通用组件样式；完整皮肤包则使用自带 skin.css。
    const incomingCss = String(payload?.skinCss || "");
    if (incomingCss) {
      if (incomingCss.length > 200_000) throw new Error("skin.css 过大（上限 200KB）");
      if (/@import|url\(\s*['"]?(https?:)?\/\//i.test(incomingCss)) {
        throw new Error("skin.css 引用了外部资源，已拒绝导入");
      }
      await fs.writeFile(path.join(dir, "skin.css"), incomingCss);
    } else {
      try {
        await fs.copyFile(path.join(skinsRoot, "seaside-breeze", "skin.css"), path.join(dir, "skin.css"));
      } catch {}
    }

    themeCache.clear();
    themes = await readSkinSummaries(skinsRoot);
    await switchSkin(id);
    console.log(`[watch] 已导入皮肤「${name}」→ ${dir}`);
  }

  function requestDelete(id) {
    importing = importing
      .then(() => deleteSkin(id))
      .catch((error) => console.error(`[watch] 删除皮肤失败: ${error.message}`));
  }

  // 只允许删除自己导入的皮肤（custom-*），内置皮肤保持只读。
  async function deleteSkin(id) {
    if (restoring) return;
    if (!/^custom-[a-z0-9]+$/i.test(id)) {
      console.error(`[watch] 只能删除导入的皮肤: ${id}`);
      return;
    }
    const dir = path.join(skinsRoot, id);
    // 删除当前正在监听的皮肤前先停掉 watcher，避免目录被删后事件风暴反复报错。
    if (watcher && skin?.directoryPath && path.resolve(skin.directoryPath).toLowerCase() === path.resolve(dir).toLowerCase()) {
      try { watcher.close(); } catch {}
      watcher = null;
    }
    await fs.rm(dir, { recursive: true, force: true });
    themeCache.delete(id);
    themes = await readSkinSummaries(skinsRoot);
    const currentId = skin?.theme?.id || null;
    if (currentId === id) {
      requestSwitch(themes[0]?.id || "seaside-breeze");
    } else {
      // 重新下发配置以刷新页面里的皮肤列表（主题不变，不会重绘）。
      for (const session of sessions.values()) {
        try { await injectToSession(session, skin, { themes }); } catch {}
      }
    }
    console.log(`[watch] 已删除皮肤 ${id}`);
  }

  async function requestRestore() {
    if (restoring) return;
    restoring = true;
    // 等待后台保存结束，避免恢复官方外观后又被写回皮肤状态。
    await persisting.catch(() => {});
    if (watcher) { try { watcher.close(); } catch {} }
    if (healthCheck) clearInterval(healthCheck);
    for (const session of sessions.values()) {
      try { await restoreSession(session); } catch {}
      session.close();
    }
    sessions.clear();
    await clearRuntimeState().catch(() => {});
    console.log("[watch] 已从页面内恢复官方外观，守护进程退出");
    setTimeout(() => process.exit(0), 300);
  }

  async function synchronizeTargets(forceInject = false) {
    if (syncing || restoring || switchingNow) return;
    syncing = true;
    try {
      const targets = await listPageTargets(opts.port);
      const liveIds = new Set(targets.map(t => t.id));

      for (const [id, session] of sessions) {
        if (!liveIds.has(id) || session.closed) {
          session.close();
          sessions.delete(id);
        }
      }

      for (const target of targets) {
        let session = sessions.get(target.id);
        if (!session || session.closed) {
          try {
            session = await new CdpSession(target, opts.port).open();
            sessions.set(target.id, session);
            session.on("Runtime.bindingCalled", onBindingCalled);
            forceInject = true;
            console.log(`[watch] 发现页面: 页面 target`);
          } catch (e) {
            console.error(`[watch] 连接页面失败: ${e.message}`);
            continue;
          }
        }

        try {
          const state = await verifySession(session, skin);
          if (!state.error && !state.isAppPage) continue;
          const expectsBackground = Boolean(skin.backgroundDataUrl && state.hasChatLayout);
          const needsInject = forceInject || state.error || !state.hasMarker || !state.hasStyle || !state.hasVars || !state.hasTag || state.markerTheme !== skin.theme.id || (expectsBackground && !state.hasBg);
          if (needsInject && !switchingNow) {
            const injected = await injectToSession(session, skin, { themes });
            if (injected && injected.ok !== false) console.log(`[watch] 已注入: 页面 target`);
          }
        } catch (e) {
          console.error(`[watch] 页面检查/注入失败: ${e.message}`);
          session.close();
          sessions.delete(target.id);
        }
      }
    } catch (e) {
      if (sessions.size > 0) console.error(`[watch] CDP 暂不可用: ${e.message}`);
      for (const session of sessions.values()) session.close();
      sessions.clear();
    } finally {
      syncing = false;
    }
  }

  function watchSkinDir(dir) {
    let lastError = "";
    return watchFs(dir, { recursive: true }, async (eventType, filename) => {
      if (!filename || restoring) return;
      console.log(`[watch] 皮肤文件变化: ${filename} (${eventType})，重新加载...`);
      try {
        themeCache.clear();
        skin = await loadTheme({ skinDir: dir });
        themes = await readSkinSummaries(skinsRoot);
        await synchronizeTargets(true);
        lastError = "";
        console.log("[watch] 热更新完成");
      } catch (e) {
        // 皮肤目录已被删除时停止监听并只记录一次，避免大量重复报错。
        if (e.message.includes("皮肤配置不存在")) {
          if (lastError !== e.message) console.error(`[watch] 重新加载皮肤失败: ${e.message}`);
          lastError = e.message;
          if (watcher) { try { watcher.close(); } catch {} watcher = null; }
          return;
        }
        if (lastError !== e.message) console.error(`[watch] 重新加载皮肤失败: ${e.message}`);
        lastError = e.message;
      }
    });
  }

  await synchronizeTargets(true);

  watcher = watchSkinDir(skin.directoryPath);

  // 空闲时预热其余皮肤，后续点击色卡可即时切换。
  setTimeout(() => { warmThemeCache(); }, 3000);

  // 同时承担三件事：发现新 target、页面导航后重新注入、样式节点被移除后的自愈。
  healthCheck = setInterval(() => synchronizeTargets(false), 3000);

  const shutdown = () => {
    console.log("\n[watch] 收到退出信号，正在停止...");
    if (healthCheck) clearInterval(healthCheck);
    if (watcher) { try { watcher.close(); } catch {} }
    for (const session of sessions.values()) session.close();
    sessions.clear();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  console.log("[watch] 守护进程运行中（Ctrl+C 停止）...");
  await new Promise(() => {});
}

// ============================================================
// 入口
// ============================================================
async function main() {
  try {
    const opts = parseArgs(process.argv);
    switch (opts.mode) {
      case "once": await runOnce(opts); break;
      case "watch": await runWatch(opts); break;
      case "verify": await runVerify(opts); break;
      case "restore": await runRestore(opts); break;
      default: throw new Error(`未知模式: ${opts.mode}`);
    }
  } catch (e) {
    console.error(`\n❌ 失败: ${e.message}`);
    if (e.stack && process.env.DEBUG) console.error(e.stack);
    process.exit(1);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main();
}
