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
        'header.open.hint': '打开 Gerrit 评审面板',
        'view.changes': '变更',
        'view.local': '本地改动',
        'view.worktrees': '工作树',
        'empty.changes': '这个会话还没有跟踪任何变更。',
        'empty.hint': '粘贴 change 号或 Gerrit 链接来跟踪。',
        'empty.local': '工作区没有改动。',
        'track.placeholder': '粘贴 change 号、Gerrit 链接或 Change-Id',
        'track.button': '跟踪',
        'search.button': '搜索',
        'search.result': '搜到 {n} 条',
        'search.empty': '没有匹配的 change',
        'search.track': '跟踪',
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
        'header.open.hint': 'Open the Gerrit review panel',
        'view.changes': 'Changes',
        'view.local': 'Local changes',
        'view.worktrees': 'Worktrees',
        'empty.changes': 'No change is tracked in this session yet.',
        'empty.hint': 'Paste a change number or Gerrit link to track one.',
        'empty.local': 'The working tree is clean.',
        'track.placeholder': 'Paste a change number, Gerrit link or Change-Id',
        'track.button': 'Track',
        'search.button': 'Search',
        'search.result': '{n} found',
        'search.empty': 'No change matched',
        'search.track': 'Track',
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
     * One tracked change: the collapsed summary and the expanded review surface.
     * @param props - change snapshot, panel callbacks and translators.
     * @returns the row.
     */
    function ChangeRow(props) {
      const {
        change, expanded, detail, diff, busy, selection, handedOff, botAuthors, canResolve,
        onToggleExpand, onToggleComment, onSelectAll, onSelectNone, onSelectAi,
        onHandoff, onResolve, onReply, onDiff, onUntrack, onCreateWorktree, t,
      } = props
      const comments = detail?.comments ?? []
      const unresolved = comments.filter((comment) => comment.unresolved === true)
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
              ...change.votes.slice(0, 4).map((vote, index) => h(Chip, {
                key: `v${String(index)}`,
                tone: vote.value > 0 ? 'success' : 'danger',
              }, `${vote.label} ${vote.value > 0 ? '+' : ''}${String(vote.value)}`)),
              ...(change.checks ?? []).slice(0, 3).map((check, index) => h(Chip, {
                key: `c${String(index)}`,
                tone: check.state === 'success' ? 'success' : check.state === 'failure' ? 'danger' : check.state === 'pending' ? 'warn' : undefined,
              }, check.name)),
              change.unresolvedCount > 0
                ? h(Chip, { tone: 'warn' }, format(t('change.unresolved'), { n: change.unresolvedCount }))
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
              { style: { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' } },
              change.url === undefined ? null : h('a', {
                href: change.url,
                target: '_blank',
                rel: 'noreferrer noopener',
                style: { color: T.accent, fontSize: '11px', textDecoration: 'none' },
              }, t('change.open')),
              h('button', { style: buttonStyle, onClick: () => onDiff(change.key) }, diff === undefined ? t('change.diff') : t('change.diff.hide')),
              h('button', { style: buttonStyle, onClick: () => onCreateWorktree(change.key) }, t('change.worktree')),
              h('button', { style: buttonStyle, onClick: () => onUntrack(change.key) }, t('change.detach')),
              h('span', { style: { flex: '1 1 auto' } }),
              h('span', { style: { color: T.textMuted, fontSize: '11px' } }, format(t('footer.selected'), { n: selectedCount, total: unresolved.length })),
              h('button', { style: buttonStyle, onClick: () => onSelectAll(change.key) }, t('select.all')),
              h('button', { style: buttonStyle, onClick: () => onSelectNone(change.key) }, t('select.none')),
              h('button', { style: buttonStyle, onClick: () => onSelectAi(change.key, aiSet) }, t('select.ai')),
              h('button', {
                style: primaryButtonStyle,
                disabled: selectedCount === 0 || busy,
                onClick: () => onHandoff(change.key),
              }, t('footer.handoff')),
              /**
               * Resolve needs a stored password. Without one the button is
               * replaced by the deep link already offered above, so the panel
               * never presents an action that is certain to fail.
               */
              canResolve
                ? h('button', {
                  style: buttonStyle,
                  disabled: selectedCount === 0 || busy,
                  onClick: () => onResolve(change.key),
                }, t('footer.resolve'))
                : h('span', { style: { color: T.textMuted, fontSize: '11px' } }, t('footer.resolve.blocked')),
            ),
            diff === undefined ? null : h(DiffView, { text: diff.text, truncated: diff.truncated, totalLines: diff.totalLines, t }),
            comments.length === 0
              ? h('div', { style: { color: T.textMuted, fontSize: '11px', padding: '6px 0' } }, t('change.noComments'))
              : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                comments.map((comment) => {
                  const isAi = aiSet.has(comment.id)
                  const isHanded = handedOff.has(comment.id)
                  return h(
                    'div',
                    {
                      key: comment.id,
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
                      comment.unresolved
                        ? h('input', {
                          type: 'checkbox',
                          checked: selection.has(comment.id),
                          onChange: () => onToggleComment(change.key, comment.id),
                        })
                        : null,
                      h('span', { style: { color: T.textSoft, fontSize: '11px', ...ellipsis, maxWidth: '55%' } }, comment.file),
                      h('span', { style: { color: T.textMuted, fontSize: '11px' } }, comment.line === undefined ? t('comment.unknownLine') : `:${String(comment.line)}`),
                      h('span', { style: { color: T.textMuted, fontSize: '11px' } }, comment.author),
                      isAi ? h(Chip, { tone: 'warn' }, t('comment.ai')) : null,
                      comment.unresolved ? null : h(Chip, null, t('comment.resolved')),
                      isHanded ? h(Chip, { tone: 'success' }, '→') : null,
                    ),
                    h('div', { style: { color: T.text, fontSize: '12px', lineHeight: '18px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, comment.message),
                  )
                }),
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
      const [searchResults, setSearchResults] = useState(undefined)
      const mounted = useRef(true)
      useEffect(() => () => { mounted.current = false }, [])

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

      /** Repaint everything the current view shows. */
      const refresh = useCallback(async () => {
        setBusy(true)
        setNotice(undefined)
        try {
          const [nextSettings, credential] = await Promise.all([call('settings'), call('describe')])
          setSettings(nextSettings)
          setPasswordConfigured(credential.configured === true)
          if (view === 'changes') {
            const next = await call('overview', { sessionId, detail: true })
            setOverview(next)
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
          const result = await call('query', { query: trackInput })
          setSearchResults(result)
        } catch (error) {
          setSearchResults(undefined)
          setNotice(String(error.message))
        } finally {
          setBusy(false)
        }
      }, [call, trackInput])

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

      return h(
        'div',
        { style: { color: T.text, display: 'flex', flexDirection: 'column', fontFamily: 'inherit', height: '100%', minHeight: 0 } },
        h(
          'div',
          { style: { alignItems: 'center', borderBottom: `1px solid ${T.borderSoft}`, display: 'flex', gap: '6px', padding: '8px 10px' } },
          h('span', { style: { color: T.text, flex: '1 1 auto', fontSize: '12px', fontWeight: 600 } }, t('header.title')),
          busy ? h('span', { style: { color: T.textMuted, fontSize: '11px' } }, t('busy')) : null,
          h('button', { style: buttonStyle, onClick: () => void refresh(), disabled: busy }, t('header.refresh')),
          h('button', {
            style: showSettings ? primaryButtonStyle : buttonStyle,
            onClick: () => setShowSettings((current) => !current),
          }, t('header.settings')),
        ),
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
          { style: { borderBottom: `1px solid ${T.borderSoft}`, display: 'flex', gap: '2px', padding: '6px 10px' } },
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
              h(
                'div',
                { style: { display: 'flex', gap: '6px', padding: '8px 10px' } },
                h('input', {
                  value: trackInput,
                  onChange: (event) => {
                    setTrackInput(event.target.value)
                    setSearchResults(undefined)
                  },
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') void track()
                  },
                  placeholder: t('track.placeholder'),
                  style: inputStyle,
                  spellCheck: false,
                }),
                h('button', { style: primaryButtonStyle, disabled: busy, onClick: () => void track() }, t('track.button')),
                h('button', { style: buttonStyle, disabled: busy, onClick: () => void search() }, t('search.button')),
              ),
              searchResults === undefined
                ? null
                : h(
                  'div',
                  { style: { borderBottom: `1px solid ${T.borderSoft}`, padding: '0 10px 10px' } },
                  h('div', { style: { color: T.textMuted, fontSize: '11px', margin: '2px 0 6px' } }, format(t('search.result'), { n: searchResults.changes.length })),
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
                  onHandoff: (key) => void handoff(key),
                  onResolve: (key) => void resolve(key),
                  onReply: reply,
                  onDiff: (key) => void loadDiff(key),
                  onUntrack: (key) => void untrack(key),
                  onCreateWorktree: (key) => void createWorktree(key),
                })),
            ),
          view === 'local' ? h(LocalChanges, { local, t }) : null,
          view === 'worktrees' ? h(Worktrees, { worktrees, t, onRemove: (path) => void removeWorktree(path) }) : null,
        ),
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

      return h('button', {
        type: 'button',
        title: t('header.open.hint'),
        'aria-label': t('header.open'),
        'aria-pressed': pressed,
        style: {
          background: pressed ? 'var(--dsw-alias-interactive-bg-hover-accent)' : 'transparent',
          border: `1px solid ${pressed ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)'}`,
          borderRadius: '6px',
          color: pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
          cursor: 'pointer',
          fontFamily: 'inherit',
          fontSize: '11px',
          fontWeight: 600,
          lineHeight: '18px',
          padding: '0 8px',
          whiteSpace: 'nowrap',
        },
        onClick: () => {
          if (togglePanel(ctx, sessionId)) setPressed((was) => !was)
        },
      }, t('header.open'))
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
      // user finds it on the guide page. A Session header button puts it one
      // click away, left of the shipped schedule entry.
      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register(
        { name: 'conversation.session.header.utilities', id: 'gerrit-review', order: -8, locale: NS },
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
