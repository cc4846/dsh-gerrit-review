# dsh-gerrit-review

[English](README.md) · **简体中文**

一个 DeepSeek Harness 插件：把 Gerrit 评审工作收进会话侧栏。跟踪关心的 change，看检查状态、
投票和行内评审意见，把要改的意见交给智能体，改完在 Gerrit 上标记已解决。

![Gerrit Review 面板](docs/preview.svg)

## 功能

- **按会话跟踪 change。** 粘贴 change 号、Gerrit 链接或 `Change-Id`，这条 change 就进入本会话的
  列表。每行显示标题、patch set、提交人、投票标签和 Gerrit 报告的检查状态。
- **找到还没跟踪的。** 点 *搜索* 会用输入框里的文字（为空时用 `defaultQuery`）走一次 Gerrit 查询，
  列出的每条都带一个 *跟踪* 按钮。
- **读评审内容。** 展开一行会按文件分组加载行内意见，标出未解决的那些，给配置为自动化账号的评论
  打上 **AI** 标签，并以增删行着色显示该 change 的补丁。
- **把活交给智能体。** 勾选要改的意见，点 *交给智能体*，面板把这些意见以编号引文插入输入框：
  `## Review Comment 1`、`file:line` 和意见正文。它从不替你发送，你补充自己的说明后再提交。
  如果输入框暂时接不下（正在提交，或会话侧没有该服务），同样的内容会写进
  `.scratch/gerrit-review-<change>.md`，交接不会悄无声息地丢掉。
- **闭环收尾。** 改完之后勾上同一批意见，点 *标记已解决*：插件会向 Gerrit 提交一次 review，只对
  这些讨论串写 `unresolved: false`。
- **看本地改动。** 同一个标签页列出会话仓库的 `git status` 与逐文件增删行数，方便和 Gerrit 上的
  内容对照。
- **用工作树隔离任务。** 一键创建 `../<repo>-cl<number>`，分支 `review/cl<number>/ps<patch set>`，
  并把该 patch set 应用进去。不会自动删除任何东西，删除需要二次确认。

除两处刻意的写操作——标记讨论串已解决、提交一条回复——其余都是只读。面板没有 +2、提交、废弃
或 push 按钮。

## 安装

插件是纯 ESM 包，没有构建步骤。

```bash
git clone https://github.com/cc4846/dsh-gerrit-review.git
```

然后在 DSH 里打开 **插件 → 添加插件**，指向这个目录；或用插件工具：

```
plugin_manager  action: install_bundle  target: <本地目录的绝对路径>
```

DSH 会依据包里的 `cordis.patch.yml` 组装 bundle，不需要改别的地方。

## 配置

点会话标题栏上的 **Gerrit Review** 按钮（在日程入口左边，点一下展开、再点一下收起）就能打开面板；
它本质上是右侧栏的一个标签页，也可以从标签栏或引导页进入。然后点 **设置**，填三项。

1. **Gerrit 地址** —— HTTP 前端地址，要带端口，例如 `http://gerrit.example.com:8088`。插件向
   这个地址下的 `/a/...` 发请求，所以它必须是 Gerrit 认证 REST API 真正应答的地址。
2. **用户名** —— 你的 Gerrit 账号名（change 列表里显示的那个，不是邮箱）。
3. **HTTP password** —— 在 Gerrit 的 **Settings → HTTP Credentials → Generate new password**
   生成。粘贴一次即可。它由 DSH 的凭据服务保存，引用名 `GERRIT_HTTP_PASSWORD`，绝不写进插件
   自己的文件；面板只告诉你是否已保存，永远不会读回明文。

点 **测试连接** 验证，面板会显示找到的 Gerrit 版本。

其余可选项在插件的配置块里：

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `botAuthors` | `[]` | 视为自动化评审者的账号，会与 Gerrit 用户名、邮箱、显示名比对。它们的评论会带 **AI** 标签，并启用 *只看未解决的 AI 意见* 按钮。默认空，不做任何预设。 |
| `defaultQuery` | `is:open` | 搜索框为空时点「搜索」实际执行的查询。 |
| `diffLimitLines` | `2000` | 面板渲染补丁的行数上限，超出截断。硬上限 20000。 |
| `resolveMessage` | `''` | 标记已解决时一并提交的可选说明。 |
| `pollIntervalMs` | `60000` | 面板打开时自动刷新的间隔，下限 60 秒（每次刷新都要为每个在跟踪的变更打一次 Gerrit），设为 `0` 则关闭自动刷新、只保留手动刷新按钮。面板不可见时间隔翻倍，最长十分钟。 |
| `baseUrl` / `username` | `''` | 设置表单的初始值，预置安装时有用。 |

## 评审闭环

```
Gerrit change  →  面板读意见  →  你勾选要改的  →  引文进入输入框
                                                        ↓
                     Gerrit 显示讨论串已解决  ←  你点标记已解决  ←  智能体改完，你复核
```

交接刻意是手动的：插件只把文本放进你的输入框并把光标留在那里。不会替你提交，智能体的产出先回到
你手上复核，之后才可能动 Gerrit。

## 工作树

`创建工作树` 是让两个评审任务互不干扰的方式。插件执行

```
git worktree add --detach -b review/cl<number>/ps<patch set> ../<repo>-cl<number> HEAD
```

然后用 `git apply --3way` 把该 change 的补丁应用进新工作树。工作树是独立目录，所以一个评审的改动
不会混进另一个。它只创建一次，直到你主动删除；面板在删除前会要求再点一次。

## 智能体工具

Host 侧注册一个工具 `gerrit_review`。智能体可以用 change 号调用它，取回意见（可加
`unresolvedOnly: true`）、change 标题和链接，因此在收到摘要后还能自己拉完整讨论串。它只读，不写。

## 环境要求

- DSH `>=0.2.2-rc.3 <0.3.0`
- Node `>=20`（内置运行时满足）
- 一个启用了 REST API 的 Gerrit，以及你账号的 HTTP password
- `PATH` 里有 `git`，用于本地改动与工作树功能

## 说明与限制

- **走 HTTP，不走 SSH。** Gerrit 的 SSH 评审命令无法携带 `unresolved` 标志，所以标记已解决必须
  依赖 REST API。如果你的 Gerrit 只开 SSH，只读部分也用不了——插件会直接告诉你连不上该地址。
- **不处理 SSH 密钥。** 插件从不读取或复制私钥。它的 git 调用沿用你环境已有的身份。
- **一条 change 一个 ref key。** 键为 `gerrit:<host>/<project>#<number>`，所以两个项目里相同的
  change 号仍是两行。
- **补丁走 REST**，从 `/revisions/<rev>/patch` 取回并做 base64 解码。完全不经过
  `refs/changes/…`，这也是差分视图不需要 SSH 权限的原因。
- 跟踪的 change 与工作树记录存放在 `~/.dsh/gerrit-review/state.json`。凭据不在那里。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。
