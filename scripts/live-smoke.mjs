import { readFile } from 'node:fs/promises'
import process from 'node:process'

// 版本唯一真源为 package.json，此处动态读取，避免硬编码后与发版脱节
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const appVersion = pkg.version

const checks = [
  {
    name: 'DDNet Master Servers',
    url: 'https://master1.ddnet.org/ddnet/15/servers.json',
    validate: async (response) => {
      const body = await response.json()
      return Array.isArray(body.servers) && body.servers.length > 0
    }
  },
  {
    name: 'DDNet Game Info',
    url: 'https://info.ddnet.org/info',
    validate: async (response) => {
      const body = await response.json()
      return Array.isArray(body.communities) && typeof body.version === 'string'
    }
  },
  {
    name: 'DDNet Player JSON',
    url: 'https://ddnet.org/players/?json2=Mo',
    validate: async (response) => {
      const body = await response.json()
      return body.player === 'Mo' && typeof body.points === 'object'
    }
  },
  {
    name: 'teeworlds.cn Maps',
    url: 'https://teeworlds.cn/api/maps',
    validate: async (response) => {
      const body = await response.json()
      return Array.isArray(body) && body.length > 0
    }
  },
  {
    name: 'teeworlds.cn Player Search',
    url: 'https://teeworlds.cn/api/players?query=Mo',
    validate: async (response) => {
      const body = await response.json()
      return body && Array.isArray(body.top10)
    }
  }
]

let failed = false

for (const check of checks) {
  const startedAt = Date.now()
  try {
    const response = await fetch(check.url, {
      headers: {
        'user-agent': `DDNetX/${appVersion} live-smoke`
      },
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    if (!(await check.validate(response))) {
      throw new Error('响应结构不符合预期')
    }
    console.log(`PASS ${check.name} (${Date.now() - startedAt}ms)`)
  } catch (error) {
    failed = true
    const message = error instanceof Error ? error.message : String(error)
    console.error(`FAIL ${check.name}: ${message}`)
  }
}

if (failed) {
  process.exitCode = 1
}
