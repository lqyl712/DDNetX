/**
 * 托盘菜单的可测部分。
 *
 * 为什么要单独测：托盘的图标与菜单在真实 Electron 里很难自动化验证，
 * 但「菜单里放了什么」「拿不到数据时会不会崩」是纯逻辑，必须钉住。
 *
 * 重点覆盖两条真实踩过的坑：
 *   1. 在线好友数读不到时必须**跳过该项**，不能显示 0（0 会被误读成「没人在线」）；
 *   2. 托盘菜单构建是高频同步路径，读取出错绝不能冒泡（否则右键菜单无响应）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

interface MenuItemShape {
  label?: string;
  enabled?: boolean;
  type?: string;
  click?: () => void;
}

/**
 * 从 WindowManager 里取出「菜单模板」而不真的构造 Electron Tray。
 *
 * 做法：伪造 electron 模块的 Menu.buildFromTemplate，截获模板数组。
 * 这样不需要真窗口/真托盘，也能断言菜单项。
 */
async function buildMenu(
  configure: (manager: {
    updateTrayMenu: () => void;
    setOnlineFriendsGetter: (getter: (() => number | null) | null) => void;
    setCheckUpdateHandler: (handler: (() => void) | null) => void;
    updateSettings: (settings: unknown) => void;
  }) => void
): Promise<MenuItemShape[]> {
  const captured: { template: MenuItemShape[] } = { template: [] };
  vi.resetModules();
  vi.doMock('electron', () => ({
    Menu: {
      buildFromTemplate: (template: MenuItemShape[]) => {
        captured.template = template;
        return { items: template };
      }
    },
    Tray: class {
      setToolTip(): void {}
      on(): void {}
      setContextMenu(): void {}
    },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => false }),
      createEmpty: () => ({ isEmpty: () => true })
    },
    app: {
      getPath: () => '',
      getVersion: () => '1.2.1',
      setLoginItemSettings: () => undefined,
      getLoginItemSettings: () => ({ openAtLogin: false })
    },
    BrowserWindow: class {},
    Notification: class {},
    shell: { openExternal: async () => undefined }
  }));

  const { WindowManager } = await import('../../src-electron/services/WindowManager');
  const { AppPaths } = await import('../../src-electron/services/Paths');
  const paths = new AppPaths({ rootDir: 'C:\\tmp', userDataPath: 'C:\\tmp', version: '1.2.1' });
  const manager = new WindowManager(paths, {
    minimizeToTray: true,
    autoUpdateEnabled: true,
    startAtLogin: false,
    presenceRefreshSeconds: 5
  } as never) as unknown as {
    createTray: () => void;
    updateTrayMenu: () => void;
    setOnlineFriendsGetter: (getter: (() => number | null) | null) => void;
    setCheckUpdateHandler: (handler: (() => void) | null) => void;
    updateSettings: (settings: unknown) => void;
  };

  configure(manager);
  // createTray 内部会调用 updateTrayMenu，截获模板。
  manager.createTray();
  manager.updateTrayMenu();
  return captured.template;
}

afterEach(() => {
  vi.doUnmock('electron');
  vi.resetModules();
});

describe('托盘菜单：在线好友', () => {
  it('注入了 getter 时显示「在线好友 N 人」且不可点击', async () => {
    const template = await buildMenu((manager) => {
      manager.setOnlineFriendsGetter(() => 7);
    });

    const item = template.find((entry) => entry.label?.includes('在线好友'));
    expect(item).toBeDefined();
    expect(item?.label).toBe('在线好友 7 人');
    // 只读展示项：不可点击，否则用户会以为点了能干什么。
    expect(item?.enabled).toBe(false);
  });

  it('getter 返回 null（快照还没产生）时整项跳过，不显示 0', async () => {
    const template = await buildMenu((manager) => {
      manager.setOnlineFriendsGetter(() => null);
    });

    // 关键：不能出现「在线好友 0 人」——那会被误读成「一个好友都不在线」。
    expect(template.some((entry) => entry.label?.includes('在线好友'))).toBe(false);
  });

  it('未注入 getter 时整项跳过', async () => {
    const template = await buildMenu(() => undefined);
    expect(template.some((entry) => entry.label?.includes('在线好友'))).toBe(false);
  });

  it('getter 抛错时跳过该项，且菜单仍能正常构建', async () => {
    const template = await buildMenu((manager) => {
      manager.setOnlineFriendsGetter(() => {
        throw new Error('presence 崩了');
      });
    });

    expect(template.some((entry) => entry.label?.includes('在线好友'))).toBe(false);
    // 菜单本体必须还在：托盘右键不能因为一个读数失败而完全无响应。
    expect(template.some((entry) => entry.label === '显示主窗口')).toBe(true);
    expect(template.some((entry) => entry.label === '退出 DDNetX')).toBe(true);
  });

  it('在线数为 0 时如实显示 0（这是真实数据，不是未知）', async () => {
    const template = await buildMenu((manager) => {
      manager.setOnlineFriendsGetter(() => 0);
    });
    const item = template.find((entry) => entry.label?.includes('在线好友'));
    expect(item?.label).toBe('在线好友 0 人');
  });
});

describe('托盘菜单：检查更新', () => {
  it('注入了 handler 时出现「检查更新」项', async () => {
    const handler = vi.fn();
    const template = await buildMenu((manager) => {
      manager.setCheckUpdateHandler(handler);
    });

    const item = template.find((entry) => entry.label === '检查更新');
    expect(item).toBeDefined();
    item?.click?.();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('handler 抛错时只记日志，不冒泡到托盘点击回调', async () => {
    const template = await buildMenu((manager) => {
      manager.setCheckUpdateHandler(() => {
        throw new Error('updater 崩了');
      });
    });

    const item = template.find((entry) => entry.label === '检查更新');
    // 不抛异常 = 不会在 Electron 的事件循环里变成未捕获异常。
    expect(() => item?.click?.()).not.toThrow();
  });

  it('未注入 handler 时不出现「检查更新」项', async () => {
    const template = await buildMenu(() => undefined);
    expect(template.some((entry) => entry.label === '检查更新')).toBe(false);
  });
});

describe('托盘菜单：基础项不受影响', () => {
  it('始终包含显示主窗口 / 刷新数据 / 开机自启动 / 退出', async () => {
    const template = await buildMenu(() => undefined);
    const labels = template.map((entry) => entry.label).filter(Boolean);
    expect(labels).toContain('显示主窗口');
    expect(labels).toContain('刷新数据');
    expect(labels).toContain('退出 DDNetX');
    expect(labels.some((label) => label?.startsWith('开机自启动'))).toBe(true);
  });
});