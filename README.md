# Codex 待办侧栏控制台

在一个地方看清正在做什么、接下来做什么、哪些事情还在等确认。可独立运行，也可在具备受支持连接的 Codex 桌面窗口右侧使用。

**[下载 v1.0.0 安装包](https://github.com/EagleRanger/codex-todo-sidebar/releases/download/v1.0.0/codex-todo-sidebar-v1.0.0.zip)** · [运行手册](codex-todo-sidebar/references/operation.md) · [Skill 入口](codex-todo-sidebar/SKILL.md)

如果它帮到了你，欢迎给本仓库点一个 Star。

![工作清单界面，使用示例数据](codex-todo-sidebar/assets/preview.png)

## 快速开始

Windows 10/11，安装 Node.js 24 或以上完整版。解压下载的 ZIP，进入解压后的父目录。也可以从本仓库根目录运行下列命令。无需安装 npm 包。

```powershell
cd codex-todo-sidebar
node scripts/sidebar.mjs doctor
node scripts/sidebar.mjs self-test
node scripts/sidebar.mjs install
node scripts/sidebar.mjs serve
```

用本机浏览器打开最后一条命令输出的链接，保留进程。链接含本次临时访问码，请勿公开。只想使用独立控制台可跳过 install。安装命令将 Skill 复制到当前用户的 Codex 技能目录，已有同名目录时停止。Codex 重新发现技能后可用 `$codex-todo-sidebar` 调用。

## 五栏怎么用

| 栏目 | 用法 |
| --- | --- |
| 执行 | 核对当前进度、本机执行顺序和历史回执。排队不会自行发送或执行。 |
| 近期 | 记录眼前的工作，点开项目方向调整目标、阶段和优先级。 |
| 中期 | 维护已明确、稍后推进的事项。 |
| 远期 | 保存想法和未立项的草稿，需要时转为近期待办。 |
| 工作 | 汇总工作原卡，按需接入一个 UTF-8 文本文件。 |

右上角「总待办」可搜索和筛选。左键查看详情，右键编辑或标记完成。文本同步只读，双边编辑时保留差异待核对。阶段验收和子项完成分别记录。

## 桌面接入与隐私

独立模式使用本机回环服务和单独的数据目录。桌面模式需要 Windows 上已有的、使用者授权的 Codex 本机 DevTools 连接及兼容的本地索引，属于可选兼容适配。它会在主窗口挂载临时界面，依赖宿主版本。没有现成连接也能用独立模式。请先看[桌面连接与退出](codex-todo-sidebar/references/operation.md)。

桌面模式按本机对话编号分开清单。识别聊天中的明确记录要求、读取当日活动摘要须另行选择 `--capture`。个人清单、聊天记录、账号配置和业务项目适配器均未打包。执行队列为本机版，外部派单、跨设备通知、专用工程系统及账号启动器不在此版本内。

## 源码与许可

`codex-todo-sidebar/` 为可安装的完整 Skill，含入口、运行手册、控制器、界面、本地存储和自测。第三方代码保留原有许可证，见[依赖说明](codex-todo-sidebar/THIRD_PARTY.md)。本次未为其他代码另行授予开源许可。

## English

Codex Todo Sidebar is a Chinese-language, local-first task console for Windows. Run the commands above with Node.js 24+ to start the standalone view. The optional desktop integration requires an existing, authorized local Codex debugging connection and a compatible desktop build. The installation archive contains no user data. Desktop capture and text import are opt-in.
