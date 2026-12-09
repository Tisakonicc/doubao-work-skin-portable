// 豆包页面内的皮肤标签与画廊弹窗。由注入器先加载本文件，再调用 install(config)。
(function () {
  "use strict";
  // 热更新：页面里可能已经存在旧版本模块，先让它清理自己的 DOM 与监听，
  // 再由本文件重新定义，避免旧 UI（缺少导入/设置）一直驻留。
  if (window.__DWS_TAG__) {
    try { window.__DWS_TAG__.remove(); } catch (error) {}
  }

  var TAG_ID = "doubao-work-skin-tag";
  var POPUP_ID = "doubao-work-skin-tag-popup";
  var STYLE_ID = "doubao-work-skin-tag-style";
  var TOAST_ID = "doubao-work-skin-tag-toast";
  var SETTINGS_KEY = "dws.tag.settings.v1";
  var SWITCH_BINDING = "__dwsSwitchSkin";
  var DELETE_BINDING = "__dwsDeleteSkin";
  var RESTORE_BINDING = "__dwsRestoreSkin";
  var IMPORT_BINDING = "__dwsImportSkin";
  var FEATURED = ["seaside-breeze", "sunlit-atelier", "windborne-terrace", "lucy-lunar-morning"];
  // 与注入器 buildVariableCss 的颜色变量映射保持一致，用于点击瞬间预变色。
  var COLOR_VARS = {
    "bg-primary": "--dws-bg",
    "bg-secondary": "--dws-panel",
    "bg-tertiary": "--dws-panel-alt",
    "text-primary": "--dws-text",
    "text-secondary": "--dws-text-muted",
    "text-tertiary": "--dws-text-subtle",
    "accent": "--dws-accent",
    "accent-alt": "--dws-accent-alt",
    "border": "--dws-line",
    "sidebar-bg": "--dws-sidebar",
    "card-bg": "--dws-card",
    "input-bg": "--dws-input",
    "selection-color": "--dws-selection-color",
  };

  var state = {
    config: null,
    view: "grid",
    popup: null,
    settings: loadSettings(),
    rotateTimer: null,
    media: null,
    mediaHandler: null,
    pendingSwitch: null,
    pendingName: "",
    toastTimer: null,
    importDraft: null,
  };

  function loadSettings() {
    var defaults = { rotate: 0, autoFollow: false, light: "seaside-breeze", dark: "cyberpunk-neon" };
    try {
      var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      return {
        rotate: [0, 5, 15, 30].indexOf(Number(saved.rotate)) === -1 ? 0 : Number(saved.rotate),
        autoFollow: Boolean(saved.autoFollow),
        light: typeof saved.light === "string" ? saved.light : defaults.light,
        dark: typeof saved.dark === "string" ? saved.dark : defaults.dark,
      };
    } catch (error) {
      return defaults;
    }
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch (error) {}
  }

  function orderedThemes() {
    var themes = (state.config && state.config.themes) || [];
    var featured = FEATURED.map(function (id) {
      return themes.filter(function (theme) { return theme.id === id; })[0];
    }).filter(Boolean);
    var rest = themes.filter(function (theme) { return FEATURED.indexOf(theme.id) === -1; });
    return featured.concat(rest);
  }

  function themeName(id) {
    var found = orderedThemes().filter(function (theme) { return theme.id === id; })[0];
    return found ? found.name : id;
  }

  function currentThemeId() {
    return (state.config && state.config.themeId) || null;
  }

  function notify(text, keep) {
    var toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement("div");
      toast.id = TOAST_ID;
      document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.setAttribute("data-visible", "1");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      toast.removeAttribute("data-visible");
    }, keep || 2600);
  }

  // 点击色卡时先把颜色变量改成目标皮肤，颜色立即变化；背景图随后由注入器补上。
  function previewTheme(theme) {
    if (!theme) return;
    var style = document.getElementById("doubao-work-skin-vars");
    if (style && theme.colors) {
      var lines = [];
      Object.keys(COLOR_VARS).forEach(function (key) {
        if (theme.colors[key]) lines.push("  " + COLOR_VARS[key] + ": " + theme.colors[key] + ";");
      });
      if (lines.length) style.textContent = ":root {\n" + lines.join("\n") + "\n}\n";
    }
    if (theme.appearance === "light" || theme.appearance === "dark") {
      document.documentElement.setAttribute("data-theme", theme.appearance);
    }
  }

  // 删除导入的皮肤：第一次点 × 进入确认态，3 秒内再点才真正删除。
  function confirmDelete(id, button) {
    if (button.getAttribute("data-confirm") === "1") {
      var fn = window[DELETE_BINDING];
      if (typeof fn !== "function") {
        notify("换肤服务未就绪，请稍后重试");
        return;
      }
      button.removeAttribute("data-confirm");
      button.textContent = "…";
      notify("正在删除「" + themeName(id) + "」…");
      fn(id);
      return;
    }
    button.setAttribute("data-confirm", "1");
    button.textContent = "删?";
    notify("再点一次 × 确认删除「" + themeName(id) + "」", 3500);
    setTimeout(function () {
      if (button.getAttribute("data-confirm") === "1") {
        button.removeAttribute("data-confirm");
        button.textContent = "×";
      }
    }, 3500);
  }

  function switchTo(id, card) {
    var fn = window[SWITCH_BINDING];
    if (typeof fn !== "function") {
      notify("换肤服务未就绪，请稍后重试");
      return false;
    }
    var theme = orderedThemes().filter(function (t) { return t.id === id; })[0];
    previewTheme(theme);
    state.pendingSwitch = id;
    state.pendingName = themeName(id);
    if (card) card.setAttribute("data-pending", "1");
    notify("正在切换到「" + state.pendingName + "」…", 8000);
    fn(JSON.stringify({ id: id }));
    // 等页面真正应用后再关闭弹窗，避免"点了没反应"的错觉。
    var startedAt = Date.now();
    var timer = setInterval(function () {
      var active = (window.__DOUBAO_WORK_SKIN_ACTIVE__ || {}).themeId;
      if (active === id) {
        clearInterval(timer);
        if (card) card.removeAttribute("data-pending");
        closePopup();
        notify("已切换到「" + themeName(id) + "」");
      } else if (Date.now() - startedAt > 8000) {
        clearInterval(timer);
        if (card) card.removeAttribute("data-pending");
        notify("切换超时，请重试");
      }
    }, 120);
    return true;
  }

  function restoreOfficial() {
    var fn = window[RESTORE_BINDING];
    if (typeof fn !== "function") {
      notify("换肤服务未就绪");
      return;
    }
    closePopup();
    notify("正在恢复官方外观…");
    fn("restore");
  }

  function autoTarget() {
    if (!state.media) return null;
    return state.media.matches ? state.settings.dark : state.settings.light;
  }

  function syncAutoFollow() {
    if (!state.settings.autoFollow) return;
    var target = autoTarget();
    if (target && target !== currentThemeId()) switchTo(target);
  }

  function startRotation() {
    clearInterval(state.rotateTimer);
    state.rotateTimer = null;
    var minutes = Number(state.settings.rotate) || 0;
    var themes = orderedThemes();
    if (minutes <= 0 || themes.length < 2) return;
    state.rotateTimer = setInterval(function () {
      var list = orderedThemes();
      if (list.length < 2) return;
      var index = list.findIndex(function (theme) { return theme.id === currentThemeId(); });
      var next = list[(index + 1 + list.length) % list.length];
      switchTo(next.id);
    }, minutes * 60 * 1000);
  }

  // ── 页面内 UI 构建 ──
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function iconButton(label, onClick) {
    var button = el("button", "dws-tag-icon-btn", label);
    button.type = "button";
    button.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function buildCards() {
    var grid = el("div", "dws-tag-grid");
    var themes = orderedThemes();
    var current = currentThemeId();
    themes.forEach(function (theme) {
      var card = el("button", "dws-tag-card");
      card.type = "button";
      card.style.setProperty("--card-a", theme.accent || "#8b7bff");
      card.style.setProperty("--card-b", theme.accentAlt || "#4fd1a5");
      if (theme.id === current) card.setAttribute("data-current", "1");
      card.appendChild(el("span", "dws-tag-name", theme.name || theme.id));
      card.appendChild(el("span", "dws-tag-id", theme.id));
      if (theme.id === current) {
        var badge = el("span", "dws-tag-badge", "当前");
        card.appendChild(badge);
      }
      if (theme.id.indexOf("custom-") === 0) {
        var remove = el("button", "dws-tag-remove", "×");
        remove.type = "button";
        remove.setAttribute("aria-label", "删除皮肤");
        remove.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          confirmDelete(theme.id, remove);
        });
        card.appendChild(remove);
      }
      card.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        switchTo(theme.id, card);
      });
      grid.appendChild(card);
    });
    if (!themes.length) grid.appendChild(el("p", "dws-tag-sub", "未发现可用皮肤"));
    return grid;
  }

  function buildSettings() {
    var wrap = el("div", "dws-tag-view");

    var rotateRow = el("label", "dws-tag-row");
    rotateRow.appendChild(el("span", "dws-tag-label", "自动轮换皮肤"));
    var rotate = el("select", "dws-tag-select");
    [[0, "关闭"], [5, "每 5 分钟"], [15, "每 15 分钟"], [30, "每 30 分钟"]].forEach(function (option) {
      var item = el("option", "", option[1]);
      item.value = String(option[0]);
      if (Number(state.settings.rotate) === option[0]) item.selected = true;
      rotate.appendChild(item);
    });
    rotate.addEventListener("change", function () {
      state.settings.rotate = Number(rotate.value) || 0;
      saveSettings();
      startRotation();
      notify(state.settings.rotate > 0 ? "已开启自动轮换" : "已关闭自动轮换");
    });
    rotateRow.appendChild(rotate);
    wrap.appendChild(rotateRow);

    var followRow = el("label", "dws-tag-row");
    followRow.appendChild(el("span", "dws-tag-label", "跟随系统深浅色"));
    var follow = el("input");
    follow.type = "checkbox";
    follow.className = "dws-tag-check";
    follow.checked = state.settings.autoFollow;
    follow.addEventListener("change", function () {
      state.settings.autoFollow = follow.checked;
      saveSettings();
      syncAutoFollow();
      notify(follow.checked ? "已开启跟随系统" : "已关闭跟随系统");
    });
    followRow.appendChild(follow);
    wrap.appendChild(followRow);

    [["light", "浅色模式皮肤"], ["dark", "深色模式皮肤"]].forEach(function (pair) {
      var key = pair[0];
      var row = el("label", "dws-tag-row");
      row.appendChild(el("span", "dws-tag-label", pair[1]));
      var select = el("select", "dws-tag-select");
      orderedThemes().forEach(function (theme) {
        var item = el("option", "", theme.name + "（" + theme.id + "）");
        item.value = theme.id;
        if (state.settings[key] === theme.id) item.selected = true;
        select.appendChild(item);
      });
      select.addEventListener("change", function () {
        state.settings[key] = select.value;
        saveSettings();
        if (state.settings.autoFollow) syncAutoFollow();
      });
      row.appendChild(select);
      wrap.appendChild(row);
    });

    wrap.appendChild(el("p", "dws-tag-tip", "自动轮换与跟随系统默认关闭，只有打开后才会自动切换。"));
    return wrap;
  }

  function buildImport() {
    var wrap = el("div", "dws-tag-view");

    var pickRow = el("div", "dws-tag-row");
    pickRow.appendChild(el("span", "dws-tag-label", "背景图片"));
    var fileButton = el("button", "dws-tag-btn", "选择图片…");
    fileButton.type = "button";
    var fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.style.display = "none";
    fileButton.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      fileInput.click();
    });
    pickRow.appendChild(fileButton);

    var packButton = el("button", "dws-tag-btn", "导入皮肤包…");
    packButton.type = "button";
    var packInput = el("input");
    packInput.type = "file";
    packInput.setAttribute("multiple", "");
    packInput.setAttribute("webkitdirectory", "");
    packInput.style.display = "none";
    packButton.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      packInput.click();
    });
    pickRow.appendChild(packButton);
    wrap.appendChild(pickRow);
    wrap.appendChild(fileInput);
    wrap.appendChild(packInput);
    wrap.appendChild(el("p", "dws-tag-tip", "皮肤包是一个文件夹（theme.json + 背景图 + skin.css），效果与内置皮肤一致。"));

    var previewBox = el("div", "dws-tag-preview");
    previewBox.setAttribute("data-empty", "1");
    previewBox.textContent = "未选择图片";
    wrap.appendChild(previewBox);

    var nameRow = el("label", "dws-tag-row");
    nameRow.appendChild(el("span", "dws-tag-label", "皮肤名称"));
    var nameInput = el("input", "dws-tag-input");
    nameInput.maxLength = 30;
    nameInput.placeholder = "例如：我的壁纸";
    nameRow.appendChild(nameInput);
    wrap.appendChild(nameRow);

    var appearanceRow = el("label", "dws-tag-row");
    appearanceRow.appendChild(el("span", "dws-tag-label", "明暗外观"));
    var appearance = el("select", "dws-tag-select");
    var lightOption = el("option", "", "浅色");
    lightOption.value = "light";
    lightOption.selected = true;
    var darkOption = el("option", "", "深色");
    darkOption.value = "dark";
    appearance.appendChild(lightOption);
    appearance.appendChild(darkOption);
    appearanceRow.appendChild(appearance);
    wrap.appendChild(appearanceRow);

    function addSelectRow(labelText, options, initial) {
      var row = el("label", "dws-tag-row");
      row.appendChild(el("span", "dws-tag-label", labelText));
      var select = el("select", "dws-tag-select");
      options.forEach(function (item) {
        var option = el("option", "", item[1]);
        option.value = item[0];
        if (item[0] === initial) option.selected = true;
        select.appendChild(option);
      });
      row.appendChild(select);
      wrap.appendChild(row);
      return select;
    }
    // ── 配色：不同区域的颜色可自行调整，默认取背景图采样值 ──
    var COLOR_FIELDS = [
      ["accent", "强调色", 1],
      ["bg-primary", "背景色", 1],
      ["sidebar-bg", "侧栏", 0.84],
      ["card-bg", "卡片", 0.89],
      ["text-primary", "文字", 1],
      ["border", "边框", 0.2],
    ];
    var colorInputs = {};
    function parseAlpha(value, fallback) {
      var match = String(value || "").match(/^\s*(?:rgba|hsla)\(([^)]*)\)\s*$/i);
      if (match) {
        var parts = match[1].split(",");
        var last = Number(parts[parts.length - 1]);
        if (Number.isFinite(last)) return last;
      }
      return fallback;
    }
    function toHex(value) {
      var canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#808080";
      ctx.fillStyle = String(value || "#808080");
      ctx.fillRect(0, 0, 1, 1);
      var data = ctx.getImageData(0, 0, 1, 1).data;
      return "#" + [data[0], data[1], data[2]].map(function (n) {
        return ("0" + n.toString(16)).slice(-2);
      }).join("");
    }
    function hexToColor(hex, alpha) {
      if (alpha >= 1) return hex;
      var r = parseInt(hex.slice(1, 3), 16);
      var g = parseInt(hex.slice(3, 5), 16);
      var b = parseInt(hex.slice(5, 7), 16);
      return "rgba(" + r + ", " + g + ", " + b + ", " + alpha + ")";
    }
    function applyColorsToInputs(colors) {
      COLOR_FIELDS.forEach(function (field) {
        var key = field[0];
        var input = colorInputs[key];
        if (!input) return;
        var value = colors && colors[key] ? colors[key] : null;
        if (!value) return;
        input.value = toHex(value);
        input.setAttribute("data-alpha", String(parseAlpha(value, field[2])));
      });
    }
    var colorHead = el("p", "dws-tag-tip", "配色（默认自动匹配背景图，可逐项调整）");
    wrap.appendChild(colorHead);
    COLOR_FIELDS.forEach(function (field) {
      var row = el("label", "dws-tag-row");
      row.appendChild(el("span", "dws-tag-label", field[1]));
      var input = el("input", "dws-tag-color");
      input.type = "color";
      input.value = "#808080";
      input.setAttribute("data-alpha", String(field[2]));
      row.appendChild(input);
      wrap.appendChild(row);
      colorInputs[field[0]] = input;
    });

    var focusXSelect = addSelectRow("背景水平", [["0.5", "居中"], ["0", "偏左"], ["1", "偏右"], ["0.25", "偏左"], ["0.75", "偏右"]], "0.5");
    var focusYSelect = addSelectRow("背景垂直", [["0.5", "居中"], ["0", "偏上"], ["1", "偏下"]], "0.5");
    var blurSelect = addSelectRow("背景模糊", [["0", "不模糊"], ["6", "轻度"], ["12", "中度"], ["20", "重度"]], "0");

    var actions = el("div", "dws-tag-actions");
    var back = el("button", "dws-tag-btn", "返回");
    back.type = "button";
    back.addEventListener("click", function (event) {
      event.preventDefault();
      state.view = "grid";
      renderPopup();
    });
    var submit = el("button", "dws-tag-btn dws-tag-primary", "导入并应用");
    submit.type = "button";
    submit.disabled = true;
    actions.appendChild(back);
    actions.appendChild(submit);
    wrap.appendChild(actions);

    function updateSubmit() {
      submit.disabled = !state.importDraft;
      submit.textContent = state.importDraft ? "导入并应用" : "请先选择图片";
    }

    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
        notify("请选择 PNG / JPEG / WebP 图片");
        return;
      }
      if (file.size > 12 * 1024 * 1024) {
        notify("图片不能超过 12MB");
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        var image = new Image();
        image.onload = function () {
          var sample = sampleImage(image);
          var optimized = optimizeImage(image) || String(reader.result);
          state.importDraft = {
            name: nameInput.value.trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 30) || "自定义皮肤",
            appearance: sample.appearance,
            imageDataUrl: optimized,
            colors: sample.colors,
          };
          appearance.value = sample.appearance;
          applyColorsToInputs(sample.colors);
          if (!nameInput.value.trim()) nameInput.value = state.importDraft.name;
          previewBox.textContent = "";
          previewBox.setAttribute("data-empty", "0");
          var img = document.createElement("img");
          img.src = optimized;
          img.alt = "";
          previewBox.appendChild(img);
          submit.textContent = "导入并应用";
          submit.disabled = false;
          updateSubmit();
        };
        image.onerror = function () { notify("图片读取失败，请换一张"); };
        image.src = String(reader.result);
      };
      reader.onerror = function () { notify("图片读取失败，请换一张"); };
      reader.readAsDataURL(file);
    });

    // 读取完整皮肤包：theme.json + 背景图 + skin.css。
    packInput.addEventListener("change", function () {
      var files = Array.prototype.slice.call(packInput.files || []);
      if (!files.length) return;
      var clean = files.filter(function (f) { return (f.webkitRelativePath || "").indexOf("__MACOSX") === -1; });
      var themeFile = clean.filter(function (f) { return /(^|\/)theme\.json$/i.test(f.webkitRelativePath || f.name); })[0];
      var cssFile = clean.filter(function (f) { return /(^|\/)skin\.css$/i.test(f.webkitRelativePath || f.name); })[0];
      var images = clean.filter(function (f) { return /^image\/(png|jpeg|webp)$/i.test(f.type); });
      if (!themeFile) { notify("皮肤包里没有 theme.json"); return; }
      if (!images.length) { notify("皮肤包里没有背景图片"); return; }
      var bgFile = images[0];
      var readText = function (file) {
        return new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onload = function () { resolve(String(reader.result || "")); };
          reader.onerror = function () { resolve(""); };
          reader.readAsText(file);
        });
      };
      var readData = function (file) {
        return new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onload = function () { resolve(String(reader.result || "")); };
          reader.onerror = function () { resolve(""); };
          reader.readAsDataURL(file);
        });
      };
      Promise.all([readText(themeFile), cssFile ? readText(cssFile) : Promise.resolve(""), readData(bgFile)]).then(function (result) {
        var theme = null;
        try { theme = JSON.parse(result[0]); } catch (error) {}
        if (!theme) { notify("theme.json 格式不正确"); return; }
        var image = new Image();
        image.onload = function () {
          var sample = sampleImage(image);
          var optimized = optimizeImage(image) || result[2];
          var colors = {};
          Object.keys(sample.colors).forEach(function (key) { colors[key] = sample.colors[key]; });
          if (theme.colors) Object.keys(theme.colors).forEach(function (key) { colors[key] = theme.colors[key]; });
          state.importDraft = {
            name: String(theme.name || bgFile.name.replace(/\.[^.]+$/, "") || "自定义皮肤").slice(0, 30),
            appearance: theme.appearance === "dark" ? "dark" : (theme.appearance === "light" ? "light" : sample.appearance),
            imageDataUrl: optimized,
            colors: colors,
            skinCss: result[1] || "",
          };
          var setSelectValue = function (select, value) {
            var next = String(value);
            var exists = Array.prototype.some.call(select.options, function (option) { return option.value === next; });
            if (exists) select.value = next;
          };
          if (theme.background) {
            if (theme.background.focusX != null) setSelectValue(focusXSelect, theme.background.focusX);
            if (theme.background.focusY != null) setSelectValue(focusYSelect, theme.background.focusY);
            if (theme.background.blur != null) setSelectValue(blurSelect, theme.background.blur);
          }
          nameInput.value = state.importDraft.name;
          appearance.value = state.importDraft.appearance;
          applyColorsToInputs(colors);
          previewBox.textContent = "";
          previewBox.setAttribute("data-empty", "0");
          var img = document.createElement("img");
          img.src = optimized;
          img.alt = "";
          previewBox.appendChild(img);
          updateSubmit();
          notify("已读取皮肤包「" + state.importDraft.name + "」，点「导入并应用」生效");
        };
        image.onerror = function () { notify("皮肤包里的背景图片无法读取"); };
        image.src = result[2];
      });
    });

    nameInput.addEventListener("input", function () {
      if (state.importDraft) state.importDraft.name = nameInput.value.trim().slice(0, 30) || state.importDraft.name;
    });
    appearance.addEventListener("change", function () {
      if (state.importDraft) state.importDraft.appearance = appearance.value;
    });

    submit.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      var draft = state.importDraft;
      if (!draft) return;
      var fn = window[IMPORT_BINDING];
      if (typeof fn !== "function") {
        notify("换肤服务未就绪，无法导入");
        return;
      }
      var name = (nameInput.value.trim() || draft.name || "自定义皮肤").slice(0, 30);
      notify("正在导入「" + name + "」…", 6000);
      closePopup();
      state.pendingSwitch = "custom";
      state.pendingName = name;
      state.importDraft = null;
      fn(JSON.stringify({
        name: name,
        appearance: draft.appearance || appearance.value,
        description: "由标签面板导入的自定义皮肤",
        imageDataUrl: draft.imageDataUrl,
        colors: (function () {
          var merged = {};
          var source = draft.colors || {};
          Object.keys(source).forEach(function (key) { merged[key] = source[key]; });
          COLOR_FIELDS.forEach(function (field) {
            var input = colorInputs[field[0]];
            if (!input) return;
            var alpha = Number(input.getAttribute("data-alpha"));
            merged[field[0]] = hexToColor(input.value, Number.isFinite(alpha) ? alpha : field[2]);
          });
          return merged;
        })(),
        skinCss: draft.skinCss || "",
        focusX: Number(focusXSelect.value),
        focusY: Number(focusYSelect.value),
        blur: Number(blurSelect.value),
      }));
    });

    updateSubmit();
    return wrap;
  }

  function renderPopup() {
    var popup = document.getElementById(POPUP_ID);
    if (!popup) return;
    popup.textContent = "";

    var head = el("div", "dws-tag-head");
    var titles = el("div", "dws-tag-head-titles");
    titles.appendChild(el("p", "dws-tag-title", "皮肤画廊"));
    var subText = state.pendingSwitch ? "正在应用…" : "点击色卡立即切换";
    titles.appendChild(el("p", "dws-tag-sub", subText));
    head.appendChild(titles);

    var headActions = el("div", "dws-tag-head-actions");
    headActions.appendChild(iconButton("＋", function () {
      state.view = "import";
      state.importDraft = null;
      renderPopup();
    }));
    headActions.appendChild(iconButton("⋯", function () {
      state.view = state.view === "settings" ? "grid" : "settings";
      renderPopup();
    }));
    head.appendChild(headActions);
    popup.appendChild(head);

    if (state.view === "settings") popup.appendChild(buildSettings());
    else if (state.view === "import") popup.appendChild(buildImport());
    else popup.appendChild(buildCards());

    var foot = el("div", "dws-tag-foot");
    var hint = el("span", "dws-tag-hint", state.view === "grid" ? "Esc 关闭" : "设置仅保存在本机");
    foot.appendChild(hint);
    if (state.view === "grid") {
      var importButton = el("button", "dws-tag-restore", "导入皮肤");
      importButton.type = "button";
      importButton.addEventListener("click", function (event) {
        event.preventDefault();
        state.view = "import";
        state.importDraft = null;
        renderPopup();
      });
      foot.appendChild(importButton);
      var restore = el("button", "dws-tag-restore", "恢复官方外观");
      restore.type = "button";
      restore.addEventListener("click", function (event) {
        event.preventDefault();
        restoreOfficial();
      });
      foot.appendChild(restore);
    }
    popup.appendChild(foot);
  }

  function openPopup() {
    if (document.getElementById(POPUP_ID)) return;
    if (!state.config || !document.body) return;
    // 每次新打开都回到画廊首页，避免上次停在设置/导入页造成困惑。
    state.view = "grid";
    var popup = el("div");
    popup.id = POPUP_ID;
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "豆包皮肤画廊");
    popup.addEventListener("click", function (event) { event.stopPropagation(); });
    document.body.appendChild(popup);
    state.popup = popup;
    renderPopup();

    var closeOnOutside = function (event) {
      var tag = document.getElementById(TAG_ID);
      if (!popup.contains(event.target) && event.target !== tag) closePopup();
    };
    var closeOnEscape = function (event) {
      if (event.key === "Escape") closePopup();
    };
    setTimeout(function () {
      document.addEventListener("mousedown", closeOnOutside, true);
      document.addEventListener("keydown", closeOnEscape);
    }, 0);
    popup.__dwsClose = function () {
      document.removeEventListener("mousedown", closeOnOutside, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }

  function closePopup() {
    var popup = document.getElementById(POPUP_ID);
    if (!popup) return;
    if (popup.__dwsClose) popup.__dwsClose();
    popup.remove();
  }

  // ── 从图片采样生成配色 ──
  // 导入前缩放到桌面尺寸并转 WebP/JPEG，避免几 MB 原图拖慢注入。
  function optimizeImage(image) {
    var maxSide = 1600;
    var scale = Math.min(1, maxSide / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
    var width = Math.max(1, Math.round((image.naturalWidth || maxSide) * scale));
    var height = Math.max(1, Math.round((image.naturalHeight || maxSide) * scale));
    var canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    var context = canvas.getContext("2d");
    if (!context) return "";
    context.drawImage(image, 0, 0, width, height);
    try {
      var webp = canvas.toDataURL("image/webp", 0.86);
      if (webp.indexOf("data:image/webp") === 0) return webp;
    } catch (error) {}
    try {
      return canvas.toDataURL("image/jpeg", 0.88);
    } catch (error) {
      return "";
    }
  }

  function sampleImage(image) {
    var width = 96;
    var height = Math.max(1, Math.round((image.naturalHeight || image.height) * width / (image.naturalWidth || image.width)));
    var canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, width, height);
    var data = ctx.getImageData(0, 0, width, height).data;
    var r = 0, g = 0, b = 0, count = 0, luminance = 0;
    var buckets = {};
    for (var i = 0; i < data.length; i += 4) {
      r += data[i]; g += data[i + 1]; b += data[i + 2]; count++;
      var max = Math.max(data[i], data[i + 1], data[i + 2]);
      var min = Math.min(data[i], data[i + 1], data[i + 2]);
      var sat = max === 0 ? 0 : (max - min) / max;
      if (sat < 0.18) continue;
      var hue = rgbHue(data[i], data[i + 1], data[i + 2]);
      var key = Math.round(hue / 15) * 15;
      buckets[key] = buckets[key] || { weight: 0, sat: 0, light: 0, n: 0 };
      buckets[key].weight += sat;
      buckets[key].sat += sat;
      buckets[key].light += (max + min) / 510;
      buckets[key].n++;
    }
    r = Math.round(r / Math.max(1, count));
    g = Math.round(g / Math.max(1, count));
    b = Math.round(b / Math.max(1, count));
    luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    var ranked = Object.keys(buckets).map(function (key) {
      return { hue: Number(key), weight: buckets[key].weight, sat: buckets[key].sat / buckets[key].n, light: buckets[key].light / buckets[key].n };
    }).sort(function (a, b) { return b.weight - a.weight; });
    var primary = ranked[0] || { hue: 220, sat: 0.4, light: 0.5 };
    var secondary = ranked[1] || { hue: (primary.hue + 40) % 360, sat: primary.sat, light: primary.light };
    var dark = luminance < 0.42;
    var H = Math.round(primary.hue);
    var H2 = Math.round(secondary.hue);
    var S = Math.min(72, Math.max(30, Math.round(primary.sat * 100)));
    var accent = hsl(H, S, dark ? 64 : 44);
    var accentAlt = hsl(H2, Math.min(70, Math.max(32, Math.round(secondary.sat * 100))), dark ? 66 : 52);
    var colors = dark ? {
      "bg-primary": hsl(H, 24, 9),
      "bg-secondary": hsl(H, 22, 12),
      "bg-tertiary": hsl(H, 20, 16),
      "text-primary": hsl(H, 16, 96),
      "text-secondary": hsl(H, 10, 78),
      "text-tertiary": hsl(H, 8, 60),
      "accent": accent,
      "accent-alt": accentAlt,
      "border": hsla(H, 40, 70, 0.18),
      "sidebar-bg": hsla(H, 22, 10, 0.85),
      "card-bg": hsla(H, 20, 14, 0.9),
      "input-bg": hsla(H, 20, 13, 0.95),
      "selection-color": hsla(H, 55, 30, 1)
    } : {
      "bg-primary": hsl(H, 38, 95),
      "bg-secondary": hsl(H, 32, 97),
      "bg-tertiary": hsl(H, 26, 99),
      "text-primary": hsl(H, 18, 16),
      "text-secondary": hsl(H, 12, 34),
      "text-tertiary": hsl(H, 10, 52),
      "accent": accent,
      "accent-alt": accentAlt,
      "border": hsla(H, 30, 44, 0.18),
      "sidebar-bg": hsla(H, 32, 96, 0.85),
      "card-bg": hsla(H, 22, 99, 0.9),
      "input-bg": hsla(H, 22, 99, 0.95),
      "selection-color": hsla(H, 60, 92, 1)
    };
    return { colors: colors, appearance: dark ? "dark" : "light" };
  }

  function rgbHue(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return 0;
    var h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    return h < 0 ? h + 360 : h;
  }

  function hsl(h, s, l) { return "hsl(" + h + ", " + s + "%, " + l + "%)"; }
  function hsla(h, s, l, a) { return "hsla(" + h + ", " + s + "%, " + l + "%, " + a + ")"; }

  // ── 注入入口 ──
  function applyStyle(css) {
    var style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    if (css && style.textContent !== css) style.textContent = css;
  }

  function ensureTag() {
    if (!document.body) return;
    var tag = document.getElementById(TAG_ID);
    if (!tag) {
      tag = document.createElement("button");
      tag.id = TAG_ID;
      tag.type = "button";
      tag.title = "豆包皮肤画廊";
      tag.setAttribute("aria-haspopup", "dialog");
      var dot = document.createElement("span");
      dot.className = "dws-tag-dot";
      tag.appendChild(dot);
      tag.appendChild(document.createTextNode("皮肤"));
      tag.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (document.getElementById(POPUP_ID)) closePopup();
        else openPopup();
      });
      document.body.appendChild(tag);
    }
  }

  function install(config) {
    if (!config || !document.body) return;
    var previousTheme = state.config && state.config.themeId;
    state.config = config;
    applyStyle(config.tagCss || "");
    ensureTag();

    if (state.pendingSwitch === "custom" && config.themeId && String(config.themeId).indexOf("custom-") === 0) {
      notify("已导入并应用「" + (config.themeName || state.pendingName) + "」", 3200);
      state.pendingSwitch = null;
    } else if (state.pendingSwitch && config.themeId === state.pendingSwitch) {
      notify("已切换到「" + (config.themeName || state.pendingName) + "」", 2000);
      state.pendingSwitch = null;
    } else if (previousTheme && config.themeId && previousTheme !== config.themeId) {
      notify("已切换到「" + (config.themeName || config.themeId) + "」", 2000);
    }

    if (!state.media) {
      state.media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
      if (state.media) {
        state.mediaHandler = function () { syncAutoFollow(); };
        if (state.media.addEventListener) state.media.addEventListener("change", state.mediaHandler);
        else if (state.media.addListener) state.media.addListener(state.mediaHandler);
      }
    }

    startRotation();
    if (document.getElementById(POPUP_ID)) renderPopup();
  }

  function remove() {
    clearInterval(state.rotateTimer);
    state.rotateTimer = null;
    clearTimeout(state.toastTimer);
    if (state.media) {
      if (state.mediaHandler) {
        if (state.media.removeEventListener) state.media.removeEventListener("change", state.mediaHandler);
        else if (state.media.removeListener) state.media.removeListener(state.mediaHandler);
      }
      state.media = null;
      state.mediaHandler = null;
    }
    closePopup();
    var nodes = [TOAST_ID, TAG_ID, STYLE_ID];
    nodes.forEach(function (id) {
      var node = document.getElementById(id);
      if (node) node.remove();
    });
    state.pendingSwitch = null;
  }

  if (!document.getElementById(STYLE_ID) && document.head) {
    // 样式随 install 一起写入；这里不提前创建，避免空样式节点。
  }

  window.__DWS_TAG__ = { install: install, remove: remove };
})();
