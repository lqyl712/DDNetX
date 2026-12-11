import path from 'node:path'
import type { ConfigSummary } from '@shared/contracts'
import { AppException } from '../utils/result'
import { atomicWriteFile, backupFile, readTextIfExists, sha256 } from '../utils/files'
import type { AppPaths } from './Paths'

export interface ConfigFriend {
  name: string
  clan: string
}

export interface ConfigSnapshot {
  found: boolean
  path: string | null
  content: string
  hash: string | null
  friends: ConfigFriend[]
}

export interface ConfigIdentity {
  playerName: string
  clan: string
}

export interface ConfigFriendChanges {
  remove?: ConfigFriend[]
  upsert?: ConfigFriend[]
}

export function parseFriends(content: string): ConfigFriend[] {
  const friends: ConfigFriend[] = []
  const indexByKey = new Map<string, number>()

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    const match = trimmed.match(/^add_friend\s+"((?:\\.|[^"\\])*)"(?:\s+"((?:\\.|[^"\\])*)")?/)
    if (!match?.[1]) {
      continue
    }

    const name = unescapeConfigString(match[1]).trim()
    const clan = unescapeConfigString(match[2] ?? '').trim()
    const key = `${name.toLocaleLowerCase()}\0${clan.toLocaleLowerCase()}`

    if (!name) {
      continue
    }

    const existing = indexByKey.get(key)
    if (existing === undefined) {
      indexByKey.set(key, friends.length)
      friends.push({ name, clan })
      continue
    }

    // 同一个好友重复出现（仅大小写不同）时，保留大小写更明确的写法，
    // 避免配置文件里 add_friend "moshui" 与 "MoShui" 并存时丢掉正确写法。
    if (casingScore(name) > casingScore(friends[existing]!.name)) {
      friends[existing] = { name, clan }
    }
  }

  return friends
}

function casingScore(value: string): number {
  let score = 0
  for (const char of value) {
    if (char !== char.toLowerCase()) {
      score += 1
    }
  }
  return score
}

export function renderFriendLine(name: string, clan = ''): string {
  return `add_friend "${escapeConfigString(name)}" "${escapeConfigString(clan)}"`
}

export function parseIdentity(content: string): ConfigIdentity {
  let playerName = ''
  let clan = ''

  for (const line of content.split(/\r?\n/)) {
    const match = line.trim().match(/^(player_name|clan)\s+"((?:\\.|[^"\\])*)"/)
    if (!match) {
      continue
    }
    const value = unescapeConfigString(match[2])
    if (match[1] === 'player_name') {
      playerName = value
    } else {
      clan = value
    }
  }

  return { playerName, clan }
}

export class ConfigService {
  private snapshot: ConfigSnapshot | null = null

  constructor(private readonly paths: AppPaths) {}

  async read(force = false): Promise<ConfigSnapshot> {
    if (!force && this.snapshot) {
      return this.snapshot
    }

    const configPath = await this.findExistingPath()
    if (!configPath) {
      this.snapshot = {
        found: false,
        path: null,
        content: '',
        hash: null,
        friends: []
      }
      return this.snapshot
    }

    const content = (await readTextIfExists(configPath)) ?? ''
    this.snapshot = {
      found: true,
      path: configPath,
      content,
      hash: await sha256(content),
      friends: parseFriends(content)
    }
    return this.snapshot
  }

  async getSummary(): Promise<ConfigSummary> {
    const snapshot = await this.read()
    const identity = parseIdentity(snapshot.content)
    return {
      found: snapshot.found,
      path: snapshot.path,
      playerName: identity.playerName,
      clan: identity.clan,
      friends: snapshot.friends
    }
  }

  async findExistingPath(): Promise<string | null> {
    for (const candidate of this.paths.getCandidatesForDDNetConfig()) {
      if (await pathExists(candidate)) {
        return candidate
      }
    }
    return null
  }

  getWritablePath(): string {
    return this.paths.getConfigPath() ?? this.paths.getCandidatesForDDNetConfig()[0]
  }

  setPath(configPath: string | null): void {
    this.paths.setConfigPath(configPath)
    this.snapshot = null
  }

