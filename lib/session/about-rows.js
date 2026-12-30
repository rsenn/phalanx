/**
 * aboutRows: the key/value rows of the banner and `/about`.
 *
 * ```js
 * aboutRows({ opts, commit, endpoint, gateway, remote: true, root, logPath, modeInfo, file: s => s });
 * // [['version', 'qjs-lws abc123'], ['model', 'openai/x'], ...]  (a null value is shown as a missing row)
 * ```
 *
 *   object    opts      provider, label, model, mode, name, failsafe
 *   string    commit    build id, or ''
 *   string    endpoint  host the requests go to
 *   object    gateway   { enabled, isBridge, tokenSource } or null
 *   boolean   remote    the control socket is on
 *   string    root, logPath   already shortened for display
 *   object    modeInfo  mode name -> one line
 *   function  file      colours a path
 *
 *   returns  [[key, value|null]]
 */
export function aboutRows({ opts, commit, endpoint, gateway, remote, root, logPath, modeInfo, file }) {
  const provider = opts.label ?? opts.provider;
  return [
    ['version', commit ? `qjs-lws ${commit}` : null],
    ['model', opts.model.startsWith(`${provider}/`) ? opts.model : `${provider}/${opts.model}`],
    ['endpoint', endpoint],
    ['gateway', gateway?.enabled ? `${gateway.isBridge ? 'chat-bridge' : 'freellmapi'}${gateway.tokenSource ? `, dashboard via ${gateway.tokenSource}` : ''}` : null],
    ['mode', `${opts.mode} - ${modeInfo[opts.mode]}`],
    ['root', file(root)],
    ['session', `${opts.name ?? opts.model}${remote ? ' (remote control on)' : ''}`],
    ['log', file(logPath)],
    ['failsafe', opts.failsafe ? 'no system prompt, project scan or tools' : null],
  ];
}
