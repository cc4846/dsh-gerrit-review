/**
 * Client half of dsh-gerrit-review.
 *
 * Renders the sidebar tab: tracked Gerrit changes with their votes, checks,
 * review comments and patch, the session repository's local changes, and the
 * worktrees the panel created. Every read and write goes through the Host's
 * plugin-owned `/gerrit-review` HTTP route; nothing here talks to Gerrit.
 *
 * Built with the zero-build module contract: this file is loaded as a client
 * module whose factory id equals the package name, React comes from the browser
 * module table, and all text flows through the client locale service.
 */

window.__ModuleLoader__.load({
  id: 'dsh-gerrit-review',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef } = React

    /** Sidebar tab identity. Doubles as the body slot key and the locale namespace. */
    const TAB_ID = 'dsh-gerrit-review'
    /** Tab kind the sidebar's own UI opens by. */
    const TAB_KIND = 'gerrit-review'
    /** Plugin-owned HTTP route served by the Host half. */
    const CHANNEL = '/gerrit-review'
    /** Locale namespace, matching the package name convention. */
    const NS = 'dsh-gerrit-review'

    /**
     * The page's own base, used for the plugin's HTTP route.
     *
     * The desktop shell serves the page from `dsh-app://app/` while the injected
     * transport origin (`__DSH_TRANSPORT__.streamBaseUrl`) is the Host's real
     * `http://127.0.0.1:<port>` — a different origin. Host plugin routes answer no
     * `Access-Control-Allow-*` headers, so a cross-origin request is refused
     * outright; the shell forwards every non-static `dsh-app://app` path to the
     * Host same-origin instead. `document.baseURI` also carries a reverse-proxy
     * directory prefix, which a leading-slash path would discard.
     * @returns A base URL string usable as the second `new URL` argument.
     */
    function httpBase() {
      const base = typeof document !== 'undefined' ? document.baseURI : undefined
      if (typeof base === 'string' && base !== '') return base
      const transport = globalThis.__DSH_TRANSPORT__?.streamBaseUrl
      if (typeof transport === 'string' && transport !== '') return transport
      return 'http://dsh.internal/'
    }

    /**
     * Resolve one route against the page base with leading slashes stripped.
     * @param path - route below the base, with or without a leading slash.
     * @returns the absolute route URL.
     */
    function routeUrl(path) {
      const base = httpBase()
      let directory
      try {
        const parsed = new URL(base)
        parsed.search = ''
        parsed.hash = ''
        if (!parsed.pathname.endsWith('/')) parsed.pathname = `${parsed.pathname}/`
        directory = parsed.href
      } catch {
        directory = base
      }
      return new URL(path.replace(/^\/+/u, ''), directory)
    }

    /** Every string the panel can show, in the two languages this plugin ships. */
    const DICTIONARIES = {
      zh: {
        'tab.title': 'Gerrit 评审',
        'guide.title': '跟踪 Gerrit 变更',
        'guide.description': '检查状态、评审意见与差异，把修改建议交给智能体',
        'header.title': 'Gerrit 评审',
        'header.refresh': '刷新',
        'header.settings': '设置',
        'header.open': 'Gerrit 评审',
        'header.open.short': '评审',
        'header.open.hint': '打开 Gerrit 评审面板',
        'view.changes': '变更',
        'view.local': '本地改动',
        'view.worktrees': '工作树',
        'view.float': '浮动',
        'view.float.hint': '在独立窗口里打开，可拖动、可拖边调整大小',
        'setup.title': '三步就能用',
        'setup.step1': '① 填 Gerrit 地址，要带端口',
        'setup.step2': '② 填 Gerrit 用户名',
        'setup.step3': '③ 粘贴 HTTP password',
        'setup.hint': '密码在 Gerrit 的 Settings → HTTP Credentials 里生成，只保存在 DSH 凭据中，插件读不回来。',
        'setup.action': '保存并测试连接',
        'status.bar.none': '还没连上 Gerrit，点这里配置',
        'status.bar.ready': '{host} · 密码已存',
        'status.bar.noPassword': '{host} · 密码未存',
        'status.bar.count': '{n} 条跟踪中',
        'row.selectUnresolved': '点这里展开并全选这些意见',
        'empty.changes': '这个会话还没有跟踪任何变更。',
        'empty.hint': '粘贴 change 号或 Gerrit 链接来跟踪。',
        'empty.local': '工作区没有改动。',
        'track.placeholder': '粘贴 change 号、Gerrit 链接或 Change-Id',
        'track.button': '跟踪',
        'search.button': '搜索',
        'search.result': '搜到 {n} 条',
        'search.empty': '没有匹配的 change',
        'search.track': '跟踪',
        'search.scope.mine': '我的变更',
        'search.scope.all': '全部未合并',
        'search.scope.query': '自定义查询',
        'search.scope.hint': '选范围，或在自定义查询里直接写 Gerrit 查询',
        'search.query.placeholder': '例如 owner:zhangsan is:open，或 reviewer:lisi',
        'search.effective': '范围：{query}',
        'confirm.cancel': '取消',
        'confirm.ok': '确定',
        'confirm.worktree.title': '建立工作树',
        'confirm.worktree.body': '将为 #{n} 在当前仓库新建一个独立工作树，并检出当前 patch set。',
        'confirm.untrack.title': '停止跟踪',
        'confirm.untrack.body': '将不再跟踪 #{n}，Gerrit 上的评审记录不受影响。',
        'reminder.title': '有 {n} 条审核意见待确认',
        'reminder.view': '查看',
        'reminder.dismiss': '知道了',
        'settings.title': '连接设置',
        'settings.baseUrl': 'Gerrit 地址',
        'settings.baseUrl.hint': '例如 http://gerrit.example.com:8088',
        'settings.username': '用户名',
        'settings.password': 'HTTP password',
        'settings.password.hint': '在 Gerrit 的 Settings → HTTP Credentials 生成，只保存在 DSH 凭据里',
        'settings.password.stored': '已保存',
        'settings.password.missing': '未保存',
        'settings.save': '保存',
        'settings.verify': '测试连接',
        'settings.clear': '清除密码',
        'settings.saved': '已保存',
        'settings.verified': '连接正常',
        'status.open': '未合并',
        'status.merged': '已合并',
        'status.abandoned': '已废弃',
        'status.new': '评审中',
        'status.draft': '草稿',
        'change.patchSet': '第 {n} 版',
        'change.unresolved': '{n} 条未解决',
        'change.comments': '{n} 条评论',
        'change.noComments': '没有评审意见',
        'change.detach': '停止跟踪',
        'change.open': '在 Gerrit 打开',
        'change.diff': '查看差异',
        'change.diff.hide': '收起差异',
        'change.reply.placeholder': '在这个 change 上回复…',
        'change.worktree': '建立工作树',
        'hint.handoff': '已勾选全部未解决意见，再点一次即可交给智能体',
        'hint.resolve': '已勾选全部未解决意见，再点一次即可标记已解决',
        'hint.nothing': '没有待处理的未解决意见',
        'comment.unknownLine': '整体意见',
        'comment.resolved': '已解决',
        'comment.ai': 'AI',
        'select.all': '全选',
        'select.none': '取消全选',
        'select.ai': '只选 AI 未解决',
        'footer.selected': '已选 {n} / {total}',
        'footer.handoff': '交给智能体',
        'footer.handoff.done': '已放进输入框',
        'footer.handoffFile': '输入框不可用，已写入 {path}',
        'footer.resolve': '标记已解决',
        'footer.resolve.blocked': '配好密码后这里才能标记',
        'footer.resolve.done': '已在 Gerrit 解决 {n} 条',
        'footer.reply': '发送回复',
        'mine.title': '我的变更',
        'mine.hint': '与我相关、还没合并的变更',
        'mine.empty': '没有与我相关的未合并变更。',
        'mine.track': '跟踪',
        'mine.tracked': '已跟踪',
        'mine.error': '这一组没取回来：{message}',
        'mine.group.attention': '待我处理',
        'mine.group.owner': '我提交的',
        'mine.group.reviewer': '待我评审',
        'mine.group.cc': '抄送我',
        'comment.reply': '回复',
        'comment.reply.placeholder': '回复这条意见…',
        'comment.reply.send': '发送',
        'comment.reply.done': '发送并解决',
        'comment.reply.cancel': '取消',
        'comment.reply.sent': '已回复',
        'comment.reply.doneSent': '已回复并标记解决',
        'worktree.created': '已建立工作树：{path}',
        'worktree.remove': '删除工作树',
        'worktree.remove.confirm': '再点一次确认删除',
        'diff.truncated': '差异过长，只显示前 {n} 行',
        'error.not-configured': '先在设置里填 Gerrit 地址和用户名。',
        'error.auth': '凭据不正确：检查用户名和 HTTP password。',
        'error.not-found': 'Gerrit 上找不到这个 change。',
        'error.network': '连不上 Gerrit。',
        'error.timeout': 'Gerrit 请求超时。',
        'error.bad-input': '输入无法识别。',
        'error.not-a-repo': '当前目录不在 git 仓库里。',
        'error.rate-limited': 'Gerrit 认为请求太频繁，稍等一下再试。',
        'error.server': 'Gerrit 服务端出错了。',
        'error.request': 'Gerrit 拒绝了这次请求。',
        'error.stale': '这条意见已经变了：重新加载后再标记已解决。',
        'error.git': 'git 命令执行失败。',
        'error.apply': '补丁没能应用进这个工作树。',
        'error.worktree': '创建工作树失败。',
        'error.no-cwd': '这个会话没有工作目录。',
        'error.no-revision': '这个 change 还没有可用的 revision。',
        'error.not-tracked': '这个会话没有跟踪这条 change。',
        'error.empty-reply': '回复内容不能为空。',
        'error.comment-not-found': '这条意见在 Gerrit 上已经不存在了，刷新后再试。',
        'error.internal': '插件内部出错了。',
        'error.generic': '出错了：{message}',
        'busy': '处理中…',
      },
      en: {
        'tab.title': 'Gerrit Review',
        'guide.title': 'Track Gerrit changes',
        'guide.description': 'Checks, review comments and the diff, handed to the agent',
        'header.title': 'Gerrit Review',
        'header.refresh': 'Refresh',
        'header.settings': 'Settings',
        'header.open': 'Gerrit Review',
        'header.open.short': 'Review',
        'header.open.hint': 'Open the Gerrit review panel',
        'view.changes': 'Changes',
        'view.local': 'Local changes',
        'view.worktrees': 'Worktrees',
        'view.float': 'Float',
        'view.float.hint': 'Open in its own window; drag it or its edges to move and resize',
        'setup.title': 'Three steps to start',
        'setup.step1': '1. Gerrit address, port included',
        'setup.step2': '2. Your Gerrit username',
        'setup.step3': '3. Paste the HTTP password',
        'setup.hint': 'Generate it in Gerrit under Settings → HTTP Credentials. It is kept in DSH credentials only and can never be read back.',
        'setup.action': 'Save and test the connection',
        'status.bar.none': 'Gerrit is not connected yet — click to configure',
        'status.bar.ready': '{host} · password stored',
        'status.bar.noPassword': '{host} · no password',
        'status.bar.count': '{n} tracked',
        'row.selectUnresolved': 'Click to expand and select all of these',
        'empty.changes': 'No change is tracked in this session yet.',
        'empty.hint': 'Paste a change number or Gerrit link to track one.',
        'empty.local': 'The working tree is clean.',
        'track.placeholder': 'Paste a change number, Gerrit link or Change-Id',
        'track.button': 'Track',
        'search.button': 'Search',
        'search.result': '{n} found',
        'search.empty': 'No change matched',
        'search.track': 'Track',
        'search.scope.mine': 'My changes',
        'search.scope.all': 'All open',
        'search.scope.query': 'Custom query',
        'search.scope.hint': 'Pick a scope, or type a Gerrit query under Custom query',
        'search.query.placeholder': 'for example owner:jane is:open, or reviewer:joe',
        'search.effective': 'Scope: {query}',
        'confirm.cancel': 'Cancel',
        'confirm.ok': 'Confirm',
        'confirm.worktree.title': 'Create a worktree',
        'confirm.worktree.body': 'Create a separate worktree for #{n} in this repository and check out its current patch set.',
        'confirm.untrack.title': 'Stop tracking',
        'confirm.untrack.body': 'Stop tracking #{n}. The review on Gerrit is not touched.',
        'reminder.title': '{n} review comments need confirmation',
        'reminder.view': 'View',
        'reminder.dismiss': 'Got it',
        'settings.title': 'Connection',
        'settings.baseUrl': 'Gerrit address',
        'settings.baseUrl.hint': 'for example http://gerrit.example.com:8088',
        'settings.username': 'Username',
        'settings.password': 'HTTP password',
        'settings.password.hint': 'Generated in Gerrit under Settings → HTTP Credentials; stored in DSH credentials only',
        'settings.password.stored': 'stored',
        'settings.password.missing': 'not stored',
        'settings.save': 'Save',
        'settings.verify': 'Test connection',
        'settings.clear': 'Clear password',
        'settings.saved': 'Saved',
        'settings.verified': 'Connection works',
        'status.open': 'Open',
        'status.merged': 'Merged',
        'status.abandoned': 'Abandoned',
        'status.new': 'In review',
        'status.draft': 'Draft',
        'change.patchSet': 'Patch set {n}',
        'change.unresolved': '{n} unresolved',
        'change.comments': '{n} comments',
        'change.noComments': 'No review comments',
        'change.detach': 'Stop tracking',
        'change.open': 'Open in Gerrit',
        'change.diff': 'Show diff',
        'change.diff.hide': 'Hide diff',
        'change.reply.placeholder': 'Reply on this change…',
        'change.worktree': 'Create worktree',
        'hint.handoff': 'All unresolved comments are ticked — press Hand off again.',
        'hint.resolve': 'All unresolved comments are ticked — press Mark resolved again.',
        'hint.nothing': 'Nothing unresolved to act on.',
        'comment.unknownLine': 'General comment',
        'comment.resolved': 'resolved',
        'comment.ai': 'AI',
        'select.all': 'Select all',
        'select.none': 'Select none',
        'select.ai': 'Only unresolved AI comments',
        'footer.selected': '{n} of {total} selected',
        'footer.handoff': 'Hand to agent',
        'footer.handoff.done': 'Placed in the composer',
        'footer.handoffFile': 'Composer unavailable, wrote {path}',
        'footer.resolve': 'Resolve',
        'footer.resolve.blocked': 'Add the password to resolve here',
        'footer.resolve.done': 'Resolved {n} on Gerrit',
        'footer.reply': 'Send reply',
        'mine.title': 'My changes',
        'mine.hint': 'Changes involving me that are still open',
        'mine.empty': 'No open change involves me.',
        'mine.track': 'Track',
        'mine.tracked': 'Tracked',
        'mine.error': 'This group did not load: {message}',
        'mine.group.attention': 'Waiting on me',
        'mine.group.owner': 'Submitted by me',
        'mine.group.reviewer': 'Review requested',
        'mine.group.cc': 'Copied to me',
        'comment.reply': 'Reply',
        'comment.reply.placeholder': 'Reply to this comment…',
        'comment.reply.send': 'Send',
        'comment.reply.done': 'Send and resolve',
        'comment.reply.cancel': 'Cancel',
        'comment.reply.sent': 'Replied',
        'comment.reply.doneSent': 'Replied and resolved',
        'worktree.created': 'Worktree created: {path}',
        'worktree.remove': 'Remove worktree',
        'worktree.remove.confirm': 'Click again to confirm',
        'diff.truncated': 'Diff is long; showing the first {n} lines',
        'error.not-configured': 'Set the Gerrit address and username first.',
        'error.auth': 'Credentials rejected: check the username and HTTP password.',
        'error.not-found': 'Gerrit has no such change.',
        'error.network': 'Cannot reach Gerrit.',
        'error.timeout': 'The Gerrit request timed out.',
        'error.bad-input': 'That input could not be recognised.',
        'error.not-a-repo': 'The working directory is not inside a git repository.',
        'error.rate-limited': 'Gerrit is rate limiting this request; try again shortly.',
        'error.server': 'Gerrit failed on its side.',
        'error.request': 'Gerrit rejected that request.',
        'error.stale': 'That comment changed: reload before resolving it.',
        'error.git': 'A git command failed.',
        'error.apply': 'The patch would not apply in this worktree.',
        'error.worktree': 'Creating the worktree failed.',
        'error.no-cwd': 'This session has no working directory.',
        'error.no-revision': 'This change has no revision to read yet.',
        'error.not-tracked': 'This session does not track that change.',
        'error.empty-reply': 'The reply is empty.',
        'error.comment-not-found': 'That comment no longer exists on Gerrit; refresh and try again.',
        'error.internal': 'The plugin failed internally.',
        'error.generic': 'Something failed: {message}',
        'busy': 'Working…',
      },
    }

    /** Theme tokens used by the panel; every name is a real `--dsw-alias-*` token. */
    const T = {
      text: 'var(--dsw-alias-label-primary)',
      textMuted: 'var(--dsw-alias-label-tertiary)',
      textSoft: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l2)',
      borderSoft: 'var(--dsw-alias-border-l1)',
      hover: 'var(--dsw-alias-interactive-bg-hover)',
      danger: 'var(--dsw-alias-state-error-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      success: 'var(--dsw-alias-state-success-primary)',
      accent: 'var(--dsw-alias-state-business-primary)',
      accentSoft: 'var(--dsw-alias-interactive-bg-hover-accent)',
      surface: 'var(--dsw-alias-bg-base)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
    }

    /**
     * Interpolate `{name}` placeholders in a locale string.
     * @param template - template text.
     * @param values - replacement values.
     * @returns the rendered text.
     */
    function format(template, values) {
      return template.replace(/\{(\w+)\}/gu, (_match, key) => (values?.[key] === undefined ? '' : String(values[key])))
    }

    /**
     * Render a Gerrit timestamp the way the review panel shows it.
     *
     * Gerrit sends `YYYY-MM-DD HH:MM:SS[.fffffffff]` without a zone. The
     * wall-clock fields are taken as written — that is the time the Gerrit UI
     * displays too — and only the shape is localised: today's comments show
     * the clock time, older ones month/day (plus the year when it differs).
     * @param value - the raw `updated` value of a comment.
     * @returns display text, or `''` when the value is not a timestamp.
     */
    function commentTime(value) {
      if (typeof value !== 'string') return ''
      const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/u.exec(value)
      if (match === null) return ''
      const [year, month, day, hour, minute] = match.slice(1).map(Number)
      const when = new Date(year, month - 1, day, hour, minute)
      const now = new Date()
      const clock = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
      if (year === now.getFullYear() && month === now.getMonth() + 1 && day === now.getDate()) return clock
      const monthDay = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      return year === now.getFullYear() ? `${monthDay} ${clock}` : `${String(year)}-${monthDay} ${clock}`
    }

    /**
     * A generous starting rectangle for the floating panel.
     *
     * The dockkit cascades a small default panel and remembers the last one it
     * placed, so this only has to be a sensible first size: big enough to read
     * a diff without resizing, small enough to keep the conversation visible.
     * @returns the rectangle, in CSS pixels.
     */
    function floatRect() {
      const measuredWidth = typeof window === 'undefined' ? 0 : Number(window.innerWidth)
      const measuredHeight = typeof window === 'undefined' ? 0 : Number(window.innerHeight)
      const viewWidth = Number.isFinite(measuredWidth) && measuredWidth > 0 ? measuredWidth : 1280
      const viewHeight = Number.isFinite(measuredHeight) && measuredHeight > 0 ? measuredHeight : 800
      const w = Math.min(1240, Math.max(880, Math.round(viewWidth * 0.76)))
      const hgt = Math.min(920, Math.max(600, Math.round(viewHeight * 0.82)))
      return {
        x: Math.max(0, Math.round((viewWidth - w) / 2)),
        y: Math.max(24, Math.round((viewHeight - hgt) / 2)),
        width: w,
        height: hgt,
      }
    }

    /**
     * A modal confirmation for an action that costs more than a misclick.
     * @param props - copy, the busy flag, and the two callbacks.
     * @returns the overlay.
     */
    function ConfirmDialog({ title, body, busy, t, onCancel, onConfirm }) {
      useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') onCancel() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onCancel])
      return h(
        'div',
        {
          style: {
            alignItems: 'center',
            background: 'rgba(0,0,0,0.42)',
            display: 'flex',
            inset: 0,
            justifyContent: 'center',
            position: 'fixed',
            zIndex: 1300,
          },
        },
        h(
          'div',
          {
            style: {
              background: T.layer1,
              border: `1px solid ${T.border}`,
              borderRadius: '10px',
              boxShadow: '0 18px 48px rgba(0,0,0,0.5)',
              maxWidth: '380px',
              padding: '16px',
              width: 'min(380px, 88vw)',
            },
          },
          h('div', { style: { color: T.text, fontSize: '13px', fontWeight: 600, marginBottom: '6px' } }, title),
          h('div', { style: { color: T.textSoft, fontSize: '12px', lineHeight: '1.55', marginBottom: '14px' } }, body),
          h(
            'div',
            { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } },
            h('button', { style: buttonStyle, disabled: busy, onClick: onCancel }, t('confirm.cancel')),
            h('button', { style: primaryButtonStyle, disabled: busy, onClick: onConfirm }, t('confirm.ok')),
          ),
        ),
      )
    }

    /**
     * Inline styles shared by several elements.
     * @param extra - overrides for this element.
     * @returns one style object.
     */
    function sx(extra) {
      return extra
    }

    /** Small, borderless button. */
    const buttonStyle = {
      background: 'transparent',
      border: `1px solid ${T.border}`,
      borderRadius: '6px',
      color: T.textSoft,
      cursor: 'pointer',
      fontSize: '12px',
      lineHeight: '20px',
      padding: '1px 8px',
      whiteSpace: 'nowrap',
    }

    /** Accent-filled primary button. */
    const primaryButtonStyle = {
      ...buttonStyle,
      background: T.accentSoft,
      borderColor: T.accent,
      color: T.text,
    }

    /** A dimmed button: still pressable so a click can explain why it is unavailable. */
    const unavailableStyle = (base) => ({ ...base, cursor: 'default', opacity: '0.55' })

    /** Toolbar-sized button: one notch smaller than the default, for the narrow sidebar. */
    const toolbarButtonStyle = { ...buttonStyle, fontSize: '11px', padding: '0 6px' }

    /** Truncated single-line text. */
    const ellipsis = {
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    }

    /** One chip showing a check state or a vote. */
    function Chip({ tone, children }) {
      const color = tone === 'danger' ? T.danger : tone === 'warn' ? T.warn : tone === 'success' ? T.success : T.textMuted
      return h(
        'span',
        {
          style: {
            border: `1px solid ${T.borderSoft}`,
            borderRadius: '6px',
            color,
            fontSize: '11px',
            lineHeight: '16px',
            padding: '0 6px',
            whiteSpace: 'nowrap',
          },
        },
        children,
      )
    }

    /** A labelled block of the settings form. */
    function Field({ label, hint, children }) {
      return h(
        'label',
        { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '10px' } },
        h('span', { style: { color: T.textSoft, fontSize: '12px' } }, label),
        children,
        hint === undefined ? null : h('span', { style: { color: T.textMuted, fontSize: '11px' } }, hint),
      )
    }

    /** Shared input styling. */
    const inputStyle = {
      background: T.layer2,
      border: `1px solid ${T.border}`,
      borderRadius: '6px',
      color: T.text,
      fontFamily: 'inherit',
      fontSize: '12px',
      padding: '5px 8px',
      width: '100%',
    }

    /**
     * The first-run panel: a short guided form for the three fields a fresh
     * install needs before anything else can work.
     *
     * The panel opens on an empty tracked list, and the settings form behind a
     * header button gave no reason to look there. This puts the three fields on
     * the first screen and disappears once a connection is stored.
     * @param props - form state, the save handler and the translator.
     * @returns the guided block.
     */
    function SetupGuide({ busy, onSave, t }) {
      const [baseUrl, setBaseUrl] = useState('')
      const [username, setUsername] = useState('')
      const [password, setPassword] = useState('')
      return h(
        'div',
        { style: { borderBottom: `1px solid ${T.borderSoft}`, padding: '12px 10px' } },
        h('div', { style: { color: T.text, fontSize: '12px', fontWeight: 600, marginBottom: '2px' } }, t('setup.title')),
        h('ol', { style: { color: T.textSoft, fontSize: '11px', lineHeight: '18px', margin: '6px 0 10px', paddingLeft: '18px' } },
          h('li', null, t('setup.step1')),
          h('li', null, t('setup.step2')),
          h('li', null, t('setup.step3'))),
        h('input', {
          value: baseUrl,
          onChange: (event) => setBaseUrl(event.target.value),
          placeholder: t('settings.baseUrl.hint'),
          style: { ...inputStyle, marginBottom: '6px' },
          spellCheck: false,
        }),
        h('input', {
          value: username,
          onChange: (event) => setUsername(event.target.value),
          placeholder: t('settings.username'),
          style: { ...inputStyle, marginBottom: '6px' },
          spellCheck: false,
        }),
        h('input', {
          type: 'password',
          value: password,
          onChange: (event) => setPassword(event.target.value),
          placeholder: t('settings.password'),
          style: { ...inputStyle, marginBottom: '8px' },
          autoComplete: 'off',
          spellCheck: false,
        }),
        h('button', {
          style: { ...primaryButtonStyle, width: '100%' },
          disabled: busy || baseUrl.trim() === '' || username.trim() === '',
          onClick: () => onSave({ baseUrl, username, password }),
        }, t('setup.action')),
        h('div', { style: { color: T.textMuted, fontSize: '11px', lineHeight: '16px', marginTop: '6px' } }, t('setup.hint')),
      )
    }

    /**
     * The always-visible connection line under the header.
     *
     * Configured or not, reachable or not, tracked how many: all of it used to
     * be invisible unless the settings form was open.
     * @param props - current settings, the tracked count and the click handler.
     * @returns the status strip.
     */
    function ConnectionBar({ settings, count, onConfigure, t }) {
      const configured = typeof settings.baseUrl === 'string' && settings.baseUrl.trim() !== ''
      const host = configured ? settings.baseUrl.replace(/^https?:\/\//u, '').replace(/\/+$/u, '') : ''
      const label = configured
        ? format(settings.canResolve ? t('status.bar.ready') : t('status.bar.noPassword'), { host })
        : t('status.bar.none')
      const tone = !configured ? T.warn : settings.canResolve ? T.success : T.warn
      return h(
        'div',
        {
          onClick: onConfigure,
          style: {
            alignItems: 'center',
            borderBottom: `1px solid ${T.borderSoft}`,
            color: T.textMuted,
            cursor: 'pointer',
            display: 'flex',
            fontSize: '11px',
            gap: '6px',
            lineHeight: '16px',
            padding: '4px 10px',
          },
        },
        h('span', { style: { background: tone, borderRadius: '50%', flex: '0 0 auto', height: '6px', width: '6px' } }),
        h('span', { style: { flex: '1 1 auto', ...ellipsis } }, label),
        configured && count > 0
          ? h('span', { style: { color: T.textSoft, flex: '0 0 auto' } }, format(t('status.bar.count'), { n: count }))
          : null,
      )
    }

    /**
     * Render one unified diff with cheap per-line colouring.
     * @param props - diff text plus the truncation flag.
     * @returns the block.
     */
    function DiffView({ text, truncated, totalLines, t }) {
      const lines = useMemo(() => text.split('\n'), [text])
      return h(
        'div',
        { style: { background: T.layer1, border: `1px solid ${T.borderSoft}`, borderRadius: '6px', marginTop: '8px', overflow: 'auto', maxHeight: '360px' } },
        truncated
          ? h(
            'div',
            { style: { color: T.warn, fontSize: '11px', padding: '4px 8px' } },
            format(t('diff.truncated'), { n: lines.length, total: totalLines }),
          )
          : null,
        h(
          'pre',
          {
            style: {
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontSize: '11px',
              lineHeight: '16px',
              margin: 0,
              padding: '6px 8px',
              whiteSpace: 'pre',
            },
          },
          lines.map((line, index) => {
            const color = line.startsWith('+++') || line.startsWith('---')
              ? T.textMuted
              : line.startsWith('+')
                ? T.success
                : line.startsWith('-')
                  ? T.danger
                  : line.startsWith('@@')
                    ? T.accent
                    : T.textSoft
            return h('div', { key: index, style: { color } }, line === '' ? ' ' : line)
          }),
        ),
      )
    }

    /**
     * The "my changes" section: the account's own review queue.
     *
     * It mirrors the Gerrit web UI's menu instead of asking the user to build a
     * query: waiting on me, submitted by me, review requested, copied to me.
     * Tracking a row is what brings it into the panel below.
     * @param props - groups from the host, the tracked numbers and the tracker.
     * @returns the section.
     */
    function MyChanges({ groups, error, busy, trackedNumbers, onTrack, t }) {
      const visible = groups.filter((group) => group.changes.length > 0 || group.error !== undefined)
      return h(
        'div',
        { style: { borderBottom: `1px solid ${T.borderSoft}`, padding: '8px 10px' } },
        h(
          'div',
          { style: { alignItems: 'baseline', display: 'flex', gap: '6px', marginBottom: '6px' } },
          h('span', { style: { color: T.text, fontSize: '12px', fontWeight: 600 } }, t('mine.title')),
          h('span', { style: { color: T.textMuted, fontSize: '11px' } }, t('mine.hint')),
        ),
        error === undefined
          ? null
          : h('div', { style: { color: T.danger, fontSize: '11px', marginBottom: '4px' } }, format(t('mine.error'), { message: error })),
        visible.length === 0
          ? h('div', { style: { color: T.textMuted, fontSize: '11px' } }, t('mine.empty'))
          : visible.map((group) => h(
            'div',
            { key: group.id, style: { marginBottom: '6px' } },
            h(
              'div',
              { style: { color: T.textSoft, fontSize: '11px', margin: '2px 0 3px' } },
              `${t(`mine.group.${group.id}`)} (${String(group.changes.length)})`,
            ),
            group.error === undefined
              ? null
              : h('div', { style: { color: T.warn, fontSize: '10px', marginBottom: '2px' } }, format(t('mine.error'), { message: group.error })),
            group.changes.map((row) => h(
              'div',
              { key: String(row.number), style: { alignItems: 'center', display: 'flex', gap: '6px', padding: '2px 0' } },
              h('a', {
                href: row.url,
                target: '_blank',
                rel: 'noreferrer noopener',
                style: { color: T.accent, fontSize: '11px', minWidth: '46px', textDecoration: 'none' },
              }, `#${String(row.number)}`),
              h('span', { title: row.subject, style: { color: T.text, flex: '1 1 auto', fontSize: '11px', ...ellipsis } }, row.subject),
              row.owner === '' ? null : h('span', { style: { color: T.textMuted, fontSize: '10px', ...ellipsis, maxWidth: '90px' } }, row.owner),
              trackedNumbers.has(row.number)
                ? h(Chip, { tone: 'success' }, t('mine.tracked'))
                : h('button', {
                  style: { ...buttonStyle, fontSize: '11px', padding: '0 6px' },
                  disabled: busy,
                  onClick: () => onTrack(row.number),
                }, t('mine.track')),
            )),
          )),
      )
    }

    /**
     * One tracked change: the collapsed summary and the expanded review surface.
     * @param props - change snapshot, panel callbacks and translators.
     * @returns the row.
     */
    function ChangeRow(props) {
      const {
        change, expanded, detail, diff, busy, selection, handedOff, botAuthors, canResolve,
        onToggleExpand, onToggleComment, onSelectAll, onSelectNone, onSelectAi, onQuickSelect,
        onHandoff, onResolve, onReply, onReplyComment, onDiff, onRefresh, onAskConfirm, t,
      } = props
      const comments = detail?.comments ?? []
      const unresolved = comments.filter((comment) => comment.unresolved === true && comment.isRoot === true)
      const aiSet = useMemo(() => {
        const set = new Set()
        const match = (comment, needle) => [comment.authorUsername, comment.authorEmail, comment.author]
          .some((value) => typeof value === 'string' && value.toLowerCase() === needle)
        for (const pattern of botAuthors) {
          if (typeof pattern !== 'string') continue
          const needle = pattern.toLowerCase()
          for (const comment of comments) {
            if (match(comment, needle)) set.add(comment.id)
          }
        }
        return set
      }, [comments, botAuthors])
      const title = change.subject ?? change.key
      const selectedCount = comments.filter((comment) => selection.has(comment.id)).length
      const [hint, setHint] = useState(undefined)
      /**
       * Comment actions need a selection; with none, the first press selects
       * every unresolved comment and explains the second press, which is
       * friendlier than a silent no-op on a disabled button.
       */
      const actOnComments = (action, hintKey) => {
        if (busy === true) return
        if (selectedCount > 0) {
          setHint(undefined)
          action()
          return
        }
        if (unresolved.length === 0) {
          setHint(t('hint.nothing'))
          return
        }
        onQuickSelect(change.key)
        setHint(t(hintKey))
      }
      return h(
        'div',
        { style: { borderBottom: `1px solid ${T.borderSoft}` } },
        h(
          'div',
          {
            onClick: () => onToggleExpand(change.key),
            style: { cursor: 'pointer', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '4px' },
          },
          h(
            'div',
            { style: { alignItems: 'baseline', display: 'flex', gap: '6px' } },
            h('span', { style: { color: T.textMuted, fontSize: '11px', ...ellipsis } }, `#${change.number}`),
            h('span', { style: { color: T.text, flex: '1 1 auto', fontSize: '12px', ...ellipsis } }, title),
            change.patchSet === undefined ? null : h(Chip, null, format(t('change.patchSet'), { n: change.patchSet.number })),
            change.owner === undefined || change.owner === ''
              ? null
              : h('span', { style: { color: T.textMuted, fontSize: '11px', ...ellipsis, maxWidth: '120px' } }, change.owner),
          ),
          change.error === undefined
            ? h(
              'div',
              { style: { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px' } },
              h(
                Chip,
                { tone: change.status === 'MERGED' ? 'success' : change.status === 'ABANDONED' ? 'warn' : undefined },
                t(`status.${String(change.status ?? 'NEW').toLowerCase()}`),
              ),
              // Two votes and two checks is what a row can show before the line
              // turns into noise; the rest is one click away in the expansion.
              ...change.votes.slice(0, 2).map((vote, index) => h(Chip, {
                key: `v${String(index)}`,
                tone: vote.value > 0 ? 'success' : 'danger',
              }, `${vote.label} ${vote.value > 0 ? '+' : ''}${String(vote.value)}`)),
              ...(change.checks ?? []).slice(0, 2).map((check, index) => h(Chip, {
                key: `c${String(index)}`,
                tone: check.state === 'success' ? 'success' : check.state === 'failure' ? 'danger' : check.state === 'pending' ? 'warn' : undefined,
              }, check.name)),
              // The unresolved count doubles as the shortest path to the main
              // action: it expands the row and selects every unresolved comment
              // in one press, instead of asking for a click, then a tick each.
              change.unresolvedCount > 0
                ? h('button', {
                  type: 'button',
                  title: t('row.selectUnresolved'),
                  onClick: (event) => {
                    event.stopPropagation()
                    onQuickSelect(change.key)
                  },
                  style: {
                    background: T.layer1,
                    border: `1px solid ${T.warn}`,
                    borderRadius: '9px',
                    color: T.warn,
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: '10px',
                    lineHeight: '16px',
                    padding: '0 7px',
                    whiteSpace: 'nowrap',
                  },
                }, format(t('change.unresolved'), { n: change.unresolvedCount }))
                : h(Chip, null, format(t('change.comments'), { n: change.commentCount ?? 0 })),
            )
            : h('div', { style: { color: T.danger, fontSize: '11px' } }, change.error),
        ),
        expanded
          ? h(
            'div',
            { style: { padding: '0 10px 10px' } },
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '8px' } },
              // Navigation and lifecycle actions on the left; the selection
              // summary and its two bulk buttons on the right of the same line.
              h(
                'div',
                { style: { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px' } },
                h(
                  'div',
                  { style: { alignItems: 'center', display: 'flex', gap: '4px' } },
                  change.url === undefined ? null : h('a', {
                    href: change.url,
                    target: '_blank',
                    rel: 'noreferrer noopener',
                    style: { color: T.accent, fontSize: '11px', textDecoration: 'none' },
                  }, t('change.open')),
                  h('button', { style: toolbarButtonStyle, onClick: () => onDiff(change.key) }, diff === undefined ? t('change.diff') : t('change.diff.hide')),
                  h('button', { style: toolbarButtonStyle, disabled: busy, onClick: onRefresh }, t('header.refresh')),
                  h('button', {
                    style: toolbarButtonStyle,
                    disabled: busy,
                    onClick: () => onAskConfirm('worktree', change),
                  }, t('change.worktree')),
                  h('button', {
                    style: toolbarButtonStyle,
                    disabled: busy,
                    onClick: () => onAskConfirm('untrack', change),
                  }, t('change.detach')),
                ),
                // The selection cluster wraps as one unit, so a narrow sidebar
                // moves it to its own line instead of splitting it mid-group.
                h(
                  'div',
                  { style: { alignItems: 'center', display: 'flex', gap: '4px', marginLeft: 'auto' } },
                  h('span', { style: { color: T.textMuted, fontSize: '10px', whiteSpace: 'nowrap' } }, format(t('footer.selected'), { n: selectedCount, total: unresolved.length })),
                  h('button', { style: toolbarButtonStyle, onClick: () => onSelectAll(change.key) }, t('select.all')),
                  h('button', { style: toolbarButtonStyle, onClick: () => onSelectNone(change.key) }, t('select.none')),
                ),
              ),
              // Comment actions get their own line: they are the main workflow
              // and the first things to wrap on a narrow sidebar.
              h(
                'div',
                { style: { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px' } },
                h('button', { style: toolbarButtonStyle, onClick: () => onSelectAi(change.key, aiSet) }, t('select.ai')),
                h('button', {
                  style: selectedCount === 0 ? unavailableStyle(primaryButtonStyle) : primaryButtonStyle,
                  disabled: busy,
                  onClick: () => actOnComments(() => onHandoff(change.key), 'hint.handoff'),
                }, t('footer.handoff')),
                /**
                 * Resolve needs a stored password. Without one the button is
                 * replaced by the deep link already offered above, so the panel
                 * never presents an action that is certain to fail.
                 */
                canResolve
                  ? h('button', {
                    style: selectedCount === 0 ? unavailableStyle(buttonStyle) : buttonStyle,
                    disabled: busy,
                    onClick: () => actOnComments(() => onResolve(change.key), 'hint.resolve'),
                  }, t('footer.resolve'))
                  : h('span', { style: { color: T.textMuted, fontSize: '11px' } }, t('footer.resolve.blocked')),
              ),
            ),
            hint === undefined ? null : h('div', { style: { color: T.warn, fontSize: '11px', marginBottom: '6px' } }, hint),
            diff === undefined ? null : h(DiffView, { text: diff.text, truncated: diff.truncated, totalLines: diff.totalLines, t }),
            comments.length === 0
              ? h('div', { style: { color: T.textMuted, fontSize: '11px', padding: '6px 0' } }, t('change.noComments'))
              : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                comments.map((comment) => h(CommentBlock, {
                  key: comment.id,
                  comment,
                  isAi: aiSet.has(comment.id),
                  isHanded: handedOff.has(comment.id),
                  selected: selection.has(comment.id),
                  busy,
                  onToggle: () => onToggleComment(change.key, comment.id),
                  onReply: (target, text, done) => onReplyComment(change.key, target, text, done),
                  t,
                })),
              ),
            h(
              'div',
              { style: { display: 'flex', gap: '6px', marginTop: '8px' } },
              h(ReplyBox, { changeKey: change.key, onReply, busy, t }),
            ),
          )
          : null,
      )
    }

    /**
     * The inline reply box of one change.
     * @param props - change key, sender and translator.
     * @returns the box.
     */
    function ReplyBox({ changeKey, onReply, busy, t }) {
      const [text, setText] = useState('')
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '6px', width: '100%' } },
        h('textarea', {
          value: text,
          onChange: (event) => setText(event.target.value),
          placeholder: t('change.reply.placeholder'),
          rows: 2,
          style: { ...inputStyle, resize: 'vertical' },
        }),
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'flex-end' } },
          h('button', {
            style: primaryButtonStyle,
            disabled: busy || text.trim() === '',
            onClick: async () => {
              const ok = await onReply(changeKey, text)
              if (ok) setText('')
            },
          }, t('footer.reply')),
        ),
      )
    }

    /**
     * One review comment, with an inline reply on its thread.
     *
     * A reply goes to the comment's own thread (`in_reply_to`), and "Send and
     * resolve" adds `unresolved: false` on that reply — Gerrit keeps a thread's
     * resolution state on its last comment, so this is exactly Done, without
     * rewriting the reviewer's text.
     * @param props - the comment, its flags and the thread sender.
     * @returns the comment card.
     */
    function CommentBlock({ comment, isAi, isHanded, selected, busy, onToggle, onReply, t }) {
      const [open, setOpen] = useState(false)
      const [text, setText] = useState('')
      const [sending, setSending] = useState(false)
      /** 'reply' | 'done' once this thread has been answered from here. */
      const [sent, setSent] = useState(undefined)
      /** Patch set and time, right-aligned on the header row. */
      const meta = [
        comment.patchSet === undefined ? undefined : format(t('change.patchSet'), { n: comment.patchSet }),
        commentTime(comment.updated) === '' ? undefined : commentTime(comment.updated),
      ].filter((part) => part !== undefined).join(' · ')
      const send = async (done) => {
        setSending(true)
        try {
          const ok = await onReply(comment, text, done)
          if (ok) {
            setSent(done ? 'done' : 'reply')
            setText('')
            setOpen(false)
          }
        } finally {
          setSending(false)
        }
      }
      return h(
        'div',
        {
          style: {
            background: comment.unresolved ? T.layer1 : 'transparent',
            border: `1px solid ${comment.unresolved ? T.border : T.borderSoft}`,
            borderRadius: '6px',
            opacity: comment.unresolved ? 1 : 0.62,
            padding: '6px 8px',
          },
        },
        h(
          'div',
          { style: { alignItems: 'center', display: 'flex', gap: '6px', marginBottom: '3px' } },
          comment.unresolved && comment.isRoot === true
            ? h('input', { type: 'checkbox', checked: selected, onChange: onToggle })
            : null,
          h('span', { style: { color: T.textSoft, fontSize: '11px', ...ellipsis, maxWidth: '55%' } }, comment.file),
          h('span', { style: { color: T.textMuted, fontSize: '11px' } }, comment.line === undefined ? t('comment.unknownLine') : `:${String(comment.line)}`),
          h('span', { style: { color: T.textMuted, fontSize: '11px' } }, comment.author),
          isAi ? h(Chip, { tone: 'warn' }, t('comment.ai')) : null,
          comment.isRoot === true && comment.unresolved !== true ? h(Chip, null, t('comment.resolved')) : null,
          isHanded ? h(Chip, { tone: 'success' }, '→') : null,
        ),
        // Patch set and time get their own muted line: inline they were the
        // first thing to be clipped in a narrow sidebar.
        meta === ''
          ? null
          : h('div', {
            title: typeof comment.updated === 'string' ? comment.updated : undefined,
            style: { color: T.textMuted, fontSize: '10px', marginBottom: '3px' },
          }, meta),
        h('div', { style: { color: T.text, fontSize: '12px', lineHeight: '18px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, comment.message),
        sent === undefined
          ? null
          : h('div', { style: { color: T.success, fontSize: '10px', marginTop: '2px' } }, sent === 'done' ? t('comment.reply.doneSent') : t('comment.reply.sent')),
        open
          ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '4px' } },
            h('textarea', {
              value: text,
              onChange: (event) => setText(event.target.value),
              placeholder: t('comment.reply.placeholder'),
              rows: 2,
              autoFocus: true,
              style: { ...inputStyle, resize: 'vertical' },
            }),
            h(
              'div',
              { style: { display: 'flex', gap: '4px', justifyContent: 'flex-end' } },
              h('button', { style: buttonStyle, disabled: sending, onClick: () => setOpen(false) }, t('comment.reply.cancel')),
              h('button', {
                style: primaryButtonStyle,
                disabled: sending || text.trim() === '',
                onClick: () => void send(false),
              }, t('comment.reply.send')),
              comment.unresolved
                ? h('button', {
                  style: primaryButtonStyle,
                  disabled: sending || text.trim() === '',
                  onClick: () => void send(true),
                }, t('comment.reply.done'))
                : null,
            ),
          )
          : h('div', { style: { marginTop: '2px' } }, h('button', {
            type: 'button',
            onClick: () => setOpen(true),
            style: {
              background: 'transparent',
              border: 'none',
              color: T.accent,
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: '11px',
              padding: '0',
            },
          }, t('comment.reply'))),
      )
    }

    /**
     * The settings form: Gerrit address, username and the write-only HTTP password.
     * @param props - current settings and the save/verify/clear callbacks.
     * @returns the form.
     */
    function SettingsForm({ settings, passwordConfigured, onSave, onVerify, onClear, busy, t }) {
      const [baseUrl, setBaseUrl] = useState(settings.baseUrl ?? '')
      const [username, setUsername] = useState(settings.username ?? '')
      const [password, setPassword] = useState('')
      useEffect(() => {
        setBaseUrl(settings.baseUrl ?? '')
        setUsername(settings.username ?? '')
      }, [settings.baseUrl, settings.username])
      return h(
        'div',
        { style: { background: T.layer1, border: `1px solid ${T.borderSoft}`, borderRadius: '8px', margin: '8px 10px', padding: '10px' } },
        h('div', { style: { color: T.text, fontSize: '12px', fontWeight: 600, marginBottom: '8px' } }, t('settings.title')),
        h(Field, { label: t('settings.baseUrl'), hint: t('settings.baseUrl.hint') },
          h('input', { value: baseUrl, onChange: (event) => setBaseUrl(event.target.value), style: inputStyle, spellCheck: false })),
        h(Field, { label: t('settings.username') },
          h('input', { value: username, onChange: (event) => setUsername(event.target.value), style: inputStyle, spellCheck: false })),
        h(Field, {
          label: `${t('settings.password')} — ${passwordConfigured ? t('settings.password.stored') : t('settings.password.missing')}`,
          hint: t('settings.password.hint'),
        },
        h('input', {
          type: 'password',
          value: password,
          onChange: (event) => setPassword(event.target.value),
          style: inputStyle,
          autoComplete: 'off',
          spellCheck: false,
        })),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
          h('button', {
            style: primaryButtonStyle,
            disabled: busy,
            onClick: () => onSave({ baseUrl, username, password }),
          }, t('settings.save')),
          h('button', { style: buttonStyle, disabled: busy, onClick: () => onVerify({ baseUrl, username, password }) }, t('settings.verify')),
          h('button', { style: buttonStyle, disabled: busy || !passwordConfigured, onClick: onClear }, t('settings.clear')),
        ),
      )
    }

    /**
     * The local-changes view of the session's repository.
     * @param props - local snapshot and translator.
     * @returns the view.
     */
    function LocalChanges({ local, t }) {
      if (local === undefined) return h('div', { style: { color: T.textMuted, fontSize: '11px', padding: '10px' } }, t('busy'))
      const files = local.files ?? []
      const stats = local.stats ?? []
      return h(
        'div',
        { style: { padding: '8px 10px' } },
        h('div', { style: { color: T.textMuted, fontSize: '11px', marginBottom: '6px', ...ellipsis } }, `${local.root}${local.branch === '' ? '' : ` (${local.branch})`}`),
        files.length === 0
          ? h('div', { style: { color: T.textMuted, fontSize: '11px' } }, t('empty.local'))
          : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
            files.map((file) => {
              const stat = stats.find((candidate) => candidate.path === file.path)
              return h(
                'div',
                { key: file.path, style: { alignItems: 'center', display: 'flex', gap: '6px' } },
                h('span', { style: { color: T.textMuted, fontFamily: 'ui-monospace, monospace', fontSize: '11px', width: '26px' } }, file.status),
                h('span', { style: { color: T.text, flex: '1 1 auto', fontSize: '12px', ...ellipsis } }, file.path),
                stat === undefined || stat.added === null ? null : h('span', { style: { color: T.success, fontSize: '11px' } }, `+${String(stat.added)}`),
                stat === undefined || stat.deleted === null ? null : h('span', { style: { color: T.danger, fontSize: '11px' } }, `-${String(stat.deleted)}`),
              )
            }),
          ),
        local.diff === undefined || local.diff === ''
          ? null
          : h(DiffView, { text: local.diff, truncated: local.truncated === true, totalLines: local.totalLines ?? 0, t }),
      )
    }

    /**
     * The worktree view: what git knows plus what this plugin created.
     * @param props - worktree snapshot, callbacks and translator.
     * @returns the view.
     */
    function Worktrees({ worktrees, onRemove, t }) {
      if (worktrees === undefined) return h('div', { style: { color: T.textMuted, fontSize: '11px', padding: '10px' } }, t('busy'))
      return h(
        'div',
        { style: { padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '6px' } },
        (worktrees.trees ?? []).map((tree) => h(
          'div',
          { key: tree.path, style: { border: `1px solid ${T.borderSoft}`, borderRadius: '6px', padding: '6px 8px' } },
          h('div', { style: { color: T.text, fontSize: '11px', ...ellipsis } }, tree.path),
          h('div', { style: { color: T.textMuted, fontSize: '11px' } }, tree.branch ?? 'detached'),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '4px' } },
            h(ConfirmButton, { label: t('worktree.remove'), confirmLabel: t('worktree.remove.confirm'), onConfirm: () => onRemove(tree.path) })),
        )),
      )
    }

    /**
     * A button that needs a second click before it acts.
     * @param props - labels and the action.
     * @returns the button.
     */
    function ConfirmButton({ label, confirmLabel, onConfirm }) {
      const [armed, setArmed] = useState(false)
      useEffect(() => {
        if (!armed) return undefined
        const timer = setTimeout(() => setArmed(false), 4000)
        return () => clearTimeout(timer)
      }, [armed])
      return h('button', {
        style: { ...buttonStyle, borderColor: armed ? T.danger : T.border, color: armed ? T.danger : T.textSoft },
        onClick: () => {
          if (armed) {
            setArmed(false)
            onConfirm()
          } else {
            setArmed(true)
          }
        },
      }, armed ? confirmLabel : label)
    }

    /**
     * Build the quote text for one handoff.
     *
     * Headings use the `## Review Comment N` form the composer's quote sources
     * already recognise, and numbering continues from what the draft holds so a
     * second handoff appends instead of restarting.
     * @param items - selected comments with their change.
     * @param startIndex - number to give the first comment.
     * @returns the markdown block.
     */
    function buildQuote(items, startIndex) {
      const blocks = []
      items.forEach((item, index) => {
        const comment = item.comment
        const where = comment.line === undefined ? comment.file : `${comment.file}:${String(comment.line)}`
        blocks.push(`## Review Comment ${String(startIndex + index)}\n\n${where} — Gerrit #${String(item.change.number)} (${comment.author}):\n\n> ${comment.message.split('\n').join('\n> ')}`)
      })
      return blocks.join('\n\n')
    }

    /**
     * Count the `## Review Comment N` headings already in the draft.
     * @param draft - current composer text.
     * @returns the highest number present, or 0.
     */
    function lastCommentNumber(draft) {
      let highest = 0
      for (const match of String(draft ?? '').matchAll(/(?:^|\n)(?:> )?## Review Comment (\d+)/gu)) {
        highest = Math.max(highest, Number(match[1]))
      }
      return highest
    }

    /**
     * The sidebar tab body.
     * @param props - `sessionId` from the slot plus the tab hook context.
     * @returns the panel.
     */
    function Panel(props) {
      const { sessionId, t } = props
      const ctx = props.ctx
      const [settings, setSettings] = useState({})
      const [passwordConfigured, setPasswordConfigured] = useState(false)
      const [showSettings, setShowSettings] = useState(false)
      const [view, setView] = useState('changes')
      const [overview, setOverview] = useState({ changes: [], worktrees: {} })
      const [expanded, setExpanded] = useState(undefined)
      const [details, setDetails] = useState({})
      const [diffs, setDiffs] = useState({})
      const [selection, setSelection] = useState({})
      const [handedOff, setHandedOff] = useState(() => new Set())
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(undefined)
      const [local, setLocal] = useState(undefined)
      const [worktrees, setWorktrees] = useState(undefined)
      const [trackInput, setTrackInput] = useState('')
      const [confirmAsk, setConfirmAsk] = useState(undefined)
      const [reminder, setReminder] = useState(undefined)
      const [scope, setScope] = useState('mine')
      const [searchQuery, setSearchQuery] = useState(undefined)
      const [searchResults, setSearchResults] = useState(undefined)
      const [mine, setMine] = useState({ groups: [] })
      const mounted = useRef(true)
      useEffect(() => () => { mounted.current = false }, [])

      /**
       * Open the panel in its own window.
       *
       * A collapsed column is expanded first, because floating a rail tab would
       * leave nothing visible. An expanded one is floated at a usable size:
       * the dockkit's cascade default is a small panel, and the resize handles
       * only help once the window is big enough to read a diff in.
       * The tab id comes from the column's own list rather than from a hook, so
       * a tab that is not committed yet degrades instead of throwing.
       */
      const floatPanel = useCallback(() => {
        const right = ctx.sidebarRight
        if (right === undefined) return
        try {
          const tab = typeof right.tabsIn === 'function'
            ? right.tabsIn(sessionId).find((candidate) => candidate.kind === TAB_KIND)
            : undefined
          const isExpanded = typeof right.isExpanded === 'function' && right.isExpanded() === true
          if (!isExpanded) {
            right.toggleExpanded()
            return
          }
          if (tab !== undefined && typeof right.float === 'function') {
            right.float(tab.id, floatRect())
            return
          }
          right.toggleExpanded()
        } catch {
          setNotice(format(t('error.generic'), { message: 'sidebar' }))
        }
      }, [ctx, sessionId, t])

      /** Call one Host endpoint, surfacing a translated failure. */
      const call = useCallback(async (endpoint, payload) => {
        let response
        try {
          response = await fetch(routeUrl(`${CHANNEL}/${endpoint}`), {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload ?? {}),
          })
        } catch {
          throw new Error(t('error.network'))
        }
        if (response.status === 401 || response.status === 403) throw new Error(t('error.auth'))
        let result
        try {
          result = await response.json()
        } catch {
          throw new Error(format(t('error.generic'), { message: `HTTP ${String(response.status)}` }))
        }
        if (result?.ok === true) return result.value
        const code = result?.error?.code ?? 'generic'
        const known = t(`error.${code}`)
        const message = known === `error.${code}` ? format(t('error.generic'), { message: result?.error?.message ?? code }) : known
        throw new Error(message)
      }, [t])

      /** Repaint everything the current view shows; `options.fresh` also skips the my-changes cache. */
      const refresh = useCallback(async (options) => {
        setBusy(true)
        setNotice(undefined)
        try {
          const [nextSettings, credential] = await Promise.all([call('settings'), call('describe')])
          setSettings(nextSettings)
          setPasswordConfigured(credential.configured === true)
          if (view === 'changes') {
            const configured = typeof nextSettings.baseUrl === 'string' && nextSettings.baseUrl.trim() !== ''
            const [next, own] = await Promise.all([
              call('overview', { sessionId, detail: true }),
              configured
                ? call('myChanges', { fresh: options?.fresh === true }).catch((error) => ({ groups: [], error: String(error.message) }))
                : Promise.resolve({ groups: [] }),
            ])
            setOverview(next)
            setMine(own)
            const map = {}
            for (const change of next.changes) {
              if (change.comments !== undefined) map[change.key] = change
            }
            setDetails(map)
          } else if (view === 'local') {
            setLocal(await call('localChanges', { sessionId }))
          } else {
            setWorktrees(await call('worktrees', { sessionId }))
          }
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          if (mounted.current) setBusy(false)
        }
      }, [call, sessionId, view])

      useEffect(() => { void refresh() }, [refresh])

      /**
       * Repaint on a timer while this tab is the visible one.
       *
       * Two tiers mirroring the forge bundle: a tab the user is looking at
       * polls at `pollIntervalMs`, and a tab hidden behind another one backs
       * off to double that, capped at ten minutes. Nothing polls at all while
       * the document is hidden, and `pollIntervalMs <= 0` disables the timer
       * so only the Refresh button remains.
       */
      useEffect(() => {
        const interval = typeof settings.pollIntervalMs === 'number' ? settings.pollIntervalMs : 0
        if (interval <= 0) return undefined
        let timer
        let step = interval
        const schedule = () => {
          timer = setTimeout(() => {
            const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
            if (hidden) {
              step = Math.min(step * 2, 600000)
            } else {
              step = interval
              void refresh()
            }
            schedule()
          }, step)
        }
        schedule()
        return () => clearTimeout(timer)
      }, [refresh, settings.pollIntervalMs])

      /** Expand a row and make sure its detail is loaded. */
      const toggleExpand = useCallback(async (key) => {
        setExpanded((current) => (current === key ? undefined : key))
        if (details[key] !== undefined) return
        try {
          const detail = await call('detail', { key })
          setDetails((current) => ({ ...current, [key]: detail }))
        } catch (error) {
          setNotice(String(error.message))
        }
      }, [call, details])

      /**
       * Expand a change and select every unresolved comment on it.
       *
       * This is the one-press version of the main action's setup: the row's
       * unresolved count calls it, so the common case — open a change, fix
       * everything the reviewers flagged — costs one click instead of one per
       * comment. The detail load is awaited first because the selection is
       * built from the comments, which only exist after the fetch.
       */
      const quickSelect = useCallback(async (key) => {
        setExpanded(key)
        let detail = details[key]
        if (detail === undefined) {
          try {
            detail = await call('detail', { key })
            setDetails((current) => ({ ...current, [key]: detail }))
          } catch (error) {
            setNotice(String(error.message))
            return
          }
        }
        setSelection((current) => ({
          ...current,
          [key]: new Set((detail?.comments ?? []).filter((comment) => comment.unresolved).map((comment) => comment.id)),
        }))
      }, [call, details])

      /** Load one change's patch text. */
      const loadDiff = useCallback(async (key) => {
        if (diffs[key] !== undefined) {
          setDiffs((current) => {
            const next = { ...current }
            delete next[key]
            return next
          })
          return
        }
        try {
          const diff = await call('diff', { key })
          setDiffs((current) => ({ ...current, [key]: diff }))
        } catch (error) {
          setNotice(String(error.message))
        }
      }, [call, diffs])

      /** Toggle one comment in the handoff set. */
      const toggleComment = useCallback((key, id) => {
        setSelection((current) => {
          const next = new Set(current[key] ?? [])
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return { ...current, [key]: next }
        })
      }, [])

      /** Select every unresolved comment of one change. */
      const selectAll = useCallback((key) => {
        const comments = details[key]?.comments ?? []
        setSelection((current) => ({ ...current, [key]: new Set(comments.filter((comment) => comment.unresolved).map((comment) => comment.id)) }))
      }, [details])

      /** Clear the selection of one change. */
      const selectNone = useCallback((key) => {
        setSelection((current) => ({ ...current, [key]: new Set() }))
      }, [])

      /** Select only the unresolved comments authored by a configured bot account. */
      const selectAi = useCallback((key, aiSet) => {
        const comments = details[key]?.comments ?? []
        setSelection((current) => ({
          ...current,
          [key]: new Set(comments.filter((comment) => comment.unresolved && aiSet.has(comment.id)).map((comment) => comment.id)),
        }))
      }, [details])

      /** Collect the selected comments of one change in display order. */
      const selectedItems = useCallback((key) => {
        const change = details[key] ?? overview.changes.find((candidate) => candidate.key === key)
        if (change === undefined) return []
        const ids = selection[key] ?? new Set()
        return (change.comments ?? [])
          .filter((comment) => ids.has(comment.id) && comment.unresolved)
          .map((comment) => ({ change, comment }))
      }, [details, overview, selection])

      /**
       * Put the selected comments into the composer as numbered quotes.
       *
       * The composer is the primary channel because the agent then edits with
       * the draft in front of it. When the composer cannot take a quote — no
       * conversation service, a locked input phase, or a rejected insertion —
       * the same text goes to `.scratch/gerrit-review-<change>.md` instead, so
       * a handoff is never silently lost.
       */
      const handoff = useCallback(async (key) => {
        const items = selectedItems(key)
        if (items.length === 0) return
        const markHandedOff = () => {
          setHandedOff((current) => {
            const next = new Set(current)
            for (const item of items) next.add(item.comment.id)
            return next
          })
        }
        const writeFile = async (text) => {
          try {
            const result = await call('writeHandoff', { sessionId, key, text })
            setNotice(format(t('footer.handoffFile'), { path: result.path }))
          } catch (error) {
            setNotice(String(error.message))
          }
        }
        const actx = ctx.sessions.scope(sessionId)
        const conversation = actx === undefined ? undefined : ctx.get('conversation')
        if (actx === undefined || conversation === undefined) {
          await writeFile(buildQuote(items, 1))
          markHandedOff()
          return
        }
        const input = conversation.input.for(actx)
        const snapshot = input.state.getSnapshot()
        if (snapshot.phase === 'adjudicating' || snapshot.phase === 'submitting') {
          await writeFile(buildQuote(items, 1))
          markHandedOff()
          return
        }
        const text = buildQuote(items, lastCommentNumber(snapshot.draft) + 1)
        let placed = false
        try {
          placed = input.insertQuote(text) === true
        } catch {
          placed = false
        }
        if (!placed) {
          const draft = typeof snapshot.draft === 'string' ? snapshot.draft : ''
          try {
            input.setDraft(draft.trim() === '' ? text : `${draft}\n\n${text}`)
            placed = true
          } catch {
            placed = false
          }
        }
        if (!placed) {
          await writeFile(buildQuote(items, 1))
          markHandedOff()
          return
        }
        input.focus()
        markHandedOff()
        setNotice(t('footer.handoff.done'))
      }, [call, ctx, selectedItems, sessionId, t])

      /** Resolve the selected threads on Gerrit. */
      const resolve = useCallback(async (key) => {
        const items = selectedItems(key)
        if (items.length === 0) return
        setBusy(true)
        setNotice(undefined)
        try {
          const result = await call('resolve', {
            key,
            ids: items.map((item) => item.comment.id),
            message: settings.resolveMessage,
          })
          setNotice(format(t('footer.resolve.done'), { n: result.resolved }))
          await refresh()
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, refresh, selectedItems, settings.resolveMessage, t])

      /** Post a reply to one change. */
      const reply = useCallback(async (key, text) => {
        setBusy(true)
        try {
          await call('reply', { key, message: text })
          return true
        } catch (error) {
          setNotice(String(error.message))
          return false
        } finally {
          setBusy(false)
        }
      }, [call])

      /**
       * Reply inside one comment thread.
       *
       * `done` sends the same POST with `unresolved: false`, which Gerrit stores
       * on the new reply — the thread is then resolved without a second call.
       */
      const replyComment = useCallback(async (key, comment, text, done) => {
        setBusy(true)
        try {
          await call('reply', {
            key,
            commentId: comment.id,
            file: comment.file,
            message: text,
            unresolved: done ? false : undefined,
          })
          await refresh()
          return true
        } catch (error) {
          setNotice(String(error.message))
          return false
        } finally {
          setBusy(false)
        }
      }, [call, refresh])

      /** Open the modal that guards a change-level action. */
      const askConfirm = useCallback((kind, change) => {
        if (busy === true) return
        setConfirmAsk({
          kind,
          key: change.key,
          number: change.number,
          title: change.subject ?? change.key,
        })
      }, [busy])

      /** Stop tracking one change. */
      const untrack = useCallback(async (key) => {
        try {
          await call('untrack', { key })
          await refresh()
        } catch (error) {
          setNotice(String(error.message))
        }
      }, [call, refresh])

      /** Track whatever was pasted into the box. */
      const track = useCallback(async () => {
        if (trackInput.trim() === '') return
        setBusy(true)
        setNotice(undefined)
        try {
          await call('track', { sessionId, input: trackInput })
          setTrackInput('')
          await refresh()
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, refresh, sessionId, trackInput])

      /**
       * Ask Gerrit which changes match the typed query.
       *
       * An empty box is not an error: the host substitutes `defaultQuery`, so
       * opening search on a fresh install lists the account's open changes.
       */
      const search = useCallback(async () => {
        setBusy(true)
        setNotice(undefined)
        try {
          const query = scope === 'query'
            ? trackInput.trim()
            : scope === 'all'
              ? 'is:open'
              : 'is:open (owner:self OR reviewer:self OR cc:self)'
          const result = await call('query', { query })
          setSearchQuery(query === '' ? undefined : query)
          setSearchResults(result)
        } catch (error) {
          setSearchResults(undefined)
          setSearchQuery(undefined)
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, scope, trackInput])

      /** Track one row straight out of the search results. */
      const trackNumber = useCallback(async (number) => {
        setBusy(true)
        setNotice(undefined)
        try {
          await call('track', { sessionId, input: String(number) })
          setSearchResults(undefined)
          setTrackInput('')
          await refresh()
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, refresh, sessionId])

      /** Create an isolated worktree for one change. */
      const createWorktree = useCallback(async (key) => {
        setBusy(true)
        try {
          const result = await call('createWorktree', { sessionId, key })
          setNotice(format(t('worktree.created'), { path: result.path }))
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, sessionId, t])

      /** Run the modal's action once the user confirmed it. */
      const runConfirm = useCallback(async () => {
        if (confirmAsk === undefined) return
        const ask = confirmAsk
        setConfirmAsk(undefined)
        if (ask.kind === 'worktree') await createWorktree(ask.key)
        else await untrack(ask.key)
      }, [confirmAsk, createWorktree, untrack])

      /** Remove a worktree after the second click. */
      const removeWorktree = useCallback(async (path) => {
        setBusy(true)
        try {
          await call('removeWorktree', { sessionId, path })
          setView('worktrees')
          setWorktrees(await call('worktrees', { sessionId }))
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, sessionId])

      /** Store the settings, then the password when one was typed. */
      const saveSettings = useCallback(async (form) => {
        setBusy(true)
        setNotice(undefined)
        try {
          await call('saveSettings', { baseUrl: form.baseUrl, username: form.username })
          if (form.password.trim() !== '') {
            await call('setPassword', { password: form.password })
            setPasswordConfigured(true)
          }
          setSettings(await call('settings'))
          setNotice(t('settings.saved'))
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, t])

      /** Save then probe the connection. */
      const verifySettings = useCallback(async (form) => {
        setBusy(true)
        setNotice(undefined)
        try {
          await call('saveSettings', { baseUrl: form.baseUrl, username: form.username })
          if (form.password.trim() !== '') {
            await call('setPassword', { password: form.password })
            setPasswordConfigured(true)
          }
          const result = await call('verify')
          setNotice(`${t('settings.verified')} — Gerrit ${result.version}`)
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, t])

      /** Drop the stored password. */
      const clearPassword = useCallback(async () => {
        setBusy(true)
        try {
          await call('clearPassword')
          setPasswordConfigured(false)
        } catch (error) {
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call])

      const botAuthors = useMemo(() => settings.botAuthors ?? [], [settings.botAuthors])
      const changes = overview.changes ?? []
      // A fresh install has to configure before anything else can work, so the
      // form moves onto the first screen instead of hiding behind a button.
      const firstRun = typeof settings.baseUrl !== 'string' || settings.baseUrl.trim() === ''
      const trackedNumbers = useMemo(() => new Set(
        changes.filter((change) => typeof change.number === 'number').map((change) => change.number),
      ), [changes])
      // Unresolved comments across every tracked change: what an incoming
      // review asks the user to confirm before it counts as handled.
      const unresolvedTotal = useMemo(
        () => changes.reduce((sum, change) => sum + (typeof change.unresolvedCount === 'number' ? change.unresolvedCount : 0), 0),
        [changes],
      )
      // Where the last acknowledged count lives. Per Session, because two
      // Sessions may track different changes; localStorage, because a full
      // page reload should not replay a reminder the user already saw.
      const seenKey = 'dsh-gerrit-review:seen:' + sessionId
      /** Acknowledge every unresolved comment currently counted. */
      const dismissReminder = useCallback(() => {
        setReminder(undefined)
        try {
          window.localStorage.setItem(seenKey, String(unresolvedTotal))
        } catch {
          // Storage can be unavailable (private mode); the toast still works.
        }
      }, [seenKey, unresolvedTotal])
      /**
       * Notice a batch of new unresolved comments.
       *
       * The first paint only seeds the baseline, so installing the plugin on
       * a busy review does not open with an alarm. Afterwards any increase
       * becomes a quiet toast; a decrease (comments resolved elsewhere) just
       * moves the baseline down so the next batch is still noticed.
       */
      useEffect(() => {
        if (firstRun || reminder !== undefined) return
        let stored
        try {
          const raw = window.localStorage.getItem(seenKey)
          const value = raw === null ? NaN : Number(raw)
          stored = Number.isFinite(value) ? value : undefined
        } catch {
          stored = undefined
        }
        if (stored === undefined) {
          try { window.localStorage.setItem(seenKey, String(unresolvedTotal)) } catch { /* ignore */ }
          return
        }
        if (unresolvedTotal > stored) setReminder({ count: unresolvedTotal - stored })
        else if (unresolvedTotal < stored) {
          try { window.localStorage.setItem(seenKey, String(unresolvedTotal)) } catch { /* ignore */ }
        }
      }, [firstRun, reminder, seenKey, unresolvedTotal])
      // A reminder must not nag: it folds itself away after twenty seconds.
      useEffect(() => {
        if (reminder === undefined) return undefined
        const timer = setTimeout(dismissReminder, 20000)
        return () => clearTimeout(timer)
      }, [dismissReminder, reminder])

      return h(
        'div',
        { style: { color: T.text, display: 'flex', flexDirection: 'column', fontFamily: 'inherit', height: '100%', minHeight: 0 } },
        h(
          'div',
          { style: { alignItems: 'center', borderBottom: `1px solid ${T.borderSoft}`, display: 'flex', gap: '6px', padding: '8px 10px' } },
          h('span', { style: { color: T.text, flex: '1 1 auto', fontSize: '12px', fontWeight: 600 } }, t('header.title')),
          busy ? h('span', { style: { color: T.textMuted, fontSize: '11px' } }, t('busy')) : null,
          h('button', { style: buttonStyle, onClick: () => void refresh({ fresh: true }), disabled: busy }, t('header.refresh')),
          h('button', {
            style: showSettings ? primaryButtonStyle : buttonStyle,
            onClick: () => setShowSettings((current) => !current),
          }, t('header.settings')),
        ),
        firstRun && !showSettings
          ? h(SetupGuide, {
            busy,
            t,
            onSave: (form) => {
              setShowSettings(false)
              void verifySettings(form)
            },
          })
          : h(ConnectionBar, {
            settings,
            count: changes.length,
            t,
            onConfigure: () => setShowSettings(true),
          }),
        showSettings
          ? h(SettingsForm, {
            settings,
            passwordConfigured,
            busy,
            t,
            onSave: (form) => void saveSettings(form),
            onVerify: (form) => void verifySettings(form),
            onClear: () => void clearPassword(),
          })
          : null,
        h(
          'div',
          { style: { alignItems: 'center', borderBottom: `1px solid ${T.borderSoft}`, display: 'flex', gap: '2px', padding: '6px 10px' } },
          ['changes', 'local', 'worktrees'].map((id) => h('button', {
            key: id,
            style: {
              ...buttonStyle,
              background: view === id ? T.accentSoft : 'transparent',
              borderColor: view === id ? T.accent : 'transparent',
              color: view === id ? T.text : T.textMuted,
            },
            onClick: () => setView(id),
          }, t(`view.${id}`))),
          h('span', { style: { flex: '1 1 auto' } }),
          h('button', {
            style: { ...buttonStyle, padding: '2px 6px' },
            title: t('view.float.hint'),
            onClick: floatPanel,
          }, t('view.float')),
        ),
        notice === undefined
          ? null
          : h('div', {
            style: {
              background: T.layer1,
              borderBottom: `1px solid ${T.borderSoft}`,
              color: T.textSoft,
              fontSize: '11px',
              padding: '6px 10px',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            },
          }, notice),
        h(
          'div',
          { style: { flex: '1 1 auto', minHeight: 0, overflow: 'auto' } },
          view !== 'changes'
            ? null
            : h(
              'div',
              null,
              firstRun ? null : h(MyChanges, {
                groups: mine.groups ?? [],
                error: mine.error,
                busy,
                trackedNumbers,
                onTrack: (number) => void trackNumber(number),
                t,
              }),
              h(
                'div',
                { style: { display: 'flex', gap: '6px', padding: '8px 10px' } },
                h('select', {
                  value: scope,
                  onChange: (event) => {
                    setScope(event.target.value)
                    setSearchResults(undefined)
                    setSearchQuery(undefined)
                  },
                  title: t('search.scope.hint'),
                  style: { ...inputStyle, flex: '0 0 auto', width: 'auto' },
                }, ['mine', 'all', 'query'].map((id) => h('option', { key: id, value: id }, t('search.scope.' + id)))),
                h('input', {
                  value: trackInput,
                  onChange: (event) => {
                    setTrackInput(event.target.value)
                    setSearchResults(undefined)
                  },
                  onKeyDown: (event) => {
                    if (event.key !== 'Enter') return
                    if (scope === 'query') void search()
                    else void track()
                  },
                  placeholder: scope === 'query' ? t('search.query.placeholder') : t('track.placeholder'),
                  style: { ...inputStyle, flex: '1 1 auto', minWidth: 0, width: 'auto' },
                  spellCheck: false,
                }),
                h('button', { style: primaryButtonStyle, disabled: busy, onClick: () => void track() }, t('track.button')),
                // Search is the secondary action on the same box — one input,
                // one obvious button, and the other action reads as a link so
                // the two are not mistaken for the same thing.
                h('button', {
                  style: {
                    background: 'transparent',
                    border: 'none',
                    color: T.accent,
                    cursor: 'pointer',
                    flex: '0 0 auto',
                    fontFamily: 'inherit',
                    fontSize: '11px',
                    padding: '4px 2px',
                    textDecoration: 'underline',
                  },
                  disabled: busy,
                  onClick: () => void search(),
                }, t('search.button')),
              ),
              searchResults === undefined
                ? null
                : h(
                  'div',
                  { style: { borderBottom: `1px solid ${T.borderSoft}`, padding: '0 10px 10px' } },
                  h('div', { style: { color: T.textMuted, fontSize: '11px', margin: '2px 0 6px' } },
                    format(t('search.result'), { n: searchResults.changes.length }),
                    searchQuery === undefined ? '' : ' · ' + format(t('search.effective'), { query: searchQuery })),
                  searchResults.changes.length === 0
                    ? h('div', { style: { color: T.textMuted, fontSize: '11px' } }, t('search.empty'))
                    : searchResults.changes.map((row) => h(
                      'div',
                      {
                        key: String(row.number),
                        style: { alignItems: 'center', display: 'flex', gap: '6px', padding: '3px 0' },
                      },
                      h('span', { style: { color: T.accent, fontSize: '11px', minWidth: '52px' } }, `#${row.number}`),
                      h('span', {
                        style: { flex: '1 1 auto', fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      }, row.subject),
                      h('span', { style: { color: T.textMuted, fontSize: '11px' } }, row.status),
                      h('button', {
                        style: buttonStyle,
                        disabled: busy,
                        onClick: () => void trackNumber(row.number),
                      }, t('search.track')),
                    )),
                ),
              changes.length === 0
                ? h(
                  'div',
                  { style: { color: T.textMuted, fontSize: '11px', padding: '10px' } },
                  h('div', null, t('empty.changes')),
                  h('div', { style: { marginTop: '4px' } }, t('empty.hint')),
                )
                : changes.map((change) => h(ChangeRow, {
                  key: change.key,
                  change,
                  expanded: expanded === change.key,
                  detail: details[change.key],
                  diff: diffs[change.key],
                  busy,
                  selection: selection[change.key] ?? new Set(),
                  handedOff,
                  botAuthors,
                  canResolve: settings.canResolve === true,
                  t,
                  onToggleExpand: (key) => void toggleExpand(key),
                  onToggleComment: toggleComment,
                  onSelectAll: selectAll,
                  onSelectNone: selectNone,
                  onSelectAi: selectAi,
                  onQuickSelect: (key) => void quickSelect(key),
                  onHandoff: (key) => void handoff(key),
                  onResolve: (key) => void resolve(key),
                  onReply: reply,
                  onReplyComment: replyComment,
                  onDiff: (key) => void loadDiff(key),
                  onRefresh: () => void refresh({ fresh: true }),
                  onAskConfirm: askConfirm,
                })),
            ),
          view === 'local' ? h(LocalChanges, { local, t }) : null,
          view === 'worktrees' ? h(Worktrees, { worktrees, t, onRemove: (path) => void removeWorktree(path) }) : null,
        ),
        reminder === undefined
          ? null
          : h(
            'div',
            {
              style: {
                alignItems: 'center',
                background: T.layer1,
                border: '1px solid ' + T.warn,
                borderRadius: '8px',
                bottom: '16px',
                boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
                display: 'flex',
                gap: '8px',
                maxWidth: '340px',
                padding: '8px 10px',
                position: 'fixed',
                right: '16px',
                zIndex: 1200,
              },
            },
            h('span', { style: { color: T.text, flex: '1 1 auto', fontSize: '11px', lineHeight: '16px' } }, format(t('reminder.title'), { n: reminder.count })),
            h('button', {
              style: { ...buttonStyle, borderColor: T.warn, color: T.warn },
              onClick: () => {
                dismissReminder()
                setView('changes')
              },
            }, t('reminder.view')),
            h('button', { style: { ...buttonStyle, padding: '1px 5px' }, title: t('reminder.dismiss'), onClick: dismissReminder }, '×'),
          ),
        confirmAsk === undefined
          ? null
          : h(ConfirmDialog, {
            title: confirmAsk.kind === 'worktree' ? t('confirm.worktree.title') : t('confirm.untrack.title'),
            body: format(
              confirmAsk.kind === 'worktree' ? t('confirm.worktree.body') : t('confirm.untrack.body'),
              { n: confirmAsk.number },
            ),
            busy,
            t,
            onCancel: () => setConfirmAsk(undefined),
            onConfirm: () => void runConfirm(),
          }),
      )
    }

    /**
     * Open the review panel, or hide it when it is already the one showing.
     * The column refuses to open a tab while no Session surface is mounted, and
     * it throws rather than staying silent, so the failure is swallowed here: a
     * header click must never take the conversation down with it.
     * @param ctx - client plugin context.
     * @param sessionId - the Session the header belongs to.
     * @returns whether the column acted, so the button can keep its pressed
     *   state honest when there was no surface to open into.
     */
    function togglePanel(ctx, sessionId) {
      const right = ctx.sidebarRight
      if (right === undefined) return false
      try {
        const opened = right.tabsIn(sessionId)
        const mine = opened.find((tab) => tab.kind === TAB_KIND)
        if (mine !== undefined && right.isExpanded()) {
          right.hide(mine.id)
          return true
        }
        // `openTab` reads the column's on-screen Session and throws when there
        // is none; the per-Session form no-ops in that case, so a header click
        // on a Session that has not adopted yet cannot raise.
        if (typeof right.openTabIn === 'function') right.openTabIn(sessionId, TAB_KIND)
        else right.openTab(TAB_KIND)
        return true
      } catch {
        // No mounted Session surface yet: the header is showing for a Session
        // that has not finished adopting, so there is nothing to open into.
        return false
      }
    }

    /**
     * The Session header entry: one button that reveals the review panel.
     * @param props - `sessionId` from the slot plus the bound translator.
     * @returns the button.
     */
    function HeaderButton(props) {
      const { sessionId, ctx, t } = props
      const [pressed, setPressed] = useState(false)

      // Read the column once on mount so a panel that is already open does not
      // show as closed. There is no subscription to the column's own layout,
      // and a timer to fake one would cost a wakeup a second in every session.
      useEffect(() => {
        const right = ctx.sidebarRight
        if (right === undefined) return undefined
        try {
          setPressed(right.tabsIn(sessionId).some((tab) => tab.kind === TAB_KIND) && right.isExpanded())
        } catch {
          setPressed(false)
        }
        return undefined
      }, [ctx, sessionId])

      // Sized for the title-adjacent cluster, which clips and fades its
      // trailing entries in a narrow window: an inline icon plus a short label
      // keeps the hit target at roughly one tab's width, and the full name
      // stays in the tooltip. The icon is inline SVG rather than an icon font
      // because the shell ships no icon set a plugin may rely on.
      const stroke = pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)'
      return h('button', {
        type: 'button',
        title: t('header.open.hint'),
        'aria-label': t('header.open'),
        'aria-pressed': pressed,
        style: {
          alignItems: 'center',
          background: pressed ? 'var(--dsw-alias-interactive-bg-hover-accent)' : 'transparent',
          border: `1px solid ${pressed ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)'}`,
          borderRadius: '6px',
          color: pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
          cursor: 'pointer',
          display: 'inline-flex',
          flex: 'none',
          fontFamily: 'inherit',
          fontSize: '11px',
          fontWeight: 600,
          gap: '4px',
          lineHeight: '18px',
          padding: '0 7px',
          whiteSpace: 'nowrap',
        },
        onClick: () => {
          if (togglePanel(ctx, sessionId)) setPressed((was) => !was)
        },
      },
        h('svg', {
          'aria-hidden': 'true',
          fill: 'none',
          height: '12',
          stroke,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          strokeWidth: '1.6',
          viewBox: '0 0 16 16',
          width: '12',
        },
          // Two overlapping panes: the left one is the change, the right one is
          // the review it is checked against.
          h('rect', { height: '10', rx: '1.5', width: '7', x: '1.5', y: '3' }),
          h('rect', { height: '10', rx: '1.5', width: '7', x: '7.5', y: '3' }),
        ),
        t('header.open.short'),
      )
    }

    /**
     * Register the locale, the sidebar tab type and its body.
     * @param ctx - client plugin context.
     */
    function apply(ctx) {
      const locale = ctx.locale
      // Registered inside an effect: the service refuses a second registration
      // of the same namespace and locale (`locale namespace "…" already has
      // locale "zh"`), so the disposer has to run before a reload can register
      // again. Registering bare leaked it on every hot reload, and the panel
      // then failed to load at all on the second install.
      ctx.effect(() => locale.register(NS, DICTIONARIES), 'dsh-gerrit-review: locale namespace')
      const t = locale.bind(NS)

      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        title: () => t('tab.title'),
        guide: [{ id: 'review', order: 15, title: () => t('guide.title'), description: () => t('guide.description') }],
      }), 'dsh-gerrit-review: sidebar tab type')

      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
        { name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS },
        (slotProps) => h(Panel, { ...slotProps, ctx, t }),
      ))

      ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
        { name: 'sidebar.right.pane.tab.title', key: TAB_ID, locale: NS },
        () => h('span', { style: { fontSize: '12px' } }, t('tab.title')),
      ))

      // The panel body only exists inside a tab, and a registered tab type is
      // not an open tab: without an opener the panel is unreachable until the
      // user finds it on the guide page.
      //
      // The seat is `header.actions`, the title-adjacent cluster, not the
      // right-aligned `utilities` strip: the review panel is the point of the
      // plugin, so it belongs next to the Session title where the eye lands,
      // not in the far corner beside the overflow menu. `order: 50` places it
      // after the agent-preset label (-10) and the session-manager actions
      // (0), i.e. at the trailing end of that cluster.
      //
      // The trade-off is real: that cluster sits in a container with
      // `overflow: clip` and a left-facing fade mask, so a narrow window clips
      // and fades its trailing entries before the utilities strip would be
      // touched. The button is therefore kept to a compact icon + two-character
      // label so it survives the narrowest usable width.
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register(
        { name: 'conversation.session.header.actions', id: 'gerrit-review', order: 50, locale: NS },
        (slotProps) => h(HeaderButton, { ...slotProps, ctx, t }),
      ))
    }

    return {
      // `connection` is not needed: the panel talks to the Host over the plain
      // HTTP route, so it never reads the Connection service.
      // `conversation` is deliberately absent: it is reached with `ctx.get`,
      // which skips the inject check, so the panel still mounts (and reports a
      // failed handoff) instead of the whole tab waiting on that service.
      // `sidebarRight` is the column itself, needed by the header button that
      // opens the tab; `conversation` stays out for the reason above.
      inject: ['locale', 'sessions', 'sidebarRight', 'sidebarRightTabs', 'slots'],
      apply,
    }
  },
})