  async upsertFriend(name: string, clan = ''): Promise<void> {
    await this.applyFriendChanges({ upsert: [{ name, clan }] })
  }

  async removeFriend(name: string, clan = ''): Promise<void> {
    await this.applyFriendChanges({ remove: [{ name, clan }] })
  }

  async replaceFriend(from: ConfigFriend, to: ConfigFriend): Promise<void> {
    if (sameFriend(from, to)) {
      return
    }
    await this.applyFriendChanges({ remove: [from], upsert: [to] })
  }

  async applyFriendChanges(changes: ConfigFriendChanges): Promise<void> {
    await this.mutate((content, newline) => {
      const next = splitConfigLines(content)

      for (const friend of changes.remove ?? []) {
        const matcher = friendMatcher(friend.name, friend.clan)
        for (let index = next.length - 1; index >= 0; index -= 1) {
          if (matcher.test(next[index] ?? '')) {
            next.splice(index, 1)
          }
        }
      }

      for (const friend of changes.upsert ?? []) {
        const matcher = friendMatcher(friend.name, friend.clan)
        const index = next.findIndex((line) => matcher.test(line))
        const line = renderFriendLine(friend.name, friend.clan)
        if (index >= 0) {
          next[index] = line
          continue
        }

        if (next.length === 1 && next[0] === '') {
          next[0] = line
        } else {
          insertBeforeTrailingBlankLines(next, line)
        }
      }

      return joinConfigLines(next, newline)
    })
  }

  clearCache(): void {
    this.snapshot = null
  }

  private async mutate(transform: (content: string, newline: '\n' | '\r\n') => string): Promise<void> {
    const filePath = this.getWritablePath()
    const existingContent = await readTextIfExists(filePath)

    if (existingContent !== null && this.snapshot?.hash) {
      const currentHash = await sha256(existingContent)
      if (currentHash !== this.snapshot.hash) {
        throw new AppException(
          'CONFIG_HASH_CONFLICT',
          'settings_ddnet.cfg 已被其他程序修改，请重新读取后再操作',
          false,
          { path: filePath }
        )
      }
    }

    const sourceContent = existingContent ?? ''
    const newline = detectNewline(sourceContent)
    const content = transform(sourceContent, newline)
    const nextContent = content.endsWith('\n') ? content : `${content}${newline}`

    if (existingContent !== null) {
      await backupFile(filePath, path.join(this.paths.getBackupDir(), 'ddnet-config'), 5)
    }
    await atomicWriteFile(filePath, nextContent)
    this.snapshot = {
      found: true,
      path: filePath,
      content: nextContent,
      hash: await sha256(nextContent),
      friends: parseFriends(nextContent)
    }
    this.paths.setConfigPath(filePath)
  }
}

function friendMatcher(name: string, clan = ''): RegExp {
  return new RegExp(
    `^\\s*add_friend\\s+"${escapeRegExp(escapeConfigString(name))}"(?:\\s+"${escapeRegExp(escapeConfigString(clan))}")?\\s*(?:#.*)?$`,
    'i'
  )
}

function sameFriend(left: ConfigFriend, right: ConfigFriend): boolean {
  return (
    left.name.toLocaleLowerCase() === right.name.toLocaleLowerCase() &&
    left.clan.toLocaleLowerCase() === right.clan.toLocaleLowerCase()
  )
}

function escapeConfigString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function unescapeConfigString(value: string): string {
  return value.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function detectNewline(content: string): '\n' | '\r\n' {
  return content.includes('\r\n') ? '\r\n' : '\n'
}

function splitConfigLines(content: string): string[] {
  return content.replace(/\r\n/g, '\n').split('\n')
}

function joinConfigLines(lines: string[], newline: '\n' | '\r\n'): string {
  return lines.join(newline)
}

function insertBeforeTrailingBlankLines(lines: string[], value: string): void {
  let index = lines.length
  while (index > 0 && lines[index - 1] === '') {
    index -= 1
  }
  lines.splice(index, 0, value)
}

async function pathExists(filePath: string): Promise<boolean> {
  const { access } = await import('node:fs/promises')
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}
