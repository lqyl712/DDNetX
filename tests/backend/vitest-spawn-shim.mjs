/**
 * 测试环境兜底 shim（不是产品代码，也不会被任何测试 import）。
 *
 * 背景：DSH 沙箱禁止子进程（spawn 返回 EPERM）。
 * vite 在加载 vitest.config.ts 时会调用 `exec('net use')` 探测网络盘，
 * 同步抛出的 EPERM 会直接打断配置加载；vitest 的 forks 池也需要进程。
 *
 * 用法（仅在本机沙箱受限时）：
 *   NODE_OPTIONS="--import ./tests/backend/vitest-spawn-shim.mjs" \
 *     node ./node_modules/vitest/vitest.mjs run --pool=threads tests/backend/...
 *
 * 正常环境直接运行 npx vitest run 即可，不需要这个文件。
 */
import childProcess from 'node:child_process'

// 让所有子进程调用以 ENOTSUP 立即失败，使调用方走 error 分支而不是同步抛错。
const makeError = () => Object.assign(new Error('spawn is not permitted in this sandbox'), { code: 'ENOTSUP' })

function denySync() {
  return { pid: -1, output: [], stdout: null, stderr: null, status: null, signal: null, error: makeError() }
}

childProcess.exec = ((_cmd, _opts, cb) => {
  const callback = typeof _opts === 'function' ? _opts : cb
  if (typeof callback === 'function') setTimeout(() => callback(makeError(), '', ''), 0)
  return { on() { return this }, kill() {} }
})

childProcess.execFile = ((_file, _args, _opts, cb) => {
  const callback = typeof _opts === 'function' ? _opts : cb
  if (typeof callback === 'function') setTimeout(() => callback(makeError(), '', ''), 0)
  return { on() { return this }, kill() {} }
})

childProcess.spawn = (() => {
  const err = makeError()
  const stub = {
    pid: -1,
    stdout: null,
    stderr: null,
    stdin: null,
    on(event, handler) {
      if (event === 'error') setTimeout(() => handler(err), 0)
      return stub
    },
    once(event, handler) {
      if (event === 'error') setTimeout(() => handler(err), 0)
      return stub
    },
    kill() {},
    unref() {}
  }
  return () => stub
})

childProcess.spawnSync = denySync
childProcess.execSync = () => { throw makeError() }
childProcess.execFileSync = () => { throw makeError() }
