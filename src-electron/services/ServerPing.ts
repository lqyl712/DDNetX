import dgram from 'node:dgram'
import { lookup } from 'node:dns/promises'
import type { PingOutcome, ServerPingResult } from '@shared/contracts'
import { Logger } from '../utils/logger'

/** 单次探测超时（毫秒），超时视为不可达。 */
const PROBE_TIMEOUT_MS = 1500
/** 每批发送量，避免一次性灌满本机 UDP 发送缓冲。 */
const SEND_BATCH_SIZE = 64
/** 两批之间的间隔（毫秒）。 */
const SEND_BATCH_INTERVAL_MS = 15
/** 命中缓存的有效期（毫秒）。 */
const CACHE_TTL_MS = 30_000
/** 缓存条目上限，超出后清理过期项。 */
const CACHE_LIMIT = 4000

/**
 * 响应垫片长度：扩展回包前 10 字节是 0xff，第 11-14 字节为 ASCII "iext"。
 * 见 docs/architecture/baseline/E2-PROBE.md（实测抓包：0xff x10 + "iext256"）。
 */
const EXTENDED_RESPONSE_PADDING = 10
const EXTENDED_RESPONSE_MAGIC = Buffer.from('iext', 'ascii')
/** 最小合法回包长度：10 字节 padding + 4 字节 "iext" + token。 */
const MIN_RESPONSE_BYTES = EXTENDED_RESPONSE_PADDING + EXTENDED_RESPONSE_MAGIC.length + 1

/** 扩展请求的额外 token（16-bit BE，非零）。 */
const EXTENDED_EXTRA_TOKEN = 0x0001

/**
 * vanilla 信息请求：`0xffffffff` + ASCII "gie3" + 1 字节 token。
 *
 * @deprecated 对当前 DDNet 服务器无效。E2-PROBE.md 实测：vanilla 包 0/20 无任何回包，
 * 服务器只接受带 `xe` magic 的扩展请求。仅为协议对照与回归测试保留，不再用于探测。
 */
export const VANILLA_REQUEST = Buffer.concat([
  Buffer.from([0xff, 0xff, 0xff, 0xff]),
  Buffer.from('gie3', 'ascii'),
  Buffer.from([0x00])
])

/**
 * 构造扩展（extended）服务器信息请求，共 15 字节：
 *
 * | 偏移 | 长度 | 内容 |
 * | --- | --- | --- |
 * | 0 | 2 | magic "xe" |
 * | 2 | 2 | extra_token（16-bit BE，非零） |
 * | 4 | 2 | reserved，必须 0x0000 |
 * | 6 | 4 | 0xff padding |
 * | 10 | 4 | "gie3"（vanilla_request） |
 * | 14 | 1 | token（任意字节） |
 *
 * 依据 docs/architecture/baseline/E2-PROBE.md：改用扩展包后 50 台抽样成功率
 * 36/49 = 73.5%，RTT P50 291ms，响应平均 357 字节；而 vanilla 包 0/20 全超时。
 * 因此原 SERVER_INFO_REQUEST 是「延迟列整列空」的直接原因。
 */
export function buildServerInfoRequest(token: number, extraToken = EXTENDED_EXTRA_TOKEN): Buffer {
  const tokenByte = Math.trunc(token) & 0xff
  const extra = Math.trunc(extraToken) & 0xffff
  return Buffer.concat([
    Buffer.from('xe', 'ascii'),
    Buffer.from([(extra >> 8) & 0xff, extra & 0xff]),
    Buffer.from([0x00, 0x00]),
    Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from('gie3', 'ascii'),
    Buffer.from([tokenByte])
  ])
}

/**
 * 扩展服务器信息请求（固定 token = 0x00）。
 *
 * 只关心是否有回包（用于测量 RTT），不解析响应内容，因此 token 固定即可；
 * 需要变体时用 {@link buildServerInfoRequest}。
 */
export const EXTENDED_REQUEST: Buffer = buildServerInfoRequest(0x00)

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/

/**
 * 判断 UDP 回包是否为 DDNet 扩展信息响应（严格版）。
 *
 * 扩展响应结构：10 字节 0xff padding，随后 4 字节 ASCII "iext"，再是 token 与内容。
 * 只做长度 + 魔数校验，不解析字段。
 *
 * 注意：RTT 路径不依赖它 —— 按 E2-PROBE.md 的结论，只要收到回包就算服务器活着，
 * 因此收到路径仅按长度放行；本函数用于协议一致性验证与 M2 的响应类型区分。
 */
