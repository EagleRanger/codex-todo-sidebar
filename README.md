# Codex 待办清单

在 Windows 上把待办清单放到 Codex 窗口右边。记录当前任务，查看执行进度，按阶段安排工作。首次使用从空白清单开始。

**[下载 v1.1.0 安装包](https://github.com/EagleRanger/codex-todo-sidebar/releases/download/v1.1.0/codex-todo-sidebar-v1.1.0.zip)** · [使用与升级](codex-todo-sidebar/references/operation.md) · [Skill 入口](codex-todo-sidebar/SKILL.md)

如果这个工具方便了你的工作，欢迎给本仓库点一个 Star。

![待办清单示例数据](codex-todo-sidebar/assets/preview.png)

## 第一次使用

1. 使用 Windows 10/11 x64、Microsoft Edge 和 Node.js 24 或以上。打开 Windows 商店版 Codex，保留一个可见主窗口。
2. 解压 ZIP，进入 `codex-todo-sidebar` 文件夹，双击 **Install-and-Open.cmd**。
3. 看到右边的待办清单后即可记录。下次需要时再双击打开，已有运行实例会复用。

只需解压一次。安装器不会更改 Codex 启动参数或开机设置。已有其他版本时请先停止服务，备份旧 Skill 目录并移出，再安装新版。用户数据目录与程序分开。

默认显示的是跟随 Codex 的独立窗口，使用系统 Edge 的应用模式。无需调试端口、聊天索引或登录信息。窗口右边空间不足时可能覆盖一部分主窗口，建议留出约 330 像素。仅复制 Skill 不会自动弹窗。

## 用法

| 栏目 | 用途 |
| --- | --- |
| 执行 | 查看正在做的事、执行顺序和历史回执 |
| 近期 | 安排眼前的工作，点开项目方向调整目标与阶段 |
| 中期 | 维护稍后推进的正式事项 |
| 远期 | 存放尚未立项的想法和草稿 |
| 工作 | 汇总工作原卡、读取指定的 UTF-8 文本 |

右上角「总待办」可以搜索和筛选。左键看详情，右键改状态。文本同步只读，双边编辑会提示核对。完成子项不会直接签结整个阶段。

## 命令行

在含有 SKILL.md 的目录中运行。无需 npm 安装。

```powershell
node scripts/sidebar.mjs doctor
node scripts/sidebar.mjs self-test
node scripts/sidebar.mjs install-and-open
node scripts/sidebar.mjs status
node scripts/sidebar.mjs stop
```

只需本机网页时，可使用 `node scripts/sidebar.mjs serve`。输出链接包含本次访问码，请勿转发。靠右模式与网页模式共用本机清单，同一时间使用一种。

## 功能边界

默认靠右模式不会自动切换到当前聊天的任务。需要按对话关联、跳转和引用时，另有[高级接入](codex-todo-sidebar/references/operation.md)，需要用户已有的、明确授权的 Codex 本机调试连接和兼容的对话索引，数据独立存储。该适配依赖宿主界面版本。读取聊天活动须另行开启。

安装包包含完整五栏界面、控制器、脚本、本地存储逻辑和自测，不含个人卡片、聊天记录、账号凭据或专用业务服务。执行队列只在本机记录，不会自动发消息。第三方代码保留[原有许可证](codex-todo-sidebar/THIRD_PARTY.md)，没有为其他代码另授开源许可。

## English

A Windows task list that follows the Codex desktop window. Keep a single Codex window visible, unzip the release and run Install-and-Open.cmd. The default companion uses Microsoft Edge app mode and Node.js 24+. It works without signing in or enabling a debugging connection. Per-chat linking is a separate, optional mode.
