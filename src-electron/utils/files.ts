import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export async function sha256(content: string | Buffer): Promise<string> {
  return createHash('sha256').update(content).digest('hex')
}

export async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function atomicWriteFile(filePath: string, content: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`

  try {
    await fs.writeFile(temporaryPath, content, 'utf8')
    await fs.rename(temporaryPath, filePath)
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function backupFile(filePath: string, backupDir: string, limit = 5): Promise<string | null> {
  const content = await readTextIfExists(filePath)
  if (content === null) {
    return null
  }

  await fs.mkdir(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = path.join(backupDir, `${path.basename(filePath)}.${stamp}.bak`)
  await fs.writeFile(backupPath, content, 'utf8')
  await pruneBackups(backupDir, path.basename(filePath), limit)
  return backupPath
}

export async function pruneBackups(backupDir: string, prefix: string, limit = 5): Promise<void> {
  const entries = await fs.readdir(backupDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return []
    }
    throw error
  })

  const backups = entries
    .filter((entry) => entry.startsWith(`${prefix}.`) && entry.endsWith('.bak'))
    .sort()
    .reverse()

  await Promise.all(
    backups.slice(Math.max(0, limit)).map((entry) => fs.rm(path.join(backupDir, entry), { force: true }))
  )
}
