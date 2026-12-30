# FPS 引擎 · 实体形态与观察者视图

适用于生化和 PvE 共用的网页竞技场。服务端玩法可配置场景道具、改变角色形态并按观察者筛选实体。现有房间默认保留人体和公开视图，不增加场景道具。大厅尚未开放躲猫猫。

## 在玩法中调用

```js
// match 是当前房间的 ArenaMatch 实例，id 来自服务端分配的角色。
const changed = match.setEntityView(id, { form: 'crate' });
if (!changed) return; // 当前位置不容纳新形态，保持原状。

// 也可限制可见范围。返回 true 的观察者能看到匿名木箱。
const visibleTo = (viewer, subject) => viewer.spec.team === subject.spec.team;
match.setEntityView(id, { form: 'crate', visibleTo });

// 只限制视野，允许看到的人仍看见真人。
match.setEntityView(id, { visibleTo });

// 回到普通公开形态。低顶下站不起来时返回 false。
const restored = match.setEntityView(id, {});
```

每次调用完整替换该角色的配置。未登记的形态、角色或非法的可见性参数会抛错。规则在服务端决定何时变身、消耗与冷却，客户端不能通过加入消息或普通输入设置形态。可见性函数应无副作用，建议复用同一函数引用。角色自己保留操作所需的真人数据，未来席位的等待者没有该角色的所有者权限。只有明确返回 true 才放行其他已入场观察者。

## 在场景中布置道具

房间创建时，服务端可以给 [launch](../../server/infection/host.js) 或 [Room](../../server/infection/rooms.js) 传入 `sceneProps`。下面的坐标已在日轮石室 PvE 房间验证。入口只接受服务端的场景配置。加入房间的消息无法布置道具或指定耐久。

```js
import { launch } from './server/infection/host.js';

const host = await launch({
  mode: 'pve', key: 'pyramid', port: 0,
  sceneProps: [
    { form: 'crate', x: -7.55, y: 0, z: -8.05, hp: 10 },
    { form: 'crate', x: -4.85, y: 0, z: -8.05 },
  ],
});
// 使用 host.port 联调，在结束时调用 await host.close()。
```

每次开局，房间用配置创建一份独立的[场景道具池](../../server/engine/scene-props.js)。同一张地图的不同房间只有地形碰撞资源共享。无效布置会中止建局并指出配置下标。重开后耐久和标识重建，PvE 同一局内换波保留原样。运行中的玩法也可以直接操作当前局。

```js
const id = match.spawnProp({ form: 'crate', x: -6.2, y: 0, z: -8.05, hp: 100 });
if (id) {
  match.damageProp(id, 40);  // 返回 false，剩余 60 点
  match.damageProp(id, 60);  // 返回 true，本次摧毁
  match.removeProp(id);      // 返回 false，已移除
}
```

- `spawnProp` 返回 UUID 或 `false`。单局最多 64 个静态道具，变形角色另计。当前支持 `crate`，尺寸 0.64 × 0.80 × 0.64 米，原点在底面中心。坐标按厘米取整，在指定高度上下 5 厘米内检查中心和四角的地图支撑，地面高差最多 1 厘米。场景箱暂不支持堆放。
- 布置时检查地形、已有道具、存活角色和预留位置。玩法可重写 `reservedPositions`，例如 [PvE](../../server/pve/match.js) 追加了守方席位、刷怪点和据点。检查出生位置不能保证路线畅通，摆放后仍要验证通路。
- `hp` 可省略，省略时永久挡弹，只能显式移除。填写时要求正安全整数。伤害必须是有限正数，`damageProp` 只在本次击毁时返回 `true`。服务端的耐久值不会进入场景快照。移除和破坏都通过下一份快照更新画面和预测。
- [共享碰撞](../../shared/prop-collision.js)供移动、预测重放和[命中检测](../../server/engine/prop-contact.js)使用。移动先采样本帧起点，角色分离再读取本帧最新位置，避免两只箱子同时把人推入对方。静态箱阻挡子弹、近战、爆炸并反弹手雷。同一发霰弹先算完所有弹丸再扣耐久。静态箱按当前场景判定，角色仍沿用阵营、受伤、穿透和历史姿态规则。

## 从输入到画面

