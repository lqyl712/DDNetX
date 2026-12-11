import { IPC, type DdnetxApi } from '@shared/contracts'

type ApiNamespace = Exclude<keyof DdnetxApi, 'events'>

/** IPC 键与 DdnetxApi 方法名不完全遵循命名推导的例外项。 */
interface ChannelKeyOverrides {
  'watchlist.importFromConfig': 'watchlistImportConfig'
}

type InvokeChannelKeyOf<Namespace extends string, Method extends string> = Method extends string
  ? `${Namespace}.${Method}` extends keyof ChannelKeyOverrides
    ? ChannelKeyOverrides[`${Namespace}.${Method}`]
    : `${Namespace}${Capitalize<Method>}`
  : never

/** 由 DdnetxApi 各命名空间的方法名推导出的 invoke 通道键。 */
type InvokeChannelKey = {
  [Namespace in ApiNamespace]: InvokeChannelKeyOf<
    Namespace & string,
    keyof DdnetxApi[Namespace] & string
  >
}[ApiNamespace]

/** 由 DdnetxApi.events 的方法名（onXxx）推导出的事件通道键。 */
type EventChannelKey = {
  [Method in keyof DdnetxApi['events'] & string]: `event${Method extends `on${infer Name}` ? Name : Method}`
}[keyof DdnetxApi['events'] & string]

type IpcInvokeChannelKey = Exclude<keyof typeof IPC, `event${string}`>
type IpcEventChannelKey = Extract<keyof typeof IPC, `event${string}`>

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

// 编译期契约校验：IPC 常量的键必须与 DdnetxApi 的方法一一对应。
const invokeContract: AssertEqual<IpcInvokeChannelKey, InvokeChannelKey> = true
const eventContract: AssertEqual<IpcEventChannelKey, EventChannelKey> = true
void invokeContract
void eventContract

/** 需要注册的 invoke 通道（排除 event: 前缀的事件通道）。 */
export const INVOKE_CHANNELS: readonly string[] = Object.values(IPC).filter(
  (channel) => !channel.startsWith('event:')
)

/** 校验实际注册的通道集合与 IPC 契约完全一致。 */
export function assertIpcContract(registered: readonly string[]): void {
  const expected = new Set<string>(INVOKE_CHANNELS)
  const actual = new Set<string>(registered)
  const missing = [...expected].filter((channel) => !actual.has(channel))
  const unexpected = [...actual].filter((channel) => !expected.has(channel))
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(`IPC 契约不一致：缺少 [${missing.join(', ')}]，多余 [${unexpected.join(', ')}]`)
  }
}
