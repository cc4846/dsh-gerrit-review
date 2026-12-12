# dsh-gerrit-review

[English](README.md) · **简体中文**

一个 DeepSeek Harness 插件：把 Gerrit 评审工作收进会话侧栏。跟踪关心的 change，看检查状态、
投票和行内评审意见，把要改的意见交给智能体，改完在 Gerrit 上标记已解决。

![Gerrit Review 面板](docs/preview.svg)

## 功能

- **按会话跟踪 change。** 粘贴 change 号、Gerrit 链接或 `Change-Id`，这条 change 就进入本会话的
  列表。每行显示标题、patch set、提交人、投票标签和 Gerrit 报告的检查状态。
- **先看你自己的变更。** 面板打开时按 Gerrit 的 *Your* 菜单分组列出与你相关的未合并变更：
  待你处理、你提交的、等你评审的、以及 CC 给你的。每行一键跟踪，别人的变更只有主动搜索才会出现。
  已经跟踪的变更不会在这里和搜索结果里重复出现——它们统一列在下方「已跟踪」里。
  列表缓存 20 秒，点 *刷新* 强制重读。
- **找到还没跟踪的。** 搜索框有三个范围：*我的变更*（以你为 owner、reviewer 或 cc）、
  *全部未合并*（`is:open`）、以及 *自定义查询*（自己写 Gerrit 查询）。列出的每条都带一个
  *跟踪* 按钮，结果标题会写明这次真正执行的查询。
- **读评审内容。** 展开一行会按文件分组加载行内意见，标出未解决的那些，给配置为自动化账号的评论
  打上 **AI** 标签，并以增删行着色显示该 change 的补丁。
- **把活交给智能体。** 勾选要改的意见，点 *交给智能体*，面板把这些意见以编号引文插入输入框：
  `## Review Comment 1`、`file:line` 和意见正文。它从不替你发送，你补充自己的说明后再提交。
  如果输入框暂时接不下（正在提交，或会话侧没有该服务），同样的内容会写进
  `.scratch/gerrit-review-<change>.md`，交接不会悄无声息地丢掉。
- **闭环收尾。** 改完之后可以在意见原地回答：每条意见都有 *回复* 链接，未解决的讨论串上
  *发送并解决* 会把你的回复作为该意见的子回复提交，并在同一次 review 里把讨论串标为已解决。
  不想留言的修改照样可以勾选后点 *标记已解决*。
- **可浮动成独立窗口。** 点 *浮动* 把标签页移入一个按屏幕尺寸调整的可缩放窗口，侧栏列太窄时
  也能舒服地读长评审意见。
- **先读再决定要不要跟踪。** 「我的变更」每行直接显示还有多少条未解决意见，点开就能就地读，
  不需要先把它加进会话的工作集；回复、标记已解决、把意见交给智能体时才需要跟踪。
- **安静地提醒。** 「待我处理」或「待我评审」的 change 出现新的未解决意见时，右下角会浮出一次
  小提示（无需跟踪）；20 秒后自动收起，同一个数量不会反复打扰。提醒的开关在插件配置表单里。

除两处刻意的写操作——标记讨论串已解决、提交一条回复——其余都是只读。
对 Gerrit 本身不会做别的改动：面板没有 +2、提交、废弃或 push 按钮。

## 安装

插件是纯 ESM 包，没有构建步骤，DSH 直接按包里的 `cordis.patch.yml` 组装。在 DSH 里打开
**插件 → 添加插件**，按来源填一种即可。

1. **GitHub（推荐）** —— 填仓库地址：

   ```
   https://github.com/cc4846/dsh-gerrit-review
   ```

   跟的是默认分支；升级时用同一个来源再装一次。要锁定版本可以在后面加 `#<分支或标签>`，
   例如 `github:cc4846/dsh-gerrit-review#v0.5.0`。

2. **源码下载** —— `git clone` 仓库，或在 GitHub 上 *Download ZIP* 后解压，在同一个对话框里
   填解压目录的绝对路径。不需要编译，也不用打包。

3. **Release 版本** —— 从 GitHub Releases 下载对应版本的包，解压后按第 2 种方式填目录。

用插件工具时这几种来源同样可以：

```
plugin_manager  action: install_bundle  target: github:cc4846/dsh-gerrit-review
plugin_manager  action: install_bundle  target: <目录绝对路径>
```

DSH 会依据包里的 `cordis.patch.yml` 组装 bundle，不需要改别的地方。

## 配置

点会话标题栏上的 **评审** 按钮（在会话标题右侧、会话管理图标之后，点一下展开、再点一下收起）就能打开面板；
它本质上是右侧栏的一个标签页，也可以从标签栏或引导页进入。

地址、用户名、密码、刷新间隔和安静提醒是一份**一次性配置**，存在 DSH 的插件设置里、所有会话共用，
评审面板本身没有设置表单：

1. 打开 DSH 的 **设置** 对话框，在左侧选 **Gerrit 评审**（插件页里 **gerrit-review** 行的
   **配置**（Configure）打开的是同一个表单）；
2. 填 **Gerrit 地址**、**用户名**、**HTTP password**，按需调整 **刷新间隔**（秒，`0` 表示只手动
   刷新）、开关 **安静提醒**，点 **保存**。

- **Gerrit 地址** —— HTTP 前端地址，要带端口，例如 `http://gerrit.example.com:8088`。插件向
  这个地址下的 `/a/...` 发请求，所以它必须是 Gerrit 认证 REST API 真正应答的地址。
