/**
 * 应用版本号定位的回归测试。
 *
 * 缺陷演进（2026-12-12，全部来自真实 Electron 实测）：
 *
 *   ① 最初用 app.getVersion()：开发态返回 Electron 版本 40.10.6，
 *      导致 compareVersions 认为当前比线上还新，**永远不提示升级**。
 *
 *   ② 改为只读 app.getAppPath()/package.json：假设「开发态 appPath = 仓库根」，
 *      **实测是错的**。用 `electron out/main/main.cjs` 启动时：
 *        appPath: D:\project\ddnet\DDNetX\out\main  ← 这里没有 package.json
 *      于是兜底成 0.0.0，比 40.10.6 更糟 —— 恒判「有更新」，每次启动都弹。
 *
 *   ③ 最终方案：从 appPath 与 cwd 两个起点各自**向上查找** package.json，
 *      并要求 `name === 'ddnetx'` 确认是本项目清单。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  APP_PACKAGE_NAME,
  FALLBACK_APP_VERSION,
  readAppVersion
} from '../../src-electron/utils/appVersion'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-appversion-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 在指定目录写一个本项目清单。 */
function writeAppManifest(dir: string, version: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: APP_PACKAGE_NAME, version }),
    'utf8'
  );
}

/** 在指定目录写一个**别人的**清单（模拟 node_modules 里的依赖）。 */
function writeForeignManifest(dir: string, name: string, version: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }), 'utf8');
}

const MAX_ASCEND_DEPTH = 6

/**
 * 造一个「向上 7 层都还在自己家里」的深目录。
 *
 * 为什么需要：readAppVersion 会从起点向上查 MAX_ASCEND_DEPTH(6) 层，即检查 7 个位置。
 * 如果起点离临时根太近，向上搜索会爬到真实用户目录（那里可能恰好有 package.json），
 * 负向用例就会因为环境而随机失败。这里保证 7 次检查全部落在本用例的临时树内。
 */
function makeDeepStart(base: string): string {
  const segments = Array.from({ length: MAX_ASCEND_DEPTH + 1 }, (_, index) => `d${index}`);
  const deep = path.join(base, ...segments);
  mkdirSync(deep, { recursive: true });
  return deep;
}

describe('readAppVersion：向上查找', () => {
  /**
   * 这是本轮的核心回归：模拟 `electron out/main/main.cjs` 的启动形态 ——
   * appPath 指向 out/main（没有 package.json），仓库根才有。
   */
  it('appPath 指向子目录（out/main）时向上找到仓库根的版本', () => {
    writeAppManifest(root, '1.2.1');
    const nested = path.join(root, 'out', 'main');
    mkdirSync(nested, { recursive: true });

    // 修复前：这里会返回 '0.0.0'（比 40.10.6 更糟，恒判有更新）。
    expect(readAppVersion(nested)).toBe('1.2.1');
  });

  it('appPath 完全不可用时回退到 cwd 起点', () => {
    writeAppManifest(root, '1.2.1');
    const deadEnd = path.join(root, 'a', 'b', 'c');
    mkdirSync(deadEnd, { recursive: true });

    expect(readAppVersion(deadEnd, root)).toBe('1.2.1');
  });

  it('两个起点都找不到时返回兜底值 0.0.0，且不抛错', () => {
    // 用深目录保证向上搜索不会爬出临时树、命中真实的 package.json。
    const deep = makeDeepStart(root);
    expect(() => readAppVersion(deep, deep)).not.toThrow();
    expect(readAppVersion(deep, deep)).toBe(FALLBACK_APP_VERSION);
  });
});

describe('readAppVersion：name 校验', () => {
  /**
   * 向上搜索最容易踩的坑：命中 node_modules 里某个依赖的 package.json，
   * 读出完全无关的版本号。name 校验就是为此存在的。
   */
  it('向上路径上的「别人的」package.json 不会被误取', () => {
    // 仓库根是本项目，中间层放一个依赖的清单（版本号很显眼，便于区分）。
    writeAppManifest(root, '1.2.1');
    const middle = path.join(root, 'node_modules', 'some-dep');
    writeForeignManifest(middle, 'some-dep', '9.9.9');

    expect(readAppVersion(middle)).toBe('1.2.1');
  });
  it('只有别人的 package.json 时返回兜底值，绝不采用它的版本', () => {
    const foreignRoot = makeDeepStart(root);
    // 在深目录自身放一个别人的清单（模拟 electron 的 40.10.6）。
    writeForeignManifest(foreignRoot, 'electron', '40.10.6');

    // 关键：不能把 40.10.6 当成应用版本（那正是最初 bug 的形态）。
    expect(readAppVersion(foreignRoot, foreignRoot)).toBe(FALLBACK_APP_VERSION);
  });
});

describe('readAppVersion：清单内容健壮性', () => {
  it('JSON 损坏时返回兜底值且不抛错', () => {
    const deep = makeDeepStart(root);
    writeFileSync(path.join(deep, 'package.json'), '{ not json', 'utf8');
    expect(() => readAppVersion(deep, deep)).not.toThrow();
    expect(readAppVersion(deep, deep)).toBe(FALLBACK_APP_VERSION);
  });

  it('version 缺失 / 非字符串 / 纯空白时返回兜底值', () => {
    const deep = makeDeepStart(root);
    const cases = [
      { name: APP_PACKAGE_NAME },
      { name: APP_PACKAGE_NAME, version: 123 },
      { name: APP_PACKAGE_NAME, version: '   ' }
    ];
    for (const manifest of cases) {
      writeFileSync(path.join(deep, 'package.json'), JSON.stringify(manifest), 'utf8');
      expect(readAppVersion(deep, deep)).toBe(FALLBACK_APP_VERSION);
    }
  });

  it('version 两端空白被裁剪', () => {
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: APP_PACKAGE_NAME, version: '  1.2.1  ' }),
      'utf8'
    );
    expect(readAppVersion(root)).toBe('1.2.1');
  });

  it('兜底值是明显的异常值 0.0.0', () => {
    // 为什么不回退到 app.getVersion()：那正是要绕开的东西，
    // 回退过去等于把开发态的 40.10.6 又放回来。
    expect(FALLBACK_APP_VERSION).toBe('0.0.0');
  });
});