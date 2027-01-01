import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'url';
import framework from '../../packages/alemonjs/package.json';
const NODE_ENV = process.env.NODE_ENV === 'development';
const SERVER_URL = process.env.VITE_ALEMONJS_SERVER_URL;
export default defineConfig({
  // Keep assets usable when the UI is mounted behind a reverse-proxy path.
  base: './',
  // Lucide emits a fixed array per icon. Sibling keys only need to be unique within that array.
  plugins: [
    {
      name: 'validate-console-endpoints',
      configResolved(config) {
        for (const key of ['VITE_ALEMONJS_API_BASE', 'VITE_ALEMONJS_SERVER_URL']) {
          const value = key === 'VITE_ALEMONJS_API_BASE' ? config.env[key] : SERVER_URL;
          if (!value) continue;
          try {
            const url = new URL(value, key === 'VITE_ALEMONJS_API_BASE' ? 'http://localhost/' : undefined);
            if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !/[?#]/.test(value)) continue;
          } catch {
            /* Never echo a potentially sensitive URL. */
          }
          throw Error(key + ' 请使用不含凭据、查询参数和片段的 HTTP(S) 地址');
        }
      }
    },
    {
      name: 'compact-icon-keys',
      apply: 'build',
      transform(code, id) {
        if (!id.includes('/lucide-preact/dist/esm/icons/') || !code.includes('= createLucideIcon(')) return;
        let index = 0;
        return code.replace(/\bkey: "[a-z0-9]+"/g, () => 'key: ' + index++);
      }
    }
  ],
  define: {
    'import.meta.env.FRAMEWORK_VERSION': JSON.stringify(framework.version)
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  esbuild: {
    jsx: 'transform',
    jsxFactory: 'createElement',
    jsxFragment: 'Fragment',
    jsxInject: "import { createElement, Fragment } from 'preact'",
    drop: NODE_ENV ? [] : ['console', 'debugger']
  },
  server: SERVER_URL
    ? {
        proxy: {
          '/api': {
            target: SERVER_URL,
            changeOrigin: true
          }
        }
      }
    : undefined,
  build: {
    // This directory contains only the console output. Retire chunks from earlier builds.
    outDir: '../../packages/alemonjs/dist',
    emptyOutDir: true,
    manifest: true,
    target: 'es2020',
    modulePreload: false,
    cssCodeSplit: true,
    commonjsOptions: {
      transformMixedEsModules: true
    },
    minify: 'terser',
    terserOptions: {
      compress: NODE_ENV
        ? {}
        : {
            passes: 3,
            drop_console: true,
            drop_debugger: true
          }
    },
    rollupOptions: {
      output: {
        chunkFileNames: chunk => (chunk.name === 'Settings' ? 'assets/administration.js' : 'assets/[name].js'),
        entryFileNames: `assets/index.js`,
        assetFileNames: 'assets/[name].[ext]'
      }
    }
  }
});
