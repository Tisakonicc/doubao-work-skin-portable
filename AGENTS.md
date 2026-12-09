# Agent 操作指南（绿色版）

本插件是豆包工作桌面端的绿色换肤包，换肤引擎来自 [superShen0916/doubao-work-skin](https://github.com/superShen0916/doubao-work-skin)（MIT）。没有安装步骤：解压后双击 `启动豆包皮肤.cmd`（Windows）或 `启动豆包皮肤.command`（macOS），会带皮肤启动豆包工作；界面右下角的「皮肤」标签负责日常切换。

## 运行与环境

- 包根目录包含 `skin.mjs`、`src/`、`skins/`、`panel/`；Windows 包另有 `runtime/node.exe`，用它执行命令。
- 状态、日志和偏好都写在包内：`data/`（state.json、preferences.json、injector.log）、`launcher.log`。
- 需要 Node.js ≥ 22 时（macOS 或源码运行），不要要求用户安装开发环境或执行 npm install；本项目无第三方依赖。
- 不要创建桌面快捷方式、不要复制到 `%LOCALAPPDATA%`、不要修改豆包工作安装包。

命令示例（Windows）：

```bat
runtime\node.exe skin.mjs list
runtime\node.exe skin.mjs start [皮肤ID]
runtime\node.exe skin.mjs verify [皮肤ID]
runtime\node.exe skin.mjs stop
```

macOS 把 `runtime\node.exe` 换成 `node`。`start` 退出码 2 表示豆包工作正在运行但不带调试接口，需要重启；只有用户明确同意时才加 `--force`，不要擅自结束豆包进程。

## 切换与验证

1. 应用换肤：`start <皮肤ID>`；只在豆包工作未打开或已有调试接口时直接成功。
2. 校验注入：`verify <皮肤ID>`。只有校验通过才能报告“已生效”；`status.running` 只表示后台进程存在。
3. 页面内「皮肤」标签是主要交互，切换会立即重新注入并记住选择；关掉豆包工作后皮肤可能回到官方外观，再双击启动器即可。
4. 恢复官方外观：`stop`（页面内标签的「恢复官方外观」等价）。命令成功后当前页面即恢复；应用已退出时说明“下次正常打开为官方外观”。

## 创建与调整自定义皮肤

用户负责提供图片、风格偏好和反馈；Agent 负责文件、配色、校验与应用。不要要求用户编写 JSON、CSS 或选择器。

1. 复制一个接近目标风格的现有主题到 `skins/<新ID>/`，ID 用小写 kebab-case 且与目录名一致；不改 `src/base.css` 和其他主题。
2. 背景保存为真实 PNG（不能只改扩展名），约 16:10，例如 1586×992；左侧 0–280px 留给侧栏，中间 380–1080px 保持低对比度，主体放在右侧 1100–1586px，顶部 56px 不放关键元素。不引用目录外文件或远程资源。
3. 优先用配色和裁剪焦点达到效果；确需专属样式再写 `skin.css`，复用 `--dws-*` 变量与稳定选择器。
4. 新增后重启启动器，页面内标签会自动列出；`start` + `verify` 确认注入，再请用户看实际效果。

目录与配置：

```text
skins/<theme-id>/
├── theme.json          # 名称、版本、明暗、配色及可选背景
├── background.png      # 真实 PNG
└── skin.css            # 可选的主题专属样式
```

```json
{
  "id": "my-garden",
  "name": "我的花园",
  "version": "1.0.0",
  "description": "柔和绿色与安静花园，中央保持清晰易读。",
  "appearance": "light",
  "background": { "image": "background.png", "focusX": 0.5, "focusY": 0.5 },
  "colors": {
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
    "selection-color": "#e8fff8"
  }
}
```

颜色映射为 `--dws-*` 变量（如 `accent` → `--dws-accent`），完整映射见 `src/theme.mjs`；`focusX` / `focusY` 为 0–1 的裁剪焦点。加载器也支持 JPEG/WebP，但制作规范统一用 `background.png`。

样式只用 `src/selectors.json` 登记的 `data-testid`、语义 role 或稳定类名前缀；禁止 `body *` 全局改色、`[class*=card]` 等宽泛匹配和位置选择器。保持 hover、focus-visible、selected、disabled 状态与正常交互，不隐藏或拦截控件。

## 安全

- 只连接豆包工作本机调试端口；不读取聊天内容、Cookie 或凭据。
- 不修改豆包工作安装包、不关闭系统安全策略；非官方美化工具，与豆包官方无关。
