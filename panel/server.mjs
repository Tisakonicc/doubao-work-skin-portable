#!/usr/bin/env node
// 豆包皮肤画廊面板：本地只读浏览 + 一键切换皮肤。
// 仅监听 127.0.0.1，所有写操作需要页面内一次性令牌，避免其他网页调用本地接口。
import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

import { DEFAULT_SKINS_DIR } from "../src/theme.mjs";
import { findDoubaoWorkPid, readRuntimeState, runtimePaths } from "../src/runtime.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, "..");
const IS_WIN = process.platform === "win32";
const DEFAULT_PORT = 9480;
const PANEL_HTML = path.join(HERE, "index.html");
const CLI_ENTRY = path.join(PROJECT_ROOT, "skin.mjs");
const TOKEN = randomBytes(16).toString("hex");

const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error("请求体过大");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function insideSkins(relative) {
  const resolved = path.resolve(DEFAULT_SKINS_DIR, relative);
  const rel = path.relative(DEFAULT_SKINS_DIR, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return resolved;
}

// ─── 皮肤清单：只读取 theme.json，避免加载完整主题（背景转 base64 较重）───
async function readThemes() {
  let entries;
  try {
    entries = await fs.readdir(DEFAULT_SKINS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const themes = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(DEFAULT_SKINS_DIR, entry.name);
    let theme;
    try {
      theme = JSON.parse(await fs.readFile(path.join(dir, "theme.json"), "utf8"));
    } catch {
      continue;
    }
    if (!theme || typeof theme.id !== "string" || typeof theme.name !== "string") continue;
    const background = typeof theme.background?.image === "string" ? theme.background.image : null;
    let hasBackground = false;
    if (background) {
      const target = path.resolve(dir, background);
      const rel = path.relative(dir, target);
      hasBackground = !rel.startsWith("..") && !path.isAbsolute(rel)
        && await fs.access(target).then(() => true, () => false);
    }
    themes.push({
      id: entry.name,
      name: theme.name,
      description: typeof theme.description === "string" ? theme.description : "",
      appearance: theme.appearance === "dark" ? "dark" : "light",
      version: typeof theme.version === "string" ? theme.version : "",
      hasBackground,
    });
  }
  return themes;
}

async function readStatus() {
  const state = await readRuntimeState().catch(() => null);
  const running = Boolean(state?.injectorPid) && pidAlive(state.injectorPid);
  return {
    active: Boolean(state?.skinName),
    running,
    skinId: state?.skinName || null,
    port: state?.port || null,
    startedAt: state?.startedAt || null,
    appRunning: await cachedAppRunning(),
    stateRoot: runtimePaths.root,
    skinsDir: DEFAULT_SKINS_DIR,
  };
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// 进程探测在 Windows 上要走 PowerShell，面板轮询时做短时缓存。
let appCache = { value: false, at: 0 };
async function cachedAppRunning({ force = false } = {}) {
  if (!force && Date.now() - appCache.at < 10_000) return appCache.value;
  let value = false;
  try {
    value = Boolean(await findDoubaoWorkPid());
  } catch {
    value = false;
  }
  appCache = { value, at: Date.now() };
  return value;
}

// ─── 调用换肤 CLI ───
function runCli(args, { timeoutMs = 150_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: 124, stdout, stderr: `${stderr}\n操作超时，已终止。` });
    }, timeoutMs);
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}\n${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function summarize(result) {
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
  return {
    ok: result.code === 0,
    needsRestart: result.code === 2,
    code: result.code,
    output: output.split("\n").filter((line) => !/^\[timing\]/.test(line)).join("\n").trim(),
  };
}

async function handleApi(req, res, url) {
  if (req.headers["x-dws-token"] !== TOKEN) return json(res, 403, { error: "令牌无效，请从面板页面重新操作" });
  const action = url.pathname.slice("/api/".length);

  if (req.method === "GET" && action === "state") {
    const [themes, status] = await Promise.all([readThemes(), readStatus()]);
    return json(res, 200, { themes, status, mode: process.env.DWS_STATE_ROOT ? "installed" : "source" });
  }

  if (req.method !== "POST") return json(res, 405, { error: "不支持的请求" });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return json(res, 400, { error: error.message });
  }

  const known = await readThemes();
  const requested = typeof body.id === "string" ? body.id : null;
  if (requested && !known.some((theme) => theme.id === requested)) {
    return json(res, 400, { error: `未知皮肤: ${requested}` });
  }

  let result;
  if (action === "apply") {
    const args = ["start"];
    if (requested) args.push(requested);
    if (body.force === true) args.push("--force");
    result = summarize(await runCli(args));
  } else if (action === "disable") {
    result = summarize(await runCli(["disable"]));
  } else if (action === "verify") {
    const args = ["verify"];
    if (requested) args.push(requested);
    result = summarize(await runCli(args));
  } else {
    return json(res, 404, { error: "未知接口" });
  }
  appCache.at = 0;
  const status = await readStatus();
  return json(res, 200, { ...result, status });
}

