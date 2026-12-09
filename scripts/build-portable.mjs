#!/usr/bin/env node
// 打包绿色版：自带 Node 运行时，解压后双击「启动豆包皮肤」即可带皮肤启动豆包工作。
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const dist = path.join(root, "dist");
const FOLDER = "豆包皮肤";

const PROJECT_FILES = [
  "skin.mjs",
  "package.json",
  "LICENSE",
  "README.md",
  "AGENTS.md",
  "src",
  "skins",
  "panel",
  "启动豆包皮肤.cmd",
  "启动豆包皮肤.command",
  "撤销自动配置.cmd",
];

function zipDirectory(directory, output) {
  const script = `
import pathlib, sys, zipfile, stat
root = pathlib.Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2], 'w', zipfile.ZIP_DEFLATED) as archive:
    for file in sorted(root.rglob('*')):
        if file.is_file():
            arc = file.relative_to(root.parent).as_posix()
            info = zipfile.ZipInfo.from_file(file, arc)
            executable = arc.endswith('.command') or arc.endswith('.sh')
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
            with open(file, 'rb') as fh:
                archive.writestr(info, fh.read(), zipfile.ZIP_DEFLATED)
`;
  for (const bin of ["python3", "python"]) {
    try {
      execFileSync(bin, ["-c", script, directory, output], { stdio: "inherit" });
      return;
    } catch {
      // 尝试下一个解释器
    }
  }
  if (process.platform === "win32") {
    execFileSync("powershell.exe", ["-NoProfile", "-Command",
      `Compress-Archive -Path '${directory}\\*' -DestinationPath '${output}' -Force`], { stdio: "inherit" });
    return;
  }
  execFileSync("zip", ["-qr", output, path.basename(directory)], { cwd: path.dirname(directory), stdio: "inherit" });
}

async function nodeLicense() {
  const candidates = [
    path.join(path.dirname(process.execPath), "LICENSE"),
    path.join(path.dirname(process.execPath), "LICENSE.txt"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return await fs.readFile(candidate);
  }
  try {
    const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/v${process.versions.node}/LICENSE`);
    if (response.ok) return Buffer.from(await response.text(), "utf8");
  } catch {
    // 无网络时退化为简短说明
  }
  return Buffer.from(`Node.js ${process.versions.node}（MIT License）\nhttps://github.com/nodejs/node/blob/main/LICENSE\n`, "utf8");
}

await fs.mkdir(dist, { recursive: true });
const temp = await fs.mkdtemp(path.join(dist, ".portable-"));
try {
  const app = path.join(temp, FOLDER);
  await fs.mkdir(app, { recursive: true });
  for (const name of PROJECT_FILES) {
    const source = path.join(root, name);
    if (!await fs.access(source).then(() => true, () => false)) {
      throw new Error(`缺少打包文件：${name}`);
    }
    await fs.cp(source, path.join(app, name), { recursive: true });
  }
  await fs.copyFile(path.join(root, "skills/doubao-work-skin/SKILL.md"), path.join(app, "SKILL.md"));

  // 自带运行时（Windows）。macOS 绿色包使用系统 Node.js 或自备 runtime/bin/node。
  if (process.platform === "win32") {
    await fs.mkdir(path.join(app, "runtime"), { recursive: true });
    await fs.copyFile(process.execPath, path.join(app, "runtime", "node.exe"));
    await fs.writeFile(path.join(app, "runtime", "LICENSE"), await nodeLicense());
  }

  const readme = `豆包皮肤 · 绿色版 ${pkg.version}

使用：
1. 解压整个文件夹，保持目录结构完整。
2. 双击「启动豆包皮肤」（Windows）或「启动豆包皮肤.command」（macOS）。
   首次启动会直接带皮肤打开豆包工作；已打开但没有调试接口时会自动重启一次。
   首次启动还会自动给豆包快捷方式补上调试参数（原快捷方式已备份），
   并注册开机自启，之后直接双击豆包图标就会自动带皮肤。
3. 豆包工作界面右下角会出现「皮肤」标签，点开即可切换皮肤或恢复官方外观。

不想要自动配置？
- 双击「撤销自动配置」：快捷方式恢复原样，开机自启移除。

说明：
- 所有皮肤、状态和日志都在本文件夹内（data/、launcher.log），不写注册表、不创建桌面快捷方式。
- 不要只复制单个文件；runtime 与 skins 需要保持相对位置。
- macOS 未内置 runtime，需要系统安装 Node.js 22+；也可把 node 可执行文件放到 runtime/bin/node。
- 本项目是非官方美化工具，皮肤为运行时注入，可随时恢复官方外观。
`;
  await fs.writeFile(path.join(app, "使用说明.txt"), readme, "utf8");

  const zipPath = path.join(dist, `豆包皮肤-${pkg.version}-绿色版.zip`);
  await fs.rm(zipPath, { force: true });
  zipDirectory(app, zipPath);
  const hash = createHash("sha256").update(await fs.readFile(zipPath)).digest("hex");
  await fs.writeFile(`${zipPath}.sha256`, `${hash}  ${path.basename(zipPath)}\n`);
  const size = (await fs.stat(zipPath)).size / 1024 / 1024;
  console.log(`\n已生成绿色版：${zipPath}（${size.toFixed(1)} MB）`);
  console.log(`SHA256：${hash}`);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
