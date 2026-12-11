import { describe, expect, it } from 'vitest'
import { IPC } from '@shared/contracts'
import { INVOKE_CHANNELS, assertIpcContract } from '../../src-electron/utils/ipcContract'

function sorted(values: Iterable<string>): string[] {
  return [...values].sort()
}

const ipcValues = Object.values(IPC)
const expectedInvoke = sorted(ipcValues.filter((channel) => !channel.startsWith('event:')))

// IPC 常量键与 DdnetxApi 方法集合的一致性由 ipcContract.ts 内的编译期
// AssertEqual 断言（invokeContract / eventContract）保证：接口类型无法在
// 运行期反射，故此处只对运行期可见的通道集合做校验。
describe('IPC 契约守卫', () => {
  it('INVOKE_CHANNELS 与 IPC 常量的 invoke 通道集合一致', () => {
    expect(expectedInvoke.length).toBeGreaterThan(0)
    expect(sorted(INVOKE_CHANNELS)).toEqual(expectedInvoke)
  })

  it('IPC 通道值唯一且符合 namespace:action 格式', () => {
    expect(new Set(ipcValues).size).toBe(ipcValues.length)

    for (const value of ipcValues) {
      expect(value).toMatch(/^[a-z][a-z-]*:[a-z][a-z-]*$/)
    }
  })

  it('assertIpcContract 接受完整集合，并对缺失/多余通道抛错', () => {
    expect(() => assertIpcContract(INVOKE_CHANNELS)).not.toThrow()
    expect(() => assertIpcContract(INVOKE_CHANNELS.slice(1))).toThrow(/缺少/)
    expect(() => assertIpcContract([...INVOKE_CHANNELS, 'ghost:channel'])).toThrow(/多余/)
  })
})