export function isExtendedResponse(message: Buffer): boolean {
  if (message.length < MIN_RESPONSE_BYTES) {
    return false
  }
  for (let index = 0; index < EXTENDED_RESPONSE_PADDING; index += 1) {
    if (message[index] !== 0xff) {
      return false
    }
  }
  return message.subarray(EXTENDED_RESPONSE_PADDING, EXTENDED_RESPONSE_PADDING + 4).equals(
    EXTENDED_RESPONSE_MAGIC
  )
}

export interface PingTarget {
  address: string
  host: string
  port: number
}

interface ResolvedTarget {
  target: PingTarget
  ip: string
}

interface PendingProbe {
  key: string
  target: PingTarget
  ip: string
  port: number
  sentAt: number
}

/** 解析 `host:port`，兼容残留的 `tw-0.6+udp://` 前缀。 */
export function parsePingTarget(address: string): PingTarget | null {
  const trimmed = address.trim()
  if (!trimmed) {
    return null
  }
  const withoutProtocol = trimmed.replace(/^[a-z][a-z0-9.+-]*:\/\//i, '')
  const separator = withoutProtocol.lastIndexOf(':')
  if (separator <= 0 || separator === withoutProtocol.length - 1) {
    return null
  }
  const host = withoutProtocol.slice(0, separator)
  const port = Number(withoutProtocol.slice(separator + 1))
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null
  }
  return { address: trimmed, host, port }
}

/**
 * 通过 UDP 探测服务器延迟。
 *
 * 设计要点：单次调用共用一个 socket，按「来源 IP:端口」匹配回包；
 * 结果带 TTL 缓存，重复请求不会重复发包；不可达的服务器返回 `ping: null`
 * （调用方据此降级展示，而不是整体失败）。
 */
export class ServerPingService {
  private readonly logger = new Logger('ServerPingService')
  private readonly cache = new Map<string, { ping: number | null; outcome: PingOutcome; at: number }>()

  async ping(addresses: string[]): Promise<ServerPingResult[]> {
    const targets: PingTarget[] = []
    const seen = new Set<string>()
    for (const raw of addresses) {
      const target = parsePingTarget(raw)
      if (!target || seen.has(target.address)) {
        continue
      }
      seen.add(target.address)
      targets.push(target)
    }
    if (targets.length === 0) {
      return []
    }

    const now = Date.now()
    const results = new Map<string, { ping: number | null; outcome: PingOutcome }>()
    const stale: PingTarget[] = []
    for (const target of targets) {
      const cached = this.cache.get(target.address)
      if (cached && now - cached.at < CACHE_TTL_MS) {
        results.set(target.address, { ping: cached.ping, outcome: cached.outcome })
      } else {
        stale.push(target)
      }
    }

    if (stale.length > 0) {
      const probed = await this.probe(stale)
      const at = Date.now()
      for (const [address, value] of probed) {
        results.set(address, value)
        this.cache.set(address, { ping: value.ping, outcome: value.outcome, at })
      }
      this.pruneCache(at)
    }

    return targets.map((target) => {
      const value = results.get(target.address)
      return {
        address: target.address,
        ping: value?.ping ?? null,
        outcome: value?.outcome ?? 'timeout'
      }
    })
  }

  /** 清空缓存（数据源切换或手动刷新时使用）。 */
  clearCache(): void {
    this.cache.clear()
  }

  private pruneCache(now: number): void {
    if (this.cache.size <= CACHE_LIMIT) {
      return
    }
    for (const [address, entry] of this.cache) {
      if (now - entry.at >= CACHE_TTL_MS) {
        this.cache.delete(address)
      }
    }
  }

