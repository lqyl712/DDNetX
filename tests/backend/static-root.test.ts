/**
 * 静态资源根目录定位的回归测试。
 *
 * 缺陷背景（2026-12-12 实测）：`app.getAppPath()` 在开发态不一定是仓库根。
 * 用 `electron out/main/main.cjs` 启动时它是 `out/main`，而 `images/` 在仓库根，
 * 于是 `imagesPath()` 指向不存在的 `out/main/images` ——
 * 托盘图标、窗口 logo 全部取不到（托盘退化成空图标，用户看到「没有托盘」）。
 *
 * 关键约束：打包态走 `resourcesPath/images`，**完全不受本逻辑影响**。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveImagesRoot, resolveStaticRoot } from '../../src-electron/utils/staticRoot'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-staticroot-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 在指定目录下造一个 images 子目录。 */
function makeImages(dir: string): void {
  mkdirSync(path.join(dir, 'images'), { recursive: true });
}

/**
 * 造一个「向上 7 层都还在自己家里」的深目录。
 *
 * 为什么需要：resolveImagesRoot 会向上查 MAX_ASCEND_DEPTH(6) 层，即 7 个位置。
 * 如果起点离盘符根太近，向上搜索会爬到 D:\ —— 那里**恰好**可能有 images 目录，
 * 负向用例就会因为环境而随机失败（实际踩到过）。
 */
function makeDeepStart(base: string): string {
  const segments = Array.from({ length: 7 }, (_, index) => `d${index}`);
  const deep = path.join(base, ...segments);
  mkdirSync(deep, { recursive: true });
  return deep;
}

describe('resolveImagesRoot', () => {
  it('起点本身就是资源根时直接命中', () => {
    makeImages(root);
    expect(resolveImagesRoot(root)).toBe(path.resolve(root));
  });

  it('起点是子目录（out/main）时向上找到仓库根', () => {
    makeImages(root);
    const nested = path.join(root, 'out', 'main');
    mkdirSync(nested, { recursive: true });
    expect(resolveImagesRoot(nested)).toBe(path.resolve(root));
  });

  it('向上找不到时返回 null（调用方保留原路径，行为不变）', () => {
    expect(resolveImagesRoot(makeDeepStart(root))).toBeNull();
  });

  it('images 是文件而不是目录时不算命中', () => {
    // 同样用深目录，确保向上搜索不会爬到盘符根撞上别人的 images。
    const deep = makeDeepStart(root);
    writeFileSync(path.join(deep, 'images'), 'not a dir', 'utf8');
    expect(resolveImagesRoot(deep)).toBeNull();
  });
});

describe('resolveStaticRoot', () => {
  it('appPath 链命中时用 appPath 的结果', () => {
    makeImages(root);
    const nested = path.join(root, 'out', 'main');
    mkdirSync(nested, { recursive: true });
    expect(resolveStaticRoot(nested, '/nonexistent')).toBe(path.resolve(root));
  });

  it('appPath 链失败时回退到 cwd 链', () => {
    makeImages(root);
    const deadEnd = makeDeepStart(root);
    expect(resolveStaticRoot(deadEnd, root)).toBe(path.resolve(root));
  });

  it('两处都找不到时原样返回 rootDir（不引入新的失败模式）', () => {
    const deadEnd = makeDeepStart(root);
    expect(resolveStaticRoot(deadEnd, deadEnd)).toBe(deadEnd);
  });
});