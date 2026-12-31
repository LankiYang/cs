# 随时随地CS

浏览器里的 5v5 战术对战游戏，支持桌面键鼠和移动端触控。可以从九张地图中选择一张，进入联机大厅、自建密码房，或在本机进行人机练习。在线模式包括竞技爆破和团队死斗。

[躲猫猫](docs/handbook/PROPHUNT-PLAYTEST.md)一期使用「炙热沙城 II」，复用团队死斗和竞技爆破的 Dust2 地图。

「日轮石室」供[生化对抗](docs/handbook/INFECTION-PLAYTEST.md)和[PvE 守点](docs/handbook/PVE-PLAYTEST.md)共用。其地图、点位、环境光遮蔽和角色模型位于 [地图目录](resources/maps/de_pyramid)和[角色目录](resources/actors)，详见[地图管理](本地使用说明.md#地图管理)。完成标准资源安装和构建后，运行 `npm run play:pve` 在本机启用生化与守点，或用 `npm run play:prophunt` 同时启用三种玩法。

## 快速开始

准备 Node.js 22.12.0 或更高版本、npm、curl 和 tar。在项目根目录运行以下命令。首次安装约需下载 1.5 GB，之后只需运行第二行。

```sh
npm run setup:local
npm run play
```

打开[本机大厅](http://127.0.0.1:3240/perf/)。在启动服务的终端按 `Ctrl+C` 停止。macOS 也可以直接双击 [启动网页CS.command](启动网页CS.command)。

旧环境只更新九张地图时，停止本地服务，运行 `npm run setup:maps` 后重新启动。可用 `npm run maps:check` 离线检查 Perf8 文件。

## 按任务查找文档

| 想做什么 | 从这里开始 |
| --- | --- |
| 接手本轮开发，查看改动、测试和遗留问题 | [开发交接](HANDOFF.md) |
| 安装、换端口、排查启动问题 | [本地使用说明](本地使用说明.md) |
| 和朋友加入同一局 | [联机说明](ONLINE.md) |
| 修改大厅、对局、存档或邮箱 | [工程手册](docs/handbook/README.md) |
| 构建、测试或维护线上服务 | [开发与构建](docs/handbook/DEVELOPMENT.md) · [运维说明](docs/handbook/OPERATIONS.md) |
| 查找专题、旧版截图和验证报告 | [文档索引](docs/README.md) · [更新记录](CHANGELOG.md) |

## 来源与许可

本项目基于 [ETO-ze/dust2-web](https://github.com/ETO-ze/dust2-web) 的 `online-v1.4.0-perf.6.2`（`f4a2634`）派生。触控、离线运行和部分人机设计参考了 [dust2-offline](https://github.com/henhaogame/dust2-offline)。本项目与 Valve 无隶属关系。

原创代码和文档采用 [MIT 许可证](LICENSE.md)。第三方组件、地图、模型和音乐的来源与使用条件见[第三方声明](THIRD-PARTY-NOTICES.md)和[素材说明](docs/ASSETS.md)。