  private async probe(targets: PingTarget[]): Promise<Map<string, { ping: number | null; outcome: PingOutcome }>> {
    const results = new Map<string, { ping: number | null; outcome: PingOutcome }>()
    const resolved = await this.resolve(targets, results)
    if (resolved.length === 0) {
      return results
    }

    const socket = dgram.createSocket('udp4')
    const pending = new Map<string, PendingProbe>()
    const byIp = new Map<string, string[]>()
    for (const item of resolved) {
      const key = `${item.ip}:${item.target.port}`
      pending.set(key, { key, target: item.target, ip: item.ip, port: item.target.port, sentAt: 0 })
      const list = byIp.get(item.ip)
      if (list) {
        list.push(key)
      } else {
        byIp.set(item.ip, [key])
      }
    }

    await new Promise<void>((resolve) => {
      let finished = false

      const finish = (): void => {
        if (finished) {
          return
        }
        finished = true
        socket.removeAllListeners()
        try {
          socket.close()
        } catch {
          // socket 已关闭，忽略。
        }
        for (const entry of pending.values()) {
          if (!results.has(entry.target.address)) {
            // 未收到任何合法回包：Windows 上 ICMP 不浮现，绝大多数情况都是超时。
            results.set(entry.target.address, { ping: null, outcome: 'timeout' })
          }
        }
        pending.clear()
        resolve()
      }

      // 单个服务器不可达可能让 UDP socket 抛出 ICMP 相关错误（如 ECONNRESET），
      // 此时不能终止整批探测，只记录并等待超时收敛。
      socket.on('error', (error) => {
        this.logger.debug('UDP 探测出现错误', error)
      })

      socket.on('message', (message, rinfo) => {
        // 回包校验：保持原有 RTT 语义 —— 只看「服务器有没有回话」，不解析内容。
        // 任何 >= 15 字节的 UDP 回包即算活着（15 = 10 字节 0xff padding + "iext" + token）。
        // 更严格的协议一致性判定由导出的 isExtendedResponse 提供，留给 M2 区分响应类型。
        if (message.length < MIN_RESPONSE_BYTES) {
          // 收到了回包但长度不足 15 字节：服务器活着，但回的不是扩展 server info。
          // 记成 protocol-mismatch 而不是静默丢弃，UI 才能区分「服务器不回」和「协议不符」。
          const exactKey = `${rinfo.address}:${rinfo.port}`
          const fallback = byIp.get(rinfo.address) ?? []
          const mismatchKey = pending.has(exactKey)
            ? exactKey
            : fallback.length === 1 && pending.has(fallback[0])
              ? fallback[0]
              : undefined
          if (mismatchKey) {
            const entry = pending.get(mismatchKey)
            if (entry) {
              results.set(entry.target.address, { ping: null, outcome: 'protocol-mismatch' })
              pending.delete(mismatchKey)
              if (pending.size === 0) {
                finish()
              }
            }
          }
          return
        }
        const exact = `${rinfo.address}:${rinfo.port}`
        const candidates = byIp.get(rinfo.address) ?? []
        // 优先按「来源 IP:端口」精确匹配；端口不同时（少数服务器回包源端口与监听端口
        // 不一致）退化为按 IP 匹配，且仅在该 IP 只对应一台待探测服务器时启用，
        // 避免把同一主机上另一个端口延迟记到错误的服务器上。
        const key = pending.has(exact)
          ? exact
          : candidates.length === 1 && pending.has(candidates[0])
            ? candidates[0]
            : undefined
        if (!key) {
          return
        }
        const entry = pending.get(key)
        if (!entry || entry.sentAt === 0) {
          return
        }
        const elapsed = performance.now() - entry.sentAt
        results.set(entry.target.address, { ping: Math.max(1, Math.round(elapsed)), outcome: 'ok' })
        pending.delete(key)
        if (pending.size === 0) {
          finish()
        }
      })

      // 提前收敛时定时器仍会触发，但 finish 由 finished 兜底变为空操作；
      // unref 保证它不会拖住事件循环。
      const timer = setTimeout(finish, PROBE_TIMEOUT_MS)
      timer.unref?.()
      void this.send(socket, pending).catch(() => undefined)
    })

    return results
  }

  private async send(socket: dgram.Socket, pending: Map<string, PendingProbe>): Promise<void> {
    const entries = [...pending.values()]
    for (let index = 0; index < entries.length; index += SEND_BATCH_SIZE) {
      if (pending.size === 0) {
        return
      }
      for (const entry of entries.slice(index, index + SEND_BATCH_SIZE)) {
        if (!pending.has(entry.key)) {
          continue
        }
        entry.sentAt = performance.now()
        // 回包归属靠「来源 IP:端口」匹配，与 token 无关；因此直接复用与 E2-PROBE
        // 实测完全一致的 15 字节报文，避免再引入未经验证的字节差异。
        socket.send(EXTENDED_REQUEST, entry.port, entry.ip, (error) => {
          if (error) {
            this.logger.debug('发送探测包失败', entry.target.address, error.message)
          }
        })
      }
      if (index + SEND_BATCH_SIZE < entries.length) {
        await new Promise((resolve) => setTimeout(resolve, SEND_BATCH_INTERVAL_MS))
      }
    }
  }

  private async resolve(targets: PingTarget[], results: Map<string, { ping: number | null; outcome: PingOutcome }>): Promise<ResolvedTarget[]> {
    const resolved: ResolvedTarget[] = []
    await Promise.all(
      targets.map(async (target) => {
        if (IPV4_PATTERN.test(target.host)) {
          resolved.push({ target, ip: target.host })
          return
        }
        try {
          const result = await lookup(target.host, { family: 4 })
          resolved.push({ target, ip: result.address })
        } catch (error) {
          this.logger.debug('解析服务器主机名失败', target.host, error)
          // DNS 失败是一种独立的失败原因，与「服务器不回」不同：本机 DNS/网络有问题。
          results.set(target.address, { ping: null, outcome: 'dns-failed' })
        }
      })
    )
    return resolved
  }
}