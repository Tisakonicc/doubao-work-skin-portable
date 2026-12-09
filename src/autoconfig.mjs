#!/usr/bin/env node
/**
 * 首次启动的自动化配置（仅 Windows）：
 * 1. 给桌面 / 开始菜单里的豆包快捷方式补上调试端口参数（原快捷方式先备份）；
 * 2. 在启动文件夹放一个后台服务脚本，实现开机自启。
 * 两者都可通过「撤销自动配置」恢复；重复执行是幂等的。
 */
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MARKER_NAME = "auto-skin.json";
const AUTOSTART_NAME = "豆包皮肤服务.vbs";
const RUN_VALUE_NAME = "DoubaoWorkSkin";

function quotePs(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function startupScriptPath() {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  return path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", AUTOSTART_NAME);
}

// VBS 用 UTF-16LE + BOM 写入，保证中文路径在 Windows Script Host 下不乱码。
function vbsContent({ rootDir, stateDir, skinsDir, nodePath }) {
  const lines = [
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("Process")',
    `env("DWS_STATE_ROOT") = "${stateDir}"`,
    `env("DWS_SKINS_DIR") = "${skinsDir}"`,
    `sh.CurrentDirectory = "${rootDir}"`,
    `sh.Run """${nodePath}"" ""${path.join(rootDir, "skin.mjs")}"" autostart", 0, False`,
  ];
  return lines.join("\r\n") + "\r\n";
}

const CONFIGURE_PS = `
param([string]$BackupDir, [int]$Port, [string]$OutFile)
$ErrorActionPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$shell = New-Object -ComObject WScript.Shell
$roots = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'),
  (Join-Path ([Environment]::GetFolderPath('CommonStartMenu')) 'Programs')
)
$results = New-Object System.Collections.ArrayList
$seen = @{}
foreach ($root in $roots) {
  if (-not $root -or -not (Test-Path -LiteralPath $root)) { continue }
  Get-ChildItem -LiteralPath $root -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $lnk = $_.FullName
    if ($seen.ContainsKey($lnk)) { return }
    $seen[$lnk] = $true
    try {
      $sc = $shell.CreateShortcut($lnk)
      if (-not $sc.TargetPath) { return }
      $exe = [System.IO.Path]::GetFileName($sc.TargetPath)
      if ($exe -notmatch '^Doubao.*\\.exe$') { return }
      $argsText = [string]$sc.Arguments
      if ($argsText -match '--remote-debugging-port') { return }
      $safe = ($lnk -replace '[\\\\/:*?"<>|]', '_')
      $backup = Join-Path $BackupDir ($safe + '.lnk')
      Copy-Item -LiteralPath $lnk -Destination $backup -Force
      $sc.Arguments = ($argsText + ' --remote-debugging-port=' + $Port).Trim()
      $sc.Save()
      [void]$results.Add([pscustomobject]@{ path = $lnk; backup = $backup })
    } catch { }
  }
}
$list = @($results)
if ($list.Count -gt 0) {
  $json = ConvertTo-Json -InputObject $list -Compress -Depth 4
} else {
  $json = '[]'
}
Set-Content -LiteralPath $OutFile -Value $json -Encoding UTF8
`;

const RESTORE_PS = `
param([string]$ManifestPath, [int]$Port, [string]$AutostartPath)
$ErrorActionPreference = 'SilentlyContinue'
if (Test-Path -LiteralPath $ManifestPath) {
  $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($item in @($manifest.shortcuts)) {
    if (-not $item.backup -or -not (Test-Path -LiteralPath $item.backup)) { continue }
    Copy-Item -LiteralPath $item.backup -Destination $item.path -Force
  }
}
if ($AutostartPath -and (Test-Path -LiteralPath $AutostartPath)) {
  Remove-Item -LiteralPath $AutostartPath -Force
}
Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name '${RUN_VALUE_NAME}' -ErrorAction SilentlyContinue
# 备份清单之外的旧改动也一并清掉：确保撤销后快捷方式不再带调试端口。
$shell = New-Object -ComObject WScript.Shell
$roots = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'),
  (Join-Path ([Environment]::GetFolderPath('CommonStartMenu')) 'Programs')
)
$seen = @{}
foreach ($root in $roots) {
  if (-not $root -or -not (Test-Path -LiteralPath $root)) { continue }
  Get-ChildItem -LiteralPath $root -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $lnk = $_.FullName
    if ($seen.ContainsKey($lnk)) { return }
    $seen[$lnk] = $true
    try {
      $sc = $shell.CreateShortcut($lnk)
      if (-not $sc.TargetPath) { return }
      $exe = [System.IO.Path]::GetFileName($sc.TargetPath)
      if ($exe -notmatch '^Doubao.*\\.exe$') { return }
      $argsText = [string]$sc.Arguments
      if ($argsText -notmatch '--remote-debugging-port') { return }
      $stripped = ($argsText -replace '--remote-debugging-port=\\d+', '')
      $stripped = ($stripped -replace '\\s+', ' ').Trim()
      $sc.Arguments = $stripped
      $sc.Save()
    } catch { }
  }
}
`;

async function runPowerShell(script, args) {
  const scriptPath = path.join(process.env.TEMP || process.env.TMP || ".", `dws-autoconfig-${process.pid}-${Date.now()}.ps1`);
  // UTF-8 BOM：Windows PowerShell 5 才能正确读取脚本里的中文与路径。
  await fs.writeFile(scriptPath, "\uFEFF" + script, "utf8");
  try {
    const { stdout } = await execFileAsync("powershell.exe", [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args,
    ], { encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    return stdout.trim();
  } finally {
    await fs.rm(scriptPath, { force: true });
  }
}

function readMarker(markerPath) {
  try {
    return JSON.parse(readFileSync(markerPath, "utf8"));
  } catch {
    return null;
  }
}

export async function enableAutoConfig({ port, rootDir, stateDir, skinsDir, log = console.log }) {
  if (process.platform !== "win32") return { skipped: true };
  const markerPath = path.join(stateDir, MARKER_NAME);
  const existing = readMarker(markerPath);
  if (existing && existing.rootDir === rootDir && existing.port === port) {
    return { already: true };
  }
  // 换了解压位置或端口：先撤销旧配置，再按新位置重新设置。
  if (existing) await removeAutoConfig({ stateDir, log, quiet: true });

  const backupDir = path.join(stateDir, "shortcut-backup");
  const resultFile = path.join(stateDir, `shortcut-result-${process.pid}.json`);
  let shortcuts = [];
  try {
    await runPowerShell(CONFIGURE_PS, ["-BackupDir", backupDir, "-Port", String(port), "-OutFile", resultFile]);
    // 结果走文件而不是 stdout，避免 Windows PowerShell 5 的 GBK 输出把中文路径弄乱。
    const text = (await fs.readFile(resultFile, "utf8")).replace(/^\uFEFF/, "");
    const parsed = JSON.parse(text || "[]");
    shortcuts = Array.isArray(parsed) ? parsed : [parsed];
  } catch (error) {
    log(`[自动配置] 修改豆包快捷方式失败：${error.message}`);
  } finally {
    await fs.rm(resultFile, { force: true });
  }

  let autostart = null;
  try {
    autostart = startupScriptPath();
    if (autostart) {
      await fs.mkdir(stateDir, { recursive: true });
      const content = vbsContent({
        rootDir,
        stateDir,
        skinsDir,
        nodePath: process.execPath,
      });
      await fs.mkdir(path.dirname(autostart), { recursive: true });
      await fs.writeFile(autostart, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, "utf16le")]));
    }
  } catch (error) {
    log(`[自动配置] 注册开机自启失败：${error.message}`);
    autostart = null;
  }

  await fs.writeFile(markerPath, JSON.stringify({
    rootDir,
    port,
    shortcuts,
    autostart,
    configuredAt: new Date().toISOString(),
  }, null, 2), "utf8");

  if (shortcuts.length) log(`[自动配置] 已为 ${shortcuts.length} 个豆包快捷方式补上调试端口（备份在 data/shortcut-backup）`);
  if (autostart) log("[自动配置] 已开启开机自启；不需要时双击「撤销自动配置.cmd」");
  return { shortcuts: shortcuts.length, autostart: Boolean(autostart) };
}

export async function removeAutoConfig({ stateDir, log = console.log, quiet = false }) {
  if (process.platform !== "win32") return { skipped: true };
  const markerPath = path.join(stateDir, MARKER_NAME);
  const marker = readMarker(markerPath);
  if (!marker) {
    if (!quiet) log("没有找到自动配置记录，无需撤销。");
    return { removed: false };
  }
  const autostart = marker.autostart || startupScriptPath();
  try {
    await runPowerShell(RESTORE_PS, [
      "-ManifestPath", markerPath,
      "-Port", String(marker.port || 9342),
      "-AutostartPath", autostart || "",
    ]);
  } catch (error) {
    log(`撤销快捷方式失败：${error.message}`);
  }
  await fs.rm(markerPath, { force: true });
  if (!quiet) log("已撤销自动配置：快捷方式已还原，开机自启已移除。");
  return { removed: true };
}

// 供测试与展示：判断某个文件是否是本工具写过的标记。
export function markerExists(stateDir) {
  return existsSync(path.join(stateDir, MARKER_NAME));
}
