# 竞技场 AI 与版本对照

生化和 PvE 共用房间内的视野、碰撞查询与导航。玩法决定想去哪里、何时攻击和如何结算。常规 5v5 继续走原有逻辑。

## 新玩法如何接入

1. 从 [ArenaMatch](../../server/infection/match.js) 取得当前机器人的 `botInput(a, targets, { nav, world })`。先用 `world.canIdentify(a, t)` 过滤目标，再读位置、角色、距离和队伍战术信息。看不到身份时取消追击和蓄力，不能通过缓存继续瞄准。真实伤害仍交给服务端的命中规则。
2. 用 `world.clearLine(from, to)` 查询指定高度的地图和道具遮挡。用 `world.blocked(from, to, padding)` 对房间道具做站立体积的沿线检测，参数是脚底坐标。地形是否可走仍由地图导航和真实移动判定。矮箱上方可以有视线，角色仍须绕行。
3. 用 [follow](../../server/infection/bot-navigation.js) 跟随目标。保留目标对象引用，目标移动时更新坐标。返回 false 时，守卫可以改选据点，PvE 会等待通道重开。完全封路时应由玩法决定是否允许破坏场景，目前没有自动拆墙行为。
4. 在模式内定义接触面。例如 [PvE](../../server/pve/match.js) 从攻击者和据点底部上方 0.4 米处检查遮挡。只有在距离、冷却和遮挡均允许时才扣血并消耗冷却。新目标形状需要自己的接触点。

[观察者视图](ENTITY-VIEWS.md)决定每个机器人能看到哪个玩家、匿名物体或空位。匿名物体只提供碰撞几何。移动几何每 6 帧采样，位移不足 5 厘米会沿用旧数据。场景增删、可见性改变及存活对象替换会在下一次查询生效。完全隐藏的物体不会输入规划器。PvE 直行中遇到未知阻挡时依据自己的位移侧移试探。

静态地图图结构跨房间共用。场景为空时走原来的导航。出现道具后，调用 [botWorlds](../../server/infection/bot-worlds.js) 提供的本房间视图，每种布局按目的地保留最多 4 棵反向最短路树，每个房间额外缓存最多 16 种匿名视图。换布局时旧路径失效。平地最多向前检查 16 个路点，按不超过 0.36 米的间隔复核支撑面和站立空间。保留跳跃、爬梯等关卡指定动作。地形采样是近似值，最终以权威物理为准。

## 与上一个版本对照

对照脚本对两个版本使用同一张真实地图、首波速度、静止守卫和初态。下例从仓库根目录运行，需要本地已安装依赖、日轮石室资源和支持本项目的 Node 版本。基线必须包含场景道具接口。临时导出可避免切换当前开发分支。

```sh
ref=b58b225
out=$(mktemp -d)
mkdir "$out/base"
git archive "$ref" package.json shared server client | tar -x -C "$out/base"
for dir in node_modules resources public
do
  ln -s "$PWD/$dir" "$out/base/$dir"
done
npm run bench:ai -- --root "$out/base" --output "$out/$ref.json"
npm run bench:ai -- --output "$out/current.json"
node scripts/compare-arena-ai.mjs "$out/$ref.json" "$out/current.json" "$out/report.html"
echo "$out/report.html"
```

- 比较页可直接离线打开。选择北、西、东路，切换空路、单箱、三箱、途中加箱、破坏和据点前掩体。橙色虚线为基线，绿色实线为本轮。轨迹按 30 Hz 记录，回放只画移动路径与木箱。
- `arrival` 为首次进入攻击范围的帧，`hit` 为首次造成未被木箱阻挡的据点伤害帧。超时为 null。另查隔箱扣血次数 `blockedHits` 和任意连续 1 秒净水平位移不足 0.2 米的 `stalled`。截止为 12 秒，超时样本应单列，不能只选择命中路线比较均值。
- 多箱接触可能受随机物件编号排序影响。三箱场景按沿轴方向编号 0、1、2，通过正式放置与移除接口选定碰撞顺序。默认 `--order 012`。两版均可用 012、021、102、120、201、210 逐一重跑，搭配 `--trials 0` 跳过计时。比较页会拒绝顺序或初始布局不一致的数据。
- `--trials 3` 为默认计时轮数。独立于单敌人路线，每轮测三个同时出现的敌人、0/9/64 个静态箱、每局 240 个服务端步进。预热后记录每步均值、P95、首帧和最大值，单位毫秒。此处走正常场景物件排序。避免与全量测试争用 CPU，交替执行两个版本，留意首次寻路成本。地图加载、建图、布置、网络及渲染不计入。
- 改动前后用 `npm run test:engine` 核对[寻路与据点](../../tests/engine-ai-nav.mjs)、[生化决策](../../tests/engine-ai-infection.mjs)和[观察者切换与真实射击事件](../../tests/engine-ai-perception.mjs)。完整玩法还需独立验收多人行为和默认波次节奏。
