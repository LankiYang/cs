# 炙热沙城 II · 躲猫猫本机试玩

装好[本地运行资源](../../本地使用说明.md)和开发依赖后，在项目根目录构建并启动。已有最新构建时可以直接启动。

```sh
npm run build
npm run play:prophunt
```

打开[本机大厅](http://127.0.0.1:3240/perf/?mode=prophunt)，选择快速开战或自建房间。另一个浏览器窗口可以通过大厅或邀请链接加入。默认端口被占用时可设置 `PORT`。本机启动命令同时启用生化、守点和躲猫猫，仅监听回环地址。已有的开发网关可单独设置 `PERF_PROPHUNT=1`。开关默认关闭。

## Toy 候选包

在现有成长版构建参数中加入 `--prophunt`，保留生化时同时传 `--infection`。沙城的渲染和碰撞沿用包内同一份文件，躲猫猫配置单独按内容命名。构建时会核对地图摘要和必需文件。守点不进入候选包。构建脚本的可选参数 `--candidate=hunt-rc` 从 `output/hunt-rc/dist` 读构建结果，写入 `output/hunt-rc/deploy`，原发行目录保持不变。

服务端需有同版沙城逻辑资源并启用 `PERF_PROPHUNT=1`。公网网关仍需显式来源白名单。团队与爆破控制面排除专用房间入口。上传客户端前应从每台候选节点验证可建房、可重连。以下命令只在本地运行，使用真实 ZIP 和本地 CDN 副本。

分批部署时，各节点应配置各自的 `PERF_PUBLIC_WS_ORIGIN`。先更新所有面向新客户端的入口网关并打开躲猫猫，确认其健康信息的 `node.arenaMapIds` 含 `de_hidedust2`。尚未声明支持该地图的同伴节点不接该图新房。按房号重连仍指向原房。逐台排空，验证同伴节点可接新房、关停节点的房间已结束，再切换进程。回退时先停止新客户端的躲猫猫入口并排空存量房间，再恢复服务和配套资源。

```sh
DIR=output/hunt-rc/deploy
node scripts/verify-toy-release.mjs "$DIR/toy-growth.zip" "$DIR/cdn-bundle"
node scripts/qa-toy-match.mjs "$DIR/toy-growth.zip" "$DIR/cdn-bundle" --embed --logic-only --passwords
node scripts/qa-toy-match.mjs "$DIR/toy-growth.zip" "$DIR/cdn-bundle" --embed --logic-only --passwords --webkit
node scripts/qa-toy-match.mjs "$DIR/toy-growth.zip" "$DIR/cdn-bundle" --embed --logic-only --hunt-only --faults
node scripts/qa-toy-match.mjs "$DIR/toy-growth.zip" "$DIR/cdn-bundle" --embed --logic-only --hunt-only --rotate --webkit
node scripts/qa-toy-match.mjs "$DIR/toy-growth.zip" "$DIR/cdn-bundle" --embed --logic-only --full-hunt
node --expose-gc scripts/bench-fps-soak.mjs --mode prophunt --rooms 4 --seconds 1800
```

正式检查要生成配套 CDN 目录。只打客户端时，把第二个路径换成待用的完整镜像副本。校验器读取 ZIP 本身，核对资源引用和解码后内容，无法替代对线上响应头、跨域、限流和真实设备的检查。

也可以用 `npm run maps:preview -- de_dust2 prophunt` 直接进入沙城。大厅、自建房和邀请链接都使用同一房间入口。旧版日轮石室躲猫猫邀请已失效，需重新建房。

`--passwords` 在不允许原生表单的内嵌页中验证四种模式。桌面创建房间，检查临时存储不可用时不会误建公开房，再由 667 × 375 的触控玩家验证空密码、取消、错密重试、正式入场、退出及回收。

`--full-hunt` 单独运行约 2 至 13 分钟。它不修改游戏时钟，验证首局躲藏、下局当猎人、两局个人成绩、自动回大厅和房间清理。默认用桌面键鼠，加 `--webkit` 用触控。触控测试遇到换形失明会检查操作禁用与恢复。

## 纯逻辑服复验

在已安装九张 Perf.8 地图且工作区干净的仓库执行 `npm run build:logic -- --candidate=hunt-rc`。生成的 `output/hunt-rc/deploy/logic-<提交号>.tar.gz` 带运行源码、依赖锁、九张图的碰撞和导航、日轮石室的碰撞来源场景、声明及逐文件校验值。不包含前端页面、角色包、玩家记录、密钥、线上环境或已安装的依赖。

将该归档解压到独立空目录。先核对归档 SHA-256 和 `logic-release.json` 中的提交号，再在该目录运行以下命令。把 `REPO` 设为开发仓库的绝对路径。测试脚本从当前目录启动网关，只为本地测试注入端点和隔离的临时数据。

```sh
shasum -a 256 -c SHA256SUMS
npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
node "$REPO/scripts/qa-toy-match.mjs" "$REPO/output/hunt-rc/deploy/toy-growth.zip" "$REPO/output/hunt-rc/deploy/cdn-bundle" --logic-only --embed --all --faults
```

该安装方式验证 WebSocket，启用可选 WebRTC 的节点需另行安装及验收对应依赖。网关入口为 `node server/performance-maps.js`。纯逻辑模式启用 `PERF_LOGIC_GATEWAY_ONLY=1`、`PERF_DISABLE_LOCAL_ASSETS=1`、`INFECTION_LOGIC_ONLY=1`。保留生化，开启躲猫猫，关闭守点。使用节点原有的来源白名单、身份、限流、资源地址和独立持久化目录。禁止照搬本地测试中的身份开关部署。

## 在沙城找掩护

- 一期只开放 Dust2。按可通行的街区和高低层随机布置 90 件静物，每种 5 件，另预留 6 个分身位置。A、B、中路和隧道有最低投放量，其他位置从整张地图可达的墙边、箱堆和转角中抽取，混合单件与小组。避开出生点、梯口、主要巡逻点和狭窄入口。
- 躲藏者可以先找同类物件，用静步靠到一侧，再固定位置。猎人可以留意物件的移动和声音。人机猎人从出生区分头搜寻。
- 21 个出生点分成两组，猎人和躲藏者分区出发。第二局两组交换，猎人只能在本方区域内换点。双方开局位置不会被静物占用。

## 房间和入场

- 复用原游戏大厅、自建房、暂停菜单、房间目录与重连。每场两局，最多 8 人，默认用人机填空位。首批两名玩家分到对立阵营，第二局轮换。猎人数按参战人数的 30% 四舍五入，至少 1 人，满房 2 猎人、6 躲藏者。优先让上局猎人躲藏。
- 房主可在自建房或对局菜单的快捷设置里选 0–7 名人机。设为 0 时单人等待，第二名玩家入场后开始完整的 30 秒准备期。躲藏期修改立即生效，搜寻期修改在下一局生效。末局开搜后关闭设置。
- 躲藏期可直接参战。首局开搜后新玩家先观战猎人，原人机打完这局，下一局由真人接替。目录按预约席位计数。末局开搜后不再接收新玩家。短暂断线沿用原有 12 秒席位保留，重连不刷新生命和装备。房主退出或保留到期后，管理权按加入顺序转移。
- 计分板按猎人和躲藏方累计胜局。找出一名躲藏者得 1 分，超时仍存活的躲藏者各得 1 分。个人得分限当局，不计入生化战绩和成长奖励。

## 对局

玩法参考[工坊规则](https://steamcommunity.com/sharedfiles/filedetails/?id=3758986810)及[更新记录](https://steamcommunity.com/sharedfiles/filedetails/changelog/3758986810)。中途入场与补位按本项目 PVP 房间处理。

- 每局最长 5 分 30 秒。前 30 秒用于躲藏，猎人可按 E 或点「换点」选择出发点。猎人还可以按 1、2、3 或点图，从三件物品中找出指定目标，连续答对加分，最后 3 秒收起。练习成绩仅本地显示，不扣生命、弹药，也不影响战绩。开搜后有 5 分钟。清空躲藏方即猎人胜，超时仍有躲藏者或猎人全部离场且无补位则躲藏方胜。
- 躲藏者用第三人称查看自身，开局从 18 种外形中随机获得一种。25 点生命有街巷陶罐、芦苇编筐、双耳陶壶、油漆桶、柑橘筐、保温箱。50 点有空调外机、绳捆木箱、煤气罐、电缆盘、包裹堆、消防栓。100 点有旧铁油桶、轮胎堆、板条货箱、带轮垃圾桶、水泥袋堆、储水罐。R 随机换形并恢复对应生命，每条命 3 次，冷却 2 秒。准备期抽到放不下的外形会在原地随机尝试其他外形，全部受阻时保留原形，不扣次数。开搜后手动变形只尝试一次，受阻可移到空处重试。
- 按 E 或点「锁定」立即定在当前位置，跑动、上升和下落时均可用。静止不会自动锁定，移动、跳跃、受到伤害、换形和开搜都不会解锁。再按 E 或点「解锁」可移动，悬空时会恢复下落。按住 Shift 慢移，再按空格微调。
- 锁定后按 1 或点「观战」跟随存活的躲藏队友，再按一次看下一位。也可滚动鼠标滚轮前后切换。按 2 或点「回自己」保留锁定并恢复自己的镜头。直接解锁也会返回。观战不提供免伤，期间不触发闪光、鸣叫、变形或分身。队友出局会自动回到自己。上述键位是默认设置，改键后跟随主武器、副武器和交互键。
- F 在平地或连续缓坡标记分身位置，移开 1.25 米后复查场地再生成。再按 F 或点取消可以放弃标记。分身被击碎后可再次使用。换形和淘汰会清除分身。悬空可锁定本体，分身仍需地面支撑。
- 开搜后左键释放闪光，30 米内能看到伪装顶部、中央或侧面的猎人白屏 3 秒，墙体和静物完全遮挡时不生效。右键鸣叫，每分钟自动鸣叫，主动鸣叫会重新计时。猎人收到近似方向和提示音。开搜后第 119 秒补一枚闪光，第 120 秒存活躲藏者强制换形，不消耗次数，猎人失去视野 10 秒。无法安全换形时保留原形。淘汰后可观战存活队友。
- 猎人配发 M4A1-S，不开放商店。枪和刀打空或打中静物、分身均扣 10 点生命，归零后等 30 秒复活。剩余 2 分钟、1 分钟时各随机给一名可行动猎人一枚扫描雷。用投掷键或扫描按钮投出，沿用现有手雷物理。爆开后标记半径 12 米内的静物、分身和伪装 5 秒，不造成伤害，不标注真假。
- 变形次数、打空伤害、闪光和扫描范围等为本项目初始调参，见[规则参数](../../shared/prophunt.js)。闪光按所在位置和视线即时判定。暂未支持物件自由旋转、侧翻、工坊聊天指令及全部房主参数。
- 顶部按身份统计猎人与躲藏者分别赢了几局。结算按实际参战者记录该局的阵营胜负、猎人找到人数与打空次数、躲藏者存活时长。仅在本房间保留，重连可恢复，观战不计入参战局数，不写入团队、生化战绩或云存档。

## 接入位置

| 位置 | 职责 |
|---|---|
| [模式注册](../../shared/match-modes.js) · [房间规则](../../server/arena-modes.js) | `prophunt` 使用房间入口 `de_hidedust2`，与团队、爆破共享 `de_dust2` 的 Perf.8 地图与碰撞。大厅、快速匹配、密码房和连接恢复沿用通用流程。 |
| [服务端比赛](../../server/prophunt/match.js) · [伪装](../../server/prophunt/disguise.js) | [选择出生点](../../server/prophunt/dust-map.js)并[分区布置静物](../../server/prophunt/dust-scenery.js)，管理准备与搜寻、补位、伤害和胜负。人机与玩家使用同一套冷却和空间判定。 |
| [形态白名单](../../shared/entity-forms.js) · [渲染](../../client/entity-views.js) | 碰撞与模型共用宽、高、深。18 种物件按外形分批绘制，静物、分身和伪装共用几何与材质。 |
| [视角过滤](../../server/infection/projection.js) · [界面](../../client/prophunt/presentation.js) | 准备期猎人看不到道具清单。搜寻期只下发匿名几何和双方存活总数。开枪事件保留枪声与动作所需字段，省略弹道和命中点。命中与击杀确认仅发给射手，受击方保留自己的受击信息。 |
| [人机](../../server/prophunt/bots.js) | 猎人分路巡逻，分享本局检查记录，复活后保留。生命降至 50 点及以下时停止无依据试射，遇到移动或鸣叫会优先调查，开枪前检查视线。躲藏者在准备期过半后优先就近藏身，受击后尝试换位。 |

## 复测

```sh
node --test tests/engine-prophunt-*.mjs tests/prophunt-gateway.mjs
node scripts/bench-prophunt.mjs --seeds 24
node scripts/qa-prophunt.mjs
node scripts/qa-prophunt.mjs --webkit --portrait
node scripts/qa-prophunt.mjs --compact
node scripts/qa-fps-teardown.mjs --prophunt
node scripts/qa-map-backup.mjs
node scripts/qa-map-backup.mjs --webkit
node scripts/infection-load.mjs --prophunt
npm run test:engine
npm run test:maps
```

浏览器脚本需要已构建的客户端、Playwright 和 Chrome。可用 `PERF_GAME_DIST`、`INFECTION_PLAYWRIGHT`、`CHROME_BIN` 指定路径，`PROPHUNT_EVIDENCE` 指定截图目录。三个浏览器上下文通过本地连接参赛，检查房主设置、键盘和触屏变形、静步保持、手动锁定、观战与回切、聊天跨阶段恢复、猎人识物练习、搜寻中加入、下局参战、换出发点和终场比分。检查点之间加速服务端模拟。网关用例另行等待完整的 30 秒准备期。

本地实测覆盖所有 21 个出生点、每点 306 种不同外形间的切换（共 6,426 组），以及各出生点到 A、B 和中路的导航。桌面与手机横竖屏模拟均检查了 Perf.8 地图请求，手机真机体验待验。

90 件静物布局抽查 512 局，共 46,080 件。沿导航图从出生区能走到每件静物 1.85 米以内，另抽查 1,008 条出生点至 A、B、中路的路线。按 10 米网格统计，每局覆盖 44 至 62 格。相邻两局平均约 15 件在上一局某件物品半米以内。

本地 24 个种子各两局，猎人 30 胜、躲藏者 18 胜，含准备期平均每局 276.13 秒。单房模拟 397,626 步，耗时 p95 为 0.4172 毫秒，p99 为 0.6530 毫秒。这组测量只计模拟，未计地图加载、网络和渲染，不能据此推断手机帧率或真人胜率。