| 阶段 | 责任与入口 |
|---|---|
| 形态与身份 | [共享尺寸](../../shared/entity-forms.js)以脚底中心为原点，世界单位为米。[实体视图](../../server/engine/entity-views.js)在每场仿真中单独保存映射。真人席位、仿真角色、匿名物体和举报标识分别管理。 |
| 移动与命中 | [移动碰撞](../../shared/physics.js)和[双方预测](../../shared/infection-physics.js)使用相同尺寸与输入。[形态变更和分离](../../server/engine/actor-physics.js)先检查空间。[受击形状](../../server/engine/hit-shapes.js)支持子弹、近战、爆炸，箱体没有爆头判定。 |
| 历史回溯 | [战斗代码](../../server/infection/combat.js)给服务器的历史姿态附加形态版本。换形前的身体不能与换形后的箱体插值。角色生命序号、比分和连接保持独立。 |
| 可见性 | [房间](../../server/infection/rooms.js)每次广播采集一次权威快照，先供安全与遥测使用。[玩法适配器](../../server/infection/projection.js)按观察者筛选玩家、投掷物和事件，再交给[差量批次](../../server/engine/snapshot-batch.js)。 |
| 客户端 | [快照接收器](../../shared/snapshot-delta.js)丢弃旧视图基线。[画面更新](../../client/infection/round.js)清空旧插值、观战和声音状态。[匿名物体渲染](../../client/entity-views.js)按物体 ID 维护网格，独立于角色、雷达与辅助瞄准名单。 |

## 同步与生命周期

- 公开对局共用当帧的差量缓存。存在视图限制时逐连接计算，历史许可可能不同。切换视图强制发送全量帧，递增连接内的 `viewEpoch`，清理发送窗口、回溯引用和未发事件。ACK 序号在同一连接中持续递增。
- 场景箱与可见的变形角色使用相同的随机 UUID 格式、字段顺序、坐标精度和渲染器。合并后按 UUID 排序。角色本人保持自己的操作数据，自己的箱体不再出现在本人的道具列表中。
- 同时声明 `snapshotDelta: 1`、`ackDelta: 1` 和 `propMoves: 1` 的连接可用位置差量。含两个及以上物体且标识、形态、次序都未变时，只发送相对 `baseSid` 变化的 `[下标, x, y, z]`。静止时省略该字段。增删或替换按完整列表更新，清空时可用 `_del` 撤销字段。旧连接沿用完整列表。接收端拒收越界、重复下标或非数字坐标，遇到无法恢复的编号差量请求全量。
- 匿名物体只携带 `id / form / x / y / z`。物体位置是可见信息，隐藏身份不能防止观察者凭连续运动推断身份。若需要连位置一起隐藏，令 `visibleTo` 返回 false。隐藏实体仍参与物理和伤害计算，碰撞可能触发位置校正。若要避免观察者从物体出现的时机推断身份，可在搜捕方入场前一次性完成布置和变身。
- 事件在产生和发送时均检查视图。受限视图只放行已审查的事件，省略可能泄露位置的弹道与空间音效。聊天另行检查发言者身份。新增顶层字段和事件需审查投影规则。
- 异常断线保留角色形态。释放席位、重生、NPC 回收和新对局清理映射。重复设置相同形态和同一可见性函数不会改变版本。固定形态可移动、跳跃、上台阶，禁止蹲下或爬梯。
- 目前只覆盖竞技场 JSON 全量与差量传输。常规 5v5 的二进制快照继续使用已有队伍视野逻辑。完整躲猫猫仍需阵营、回合、变身操作和技能规则。[竞技场 AI](ARENA-AI.md) 按观察者处理匿名障碍，PvE 据点攻击会检查掩体。旧版客户端可继续接收列表，缺少新碰撞预测的版本仍可能出现校正。

## 回归

```sh
npm run test:engine
npm test
```

[双客户端联机](../../tests/engine-network.mjs)启动真实地图进程。其他用例覆盖[握手与事件](../../tests/engine-replication.mjs)、[命中回溯](../../tests/engine-forms.mjs)、[地形与预测](../../tests/engine-movement.mjs)和[模型释放](../../tests/engine-views.mjs)。扩展第二种形态时，先增加形态定义和渲染器，再验证它的碰撞、视点、命中及两端同步。

场景回归包括[房间隔离和道具生命周期](../../tests/engine-prop-scene.mjs)、[真实地图多客户端](../../tests/engine-prop-network.mjs)、[移动与支撑](../../tests/engine-prop-motion.mjs)和[枪械、近战与爆炸](../../tests/engine-prop-combat.mjs)。