- **用户名** —— 你的 Gerrit 账号名（change 列表里显示的那个，不是邮箱）。
- **HTTP password** —— 在 Gerrit 的 **Settings → HTTP Credentials → Generate new password**
  生成。密码框只写：保存后留空表示保持原值，不会把密码读回界面。若 DSH 里另有凭据
  `GERRIT_HTTP_PASSWORD`（环境变量），它优先于表单里的密码，供 CLI 或无界面场景使用。
- **安静提醒** —— 默认开启：「待我处理」或「待我评审」的 change 出现新的未解决意见时，右下角
  浮出一次提示，无需先跟踪；关掉后不再打扰，面板其余功能不变。

**测试连接** 用输入框里的当前值探测地址和凭证，不会保存；结果（成功 / 401 / 连不上 /
不像 Gerrit）直接显示在按钮下方。密码框留空时会用已保存的密码去测，和「保存」的效果一致。

未配置时面板顶部会给出提示并指向 **设置 → Gerrit 评审**，填完点 **刷新** 即可。

这个设置板块由插件自己的配置接口驱动，不依赖 DSH 为第三方插件提供的设置命名空间，所以表单
始终可见、保存始终生效；插件页里 **gerrit-review** 行的 **配置** 打开的是同一个表单。

其余可选项不在表单里，写在插件的配置块（`cordis.patch.yml`）中，改完重启插件生效：

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `botAuthors` | `[]` | 视为自动化评审者的账号，会与 Gerrit 用户名、邮箱、显示名比对。它们的评论会带 **AI** 标签，并启用 *只看未解决的 AI 意见* 按钮。默认空，不做任何预设。 |
| `defaultQuery` | `is:open` | 搜索框为空时点「搜索」实际执行的查询。 |
| `diffLimitLines` | `2000` | 面板渲染补丁的行数上限，超出截断。硬上限 20000。 |
| `pollIntervalMs` | `180000` | 面板打开时自动刷新的间隔（毫秒）。设置表单里按秒填，范围 30–1800；`0` 关闭自动刷新、只保留手动刷新按钮。面板不可见时间隔翻倍，最长十分钟。 |

## 评审闭环

```
Gerrit change  →  面板读意见  →  你勾选要改的  →  引文进入输入框
                                                        ↓
                     Gerrit 显示讨论串已解决  ←  你点标记已解决  ←  智能体改完，你复核
```

交接刻意是手动的：插件只把文本放进你的输入框并把光标留在那里。不会替你提交，智能体的产出先回到
你手上复核，之后才可能动 Gerrit。

## 智能体工具

Host 侧注册一个工具 `gerrit_review`。智能体可以用 change 号调用它，取回意见（可加
`unresolvedOnly: true`）、change 标题和链接，因此在收到摘要后还能自己拉完整讨论串。它只读，不写。

## 在 Codex / ChatGPT 桌面端使用

仓库里的 `codex/` 是同一份评审能力的 Codex 插件包：一个 stdio MCP 服务器
（`codex/lib/mcp-server.js`）加一份 skill（`codex/skills/gerrit-review/SKILL.md`），
与侧边栏共用 `lib/gerrit-core.js`。

```bash
# 在仓库根目录：注册本仓库为 marketplace，再安装插件
codex plugin marketplace add .
codex plugin add gerrit-review@dsh-gerrit-review
```

装好后在 Codex 里可以直接说「看下待我评审的 Gerrit 变更」「这条 change 的意见帮我改掉」，
它会调用 `gerrit_my_changes`、`gerrit_change_detail`、`gerrit_reply` 等 10 个 MCP 工具。

配置走 MCP 环境变量（`GERRIT_URL`、`GERRIT_USERNAME`、`GERRIT_HTTP_PASSWORD`），或写
`%APPDATA%\dsh-gerrit-review\config.json`（Linux/macOS 为
`~/.config/dsh-gerrit-review/config.json`）。环境变量优先，可与侧边栏共用同一份配置。

边界：ChatGPT 桌面端 / Codex 没有侧边栏 UI，只有 skills + MCP，所以这里能复刻「对话式评审」
（列表、搜索、详情、补丁、回复、Done、交接），面板、浮动窗、通知这些界面能力只在 DSH 里。

修改共享核心后跑 `node tools/sync-codex.mjs` 同步 `codex/lib/`，`--check` 供 CI 校验漂移。

## 环境要求

- DSH `>=0.2.2-rc.3 <0.3.0`
- Node `>=20`（内置运行时满足）
- 一个启用了 REST API 的 Gerrit，以及你账号的 HTTP password

## 说明与限制

- **走 HTTP，不走 SSH。** Gerrit 的 SSH 评审命令无法携带 `unresolved` 标志，所以标记已解决必须
  依赖 REST API。如果你的 Gerrit 只开 SSH，只读部分也用不了——插件会直接告诉你连不上该地址。
- **不处理 SSH 密钥。** 插件从不读取或复制私钥，也不再调用 git。
- **一条 change 一个 ref key。** 键为 `gerrit:<host>/<project>#<number>`，所以两个项目里相同的
  change 号仍是两行。
- **补丁走 REST**，从 `/revisions/<rev>/patch` 取回并做 base64 解码。完全不经过
  `refs/changes/…`，这也是差分视图不需要 SSH 权限的原因。
- **「我的变更」列表就是几条 Gerrit 查询。** 一次跑 `is:open attention:self`、`owner:self`、
  `reviewer:self`、`cc:self`，每组十行。Gerrit 低于 3.3 时 *待我处理* 组会报错，其余三组照常加载。
- 跟踪的 change 存放在 `~/.dsh/gerrit-review/state.json`。地址、用户名和 HTTP password 都在插件配置里（密码也可由 `GERRIT_HTTP_PASSWORD` 环境变量提供，已配置时优先）。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。