async function serveStatic(res, filePath, { cache = "public, max-age=3600" } = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const data = await fs.readFile(filePath);
  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "cache-control": cache,
  });
  res.end(data);
}

async function handler(req, res) {
  const host = String(req.headers.host || "");
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
    return json(res, 403, { error: "仅允许本机访问" });
  }
  const url = new URL(req.url, `http://${host}`);

  if (url.pathname.startsWith("/api/")) {
    try {
      return await handleApi(req, res, url);
    } catch (error) {
      return json(res, 500, { error: error.message });
    }
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    const html = await fs.readFile(PANEL_HTML, "utf8");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(html
      .replaceAll("__DWS_TOKEN__", TOKEN)
      .replaceAll("__CACHE__", String(Date.now())));
  }
  if (url.pathname === "/panel.css" || url.pathname === "/panel.js") {
    return serveStatic(res, path.join(HERE, url.pathname.slice(1)), { cache: "no-store" });
  }

  const thumbMatch = url.pathname.match(/^\/thumb\/([a-z0-9-]+)$/);
  if (thumbMatch) {
    const id = thumbMatch[1];
    const thumb = path.join(HERE, "thumbs", `${id}.jpg`);
    if (await fs.access(thumb).then(() => true, () => false)) return serveStatic(res, thumb);
    const background = await findBackground(id);
    if (background) return serveStatic(res, background);
  }

  const bgMatch = url.pathname.match(/^\/bg\/([a-z0-9-]+)$/);
  if (bgMatch) {
    const background = await findBackground(bgMatch[1]);
    if (background) {
      const ext = path.extname(background).toLowerCase();
      res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "public, max-age=3600" });
      return createReadStream(background).pipe(res);
    }
  }

  return json(res, 404, { error: "未找到" });
}

async function findBackground(id) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) return null;
  const dir = insideSkins(id);
  if (!dir) return null;
  let theme;
  try {
    theme = JSON.parse(await fs.readFile(path.join(dir, "theme.json"), "utf8"));
  } catch {
    return null;
  }
  if (typeof theme.background?.image !== "string") return null;
  const target = path.resolve(dir, theme.background.image);
  const rel = path.relative(dir, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return await fs.access(target).then(() => target, () => null);
}

function openBrowser(url) {
  const command = IS_WIN ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    const child = spawn(command[0], command[1], { windowsHide: true, detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // 打不开浏览器不影响服务本身，用户可手动复制地址。
  }
}

function listen(server, port, attempts = 20) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      if (error.code === "EADDRINUSE" && attempts > 0) {
        server.removeListener("error", onError);
        resolve(listen(server, port + 1, attempts - 1));
      } else {
        reject(error);
      }
    };
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", onError);
      resolve(server.address().port);
    });
  });
}

export async function startPanel({ port = null, openBrowser: shouldOpen = true } = {}) {
  const server = http.createServer((req, res) => {
    handler(req, res).catch((error) => {
      if (!res.headersSent) json(res, 500, { error: error.message });
      else res.end();
    });
  });
  const actualPort = await listen(server, Number(port) || DEFAULT_PORT);
  const url = `http://127.0.0.1:${actualPort}/`;
  console.log(`豆包皮肤画廊已启动：${url}`);
  console.log(`皮肤目录：${DEFAULT_SKINS_DIR}`);
  console.log("关闭此窗口即可停止面板（皮肤不受影响）。");
  if (shouldOpen) openBrowser(url);
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return new Promise(() => {});
}
