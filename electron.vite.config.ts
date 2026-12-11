import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('shared')
      }
    },
    build: {
      rollupOptions: {
        input: resolve('src-electron/main.ts'),
        // 主进程必须是 CJS。
        //
        // 为什么不能用 ESM（这是「双击无反应」的根因）：
        // 打包成 ESM 后，asar 内的 main.js 用 `import { app } from 'electron'` 命名导入，
        // 而 Electron 的 ESM 加载器在 asar 内解析该模块时会失败，且失败发生在
        // **模块实例化阶段**——此时 main.js 里任何代码都没执行，
        // 连 process.on('uncaughtException') 都来不及注册，于是：
        //   无窗口、无日志、无提示，进程直接消失。
        //
        // CJS 下 require('electron') 由 Electron 运行时同步注入，是各版本都稳定的路径。
        // package.json 的 "type": "module" 不影响 .cjs 后缀的加载方式。
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('shared')
      }
    },
    build: {
      rollupOptions: {
        input: resolve('src-electron/preload.ts'),
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    root: 'src',
    resolve: {
      alias: {
        '@': resolve('src'),
        '@shared': resolve('shared')
      }
    },
    plugins: [vue(), tailwindcss()],
    build: {
      rollupOptions: {
        input: resolve('src/index.html')
      }
    }
  }
})
