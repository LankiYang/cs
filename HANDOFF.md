# 随时随地 CS 开发交接

## 当前进度 · `feature/prophunt-rules` · 2027-01-01

本地功能提交 `683b9ff`，基线为 `origin/main` 的 `0ffa370`。躲猫猫复用沙城，房主可选三档难度，默认标准。已修正断流后重复触发、同帧闪光与扫描判定、跨零移动快照和停接新房时的过时节点提示。下方 12 月的交接记录仅供追溯。

- **启动**　已有资源时先执行 `npm run build`，再执行 `npm run play:prophunt`。旧网关会继续运行启动时的代码，另起服务请换端口。打包和验收流程见[躲猫猫手册](docs/handbook/PROPHUNT-PLAYTEST.md)。
- **发行范围**　本轮本地试包使用 `--growth --infection --prophunt`，包含团队死斗、竞技爆破、生化和躲猫猫。守点仅本地开发。Go 控制面已测试标准模式排除专用地图。躲猫猫需要 Node 网关显式开启 `PERF_PROPHUNT=1`。
- **验收**　指定试包后九图测试 1,677 通过、0 失败、7 跳过，缺 JDK、原画包与原始地图对照数据。独立解压的逻辑服通过新版 Chromium 和 WebKit 全图、重连、缓存和异常场景。旧版 v150428 重建包通过 Chromium 全图。旧版 WebKit 严格检查未通过，旧服和新服均复现全屏权限警告与炼狱复进重复下载。[结果及限制](docs/handbook/PROPHUNT-PLAYTEST.md)。
- **平衡**　躲藏人机已使用闪光和分身。每档用相同的 24 个种子各打两局换边。猎人轻松胜 34/48，标准胜 25/48，挑战胜 18/48。保留标准默认，真人体验待测。
- **下一步**　本地试包使用示例地址，不能直接上传。用正式节点参数重打并核对包体、CDN 和各节点开关，再验 B 站 App 真机、身份认证、公网容量、真人平衡与回滚。按[运维说明](docs/handbook/OPERATIONS.md)先停接新房并保留旧房寻址，避免切断重连。好友系统、按房号搜索另行追踪。本次未变更线上服务。

## 历史交接 · 2026-12-31

**分支** `feature/mode-runtime-pve`　**本轮起点** `4cd7f82`　**功能提交截至** `c4334cf`

九张常规地图已在开发环境切换到与 B 站 Toy `v150428` 一致的 Perf8 资源。下一步优先在桌面真机复测进场和大厅跳动。当前版本尚未完成替换正式服的验收。本轮只同步开发分支，未合并 `main`、打包提审或切换生产服务。

### 当时的启动方式

准备 Node.js 22.12 或更高版本、npm、curl 和 tar。以下命令在仓库根目录执行。先停止旧网关，它会在进程内缓存离线地图清单。

| 环境 | 准备命令 |
| --- | --- |
| 首次安装 | `npm run setup:local` 会安装基础包、媒体及 Perf8 资源并构建客户端 |
| 已有旧环境 | `npm run setup:maps` 只补地图。若本地网页构建也过旧，再按[本地使用说明](本地使用说明.md)重新构建。已有 Toy 定制媒体请先看[素材说明](docs/ASSETS.md) |

```sh
npm run maps:check
npm run build
npm run play:prophunt
```

