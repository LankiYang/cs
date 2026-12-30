# FPS 引擎 · 实体形态与观察者视图

适用于生化和 PvE 共用的网页竞技场。当前提供一种轴对齐木箱形态和按观察者筛选实体的能力，供服务端玩法代码调用。现有房间默认保留人体和公开视图。大厅尚未开放躲猫猫。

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
- 匿名物体只携带 `id / form / x / y / z`。物体位置是可见信息，隐藏身份不能防止观察者凭连续运动推断身份。若需要连位置一起隐藏，令 `visibleTo` 返回 false。隐藏实体仍参与物理和伤害计算。
- 事件在产生和发送时均检查视图。受限视图只放行已审查的事件，省略可能泄露位置的弹道与空间音效。聊天另行检查发言者身份。新增顶层字段和事件需审查投影规则。
- 异常断线保留角色形态。释放席位、重生、NPC 回收和新对局清理映射。重复设置相同形态和同一可见性函数不会改变版本。固定形态可移动、跳跃、上台阶，禁止蹲下或爬梯。
- 目前只覆盖竞技场 JSON 全量与差量传输。常规 5v5 的二进制快照继续使用已有队伍视野逻辑。完整躲猫猫仍需场景道具池、阵营、回合、变身操作、技能规则以及 AI 感知策略。正式开放前还需验证旧客户端兼容性。

## 回归

```sh
npm run test:engine
npm test
```

[双客户端联机](../../tests/engine-network.mjs)启动真实地图进程。其他用例覆盖[握手与事件](../../tests/engine-replication.mjs)、[命中回溯](../../tests/engine-forms.mjs)、[地形与预测](../../tests/engine-movement.mjs)和[模型释放](../../tests/engine-views.mjs)。扩展第二种形态时，先增加形态定义和渲染器，再验证它的碰撞、视点、命中及两端同步。
