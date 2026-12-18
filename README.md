# 豆包皮肤（绿色版）

给「豆包工作」桌面端换肤的绿色版插件：解压后双击 **启动豆包皮肤** 即可带皮肤打开豆包，界面右下角会出现「皮肤」标签，点开就能切换。内置 13 套皮肤，不写注册表、不装到系统目录、不创建桌面快捷方式，随时可恢复官方外观。

皮肤来自 [superShen0916/doubao-work-skin](https://github.com/superShen0916/doubao-work-skin)（MIT），通过本地 CDP 运行时注入，不修改豆包工作安装包。

绿色包下载：[Releases](https://github.com/Tisakonicc/doubao-work-skin-portable/releases/latest)（`doubao-skin-1.1.0-portable.zip`）。

## 使用

1. 解压整个压缩包，保持 `豆包皮肤` 文件夹结构完整（`runtime`、`skins`、`src` 必须在一起）。
2. 双击 **`启动豆包皮肤.cmd`**（Windows）或 **`启动豆包皮肤.command`**（macOS）。
   - 豆包工作未打开：直接带皮肤启动。
   - 已打开但没有调试接口：自动重启一次（双击即视为授权）。
   - 启动失败会弹窗提示，详情见同目录 `launcher.log`。
3. 打开豆包工作后，右下角点「皮肤」标签 → 选皮肤；底部「恢复官方外观」一键还原。

所有皮肤、状态、日志都在本文件夹内（`data/`、`launcher.log`），删除文件夹即可完全卸载（先恢复官方外观）。

### 首次启动的自动配置

首次双击启动器时，会自动：

- 给桌面和开始菜单里的豆包快捷方式补上 `--remote-debugging-port=9342`（原快捷方式备份到 `data/shortcut-backup/`）；
- 在开机启动文件夹放一个后台服务脚本，实现开机自启。

之后直接双击豆包图标就会自动带上上次使用的皮肤，不需要再开启动器。不想要这些改动时，双击包内的 **`撤销自动配置.cmd`** 即可还原快捷方式并移除开机自启；移动文件夹后，下次用启动器打开会按新位置自动重配。

macOS 绿色包不内置 Node，需要系统安装 Node.js 22+；也可以把 node 可执行文件放到 `runtime/bin/node`。

## 页面内皮肤标签

换肤生效后，豆包工作界面右下角会出现悬浮「皮肤」标签：

- 点开是皮肤画廊弹窗，点色卡立即切换，当前皮肤有标记。
- **导入皮肤**：弹窗底部「导入皮肤」支持两种方式——选一张本地图片自动采样配色，或选一个完整皮肤包文件夹（`theme.json` + 背景图 + `skin.css`）；导入后可逐项调整强调色、背景、侧栏、卡片、文字、边框 6 个区域的颜色，透明度自动保留。
- **可选自动化**（默认关闭）：右上角 ⋯ 可开启「自动轮换皮肤」（5/15/30 分钟）和「跟随系统深浅色」，并分别指定浅色/深色模式使用的皮肤。
- 底部「恢复官方外观」立即还原，`Esc` 或点空白处关闭。
- 标签由注入器直接写进页面，通过 CDP binding 与后台换肤进程通信，不需要打开浏览器面板。

## 内置皮肤

| 主题 ID | 主题 | 风格 |
| --- | --- | --- |
| `seaside-breeze` | 海风微语 | 青绿海面与暖白天空的海边午后 |
| `sunlit-atelier` | 晴窗猫咪 | 暖阳窗边的银白长毛猫写实摄影 |
| `windborne-terrace` | 风起云庭 | 风法师与浮空石庭的奇幻插画 |
| `lucy-lunar-morning` | 露西晨光版 | 赛博禅园与 Lucy 肖像主视觉 |
| `daybreak-protocol` | 昼光协议 | 银白未来都市与青蓝结构玻璃 |
| `cyberpunk-neon` | 明雾机房 | 明亮克制的近未来工业风 |
| `cloud-botanist` | 云端来信 | 雾霾蓝天空下的植物学家与温室花架 |
| `porcelain-cat-moon` | 月白庭院 | 杏色陶瓷拱门与象牙白瓷猫 |
| `washi-crane-mist` | 纸上云汀 | 和纸仙鹤与折纸山峦的东方意境 |
| `opaline-observatory` | 虹光观测站 | 乳白玻璃与冰川青的未来观测站 |
| `citrus-garden` | 橘园午后 | Risograph 印刷风的柑橘树与陶土盆 |
| `cloud-whale` | 浮鲸之境 | 珍珠白天空中浮游的小鲸 |
| `golden-hour` | 黄金时刻 | 紫袍英雄与戏剧性光影 |

## 可选命令（排查用）

绿色包自带 `runtime\node.exe`，在包目录执行：

```sh
runtime\node.exe skin.mjs list        # 列出皮肤
runtime\node.exe skin.mjs status      # 查看运行状态
runtime\node.exe skin.mjs verify      # 校验当前皮肤已注入
runtime\node.exe skin.mjs stop        # 停止并恢复官方外观
runtime\node.exe skin.mjs panel       # 额外打开浏览器版画廊（可选）
```

日常使用不需要命令，直接用页面内标签即可。

## 制作自定义皮肤

```text
skins/<kebab-case-id>/
├── theme.json      # 名称、描述、明暗、配色
├── background.png  # 真实 PNG
└── skin.css        # 可选，主题专属样式
```

新建目录后重启一次启动器，页面内标签会自动列入新皮肤；缩略图缺省时使用配色色卡。规范见 [AGENTS.md](./AGENTS.md)。

## 打包绿色版

```sh
npm run build:portable
```

生成 `dist/豆包皮肤-<版本>-绿色版.zip`：包含引擎、13 套皮肤、页面内标签、Windows 自带 Node 运行时与使用说明。

## 目录结构

```text
skin.mjs                  # 命令入口（start / stop / verify / panel）
src/                      # 换肤引擎：CDP 注入、页面内标签、主题加载
skins/                    # 13 套内置皮肤
panel/                    # 可选浏览器画廊（页面内标签已覆盖日常使用）
skills/                   # Agent Skill 说明
scripts/build-portable.mjs
启动豆包皮肤.cmd / .command
```

## 安全与声明

- 不读取聊天内容、Cookie 或凭据；不修改豆包工作安装包和系统安全策略。
- 皮肤是临时注入，豆包工作正常重开后可能回到官方外观，再双击一次启动器即可。
- 本项目是非官方美化插件，与豆包官方无关；引擎与皮肤素材来自上游仓库，遵循 MIT 许可，「豆包」名称及相关素材版权归其权利人所有。

## 许可

MIT，见 [LICENSE](./LICENSE)。