打开[本机大厅](http://127.0.0.1:3240/perf/)。五种玩法共用这个入口。进入沙城死斗，检查浏览器网络面板中 `render/map.p8b` 和 `physics.vidx` 是否成功返回。若出现 `map.mgp`，检查控制台中的 Perf8 降级原因。若只见 `map.gltf`，先确认访问的是刚启动的服务，再查 [离线清单](http://127.0.0.1:3240/perf/offline-maps.json) 中是否有九个 `perf8Render`。

### 当时的改动

最初交接记录中的 `fb73204` 之后，远端已增加手套和武器箱素材、Toy 包体控制及开箱音效，基线前进至 `4cd7f82`。下表只列本轮新增的四笔功能提交。

| 提交 | 改动与排查入口 |
| --- | --- |
| `a77c7ba` | 在系统开启“减少动态效果”时，停止大厅背景和探员的循环缩放。默认动画保留。见 [screen.css](scripts/maps/mode-ui/screen.css) |
| `9b5a590` | 修复小屏横屏玩法入口被挤出、矮屏建房控件被截断。增加[布局回归脚本](scripts/qa-lobby-layout.mjs) |
| `18b2a92` | 精简[自建房界面](scripts/maps/mode-ui/)，将玩法移到顶部，采用地图大图和武器轮廓。图片加载失败可回退，保留键盘及读屏操作 |
| `c4334cf` | 修复旧安装标记导致新地图被跳过的问题。新增地图单独升级、离线核验、失败还原和[安装测试](tests/perf8-install.mjs) |

旧图来自上游 `online-v1.4.0-perf.6.2` 的 `maps-v1.tgz`。仓库此前已有 Perf8 加载器，安装器只恢复基础包。现在保留基础数据，并由[独立清单](config/perf8-maps.json)固定九张图的渲染包、备用网格和压缩碰撞文件。共下载 27 个文件，另从基础包生成 9 个导航校验文件。[安装器](local/perf8-maps.mjs)先核对长度和 SHA-256，再替换文件并写入地图清单。缓存和地图二进制文件不入 Git。离线安装和镜像用法见[本地使用说明](本地使用说明.md)。

### 当时的验证记录

以下记录按测试范围分列，不能相加作为全量测试数。开发环境使用 Node.js 24.22.3。

| 检查 | 结果与限制 |
| --- | --- |
| 地图安装 | 已测旧环境升级、空目录安装、离线复装、损坏修复、替换失败还原。九图的 36 个文件通过开发网关 HTTP 读取及哈希核对 |
| 安装、地图和 CDN 相关用例 | 39/39 通过，复测命令见下方 |
| 引擎 | `npm run test:engine` 通过 246/246 |
| 大厅布局 | 三模式和五模式各检查 568×320、320×568、1280×720、1366×768，8 组均通过。更多窗口及建房参数记录见[更新记录](CHANGELOG.md) |
| 开局 | 五种玩法均收到联机欢迎包和对局快照。触屏模拟在沙城本地死斗进入战局，战斗界面可见，使用 Perf8，无备用网格请求 |
| 桌面实战 | Chromium 在沙城死斗已连接，收到 518 帧数据，检测“进入战场”按钮时超时。未确认桌面可完成进场及锁鼠 |
| 发行媒体 | `npm run assets:check` 返回失败。2,159/2,299 通过，140 项均位于 `assets/audio/music/optional/`，与九图清单分开统计 |

```sh
node --test --test-concurrency=2 tests/asset-bootstrap.mjs tests/perf8-install.mjs tests/private-map-cdn-compatibility.mjs tests/public-map-pool.mjs tests/cdn-delivery.test.mjs tests/compact-map-codec.mjs tests/perf8-bundle.test.mjs tests/compact-nav-audit.test.mjs tests/local-bot-server.mjs
```

大厅另跑 `node scripts/qa-lobby-layout.mjs` 和 `node scripts/qa-infection-lobby.mjs`。前者查布局和点击范围，后者包含动态效果偏好切换。需要 Chromium 和 Playwright，可用 `CHROME_BIN` 和 `INFECTION_PLAYWRIGHT` 指定路径。

### 当时的接手优先级

1. **桌面进场与跳动。** 在曾出现跳动的电脑上，分别开启和关闭系统“减少动态效果”，切换地图、探员和阵营。记录浏览器版本、系统缩放、硬件加速状态。进沙城死斗后手动点击“进入战场”，确认能锁鼠、移动、开火和退房，并区分页面卡顿与自动化等待超时。
2. **核对正式发行范围。** 当前 [Toy 竞技场打包列表](scripts/toy-arena.mjs)只包含生化。正式服对照为爆破、死斗、生化三模式。守点和躲猫猫在开发环境可用，计划随包上线时仍需验证打包、调度和后端支持。检查 [Go 控制面](control-plane/internal/api/server.go#L486) 对 `de_hidedust2` 的标准模式过滤。Node 网关已拦截错误组合，Go 独立接口尚未实测。
3. **发布前复验。** 核对可选音乐的发行范围，按[引擎验收手册](docs/handbook/FPS-CORE.md)对待发提交重新验证新旧客户端与服务端兼容、B 站 App 真机、断线续座、公网压力和回滚。手册中的早期候选包记录有各自的提交号。

### 当时的环境边界

- [公开试玩站](https://suishi-cs-play.xh86-6060-3470.chatgpt.site/) 使用独立 Sites 仓库，第 2 版对应该仓库的 `3571bda`。已更新九图并补齐破碎音效、HUD 字体和加载背景。五种玩法各自在浏览器内运行，不能用它验证多人同房、账号、背包和云存档。推送本仓库不会更新试玩站。
- [B 站正式服](https://www.bilibili.com/toy/anytime-cs/index.html) 本轮仅作对照。用户原电脑 `main` 上另有两笔独立提交 `f1d9eaa` 和 `d9c595d`，本轮未将其带入开发分支。
