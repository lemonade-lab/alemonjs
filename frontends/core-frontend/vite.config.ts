import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'url';
import framework from '../../packages/alemonjs/package.json';
const NODE_ENV = process.env.NODE_ENV === 'development';
const SERVER_URL = process.env.VITE_ALEMONJS_SERVER_URL;
export default defineConfig({
  // Keep assets usable when the UI is mounted behind a reverse-proxy path.
  base: './',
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
        chunkFileNames: 'assets/[name].js',
        entryFileNames: `assets/index.js`,
        assetFileNames: 'assets/[name].[ext]',
        // Keep the administration screens in one lazy chunk so their shared controls compress together.
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (/\/lucide-preact\/.*\/(inbox|arrow-up-down|arrow-up|arrow-down|ellipsis|chevron-left|chevron-right)\.js$/.test(id)) return 'administration';
          if (/\/components\/ui\/(empty|item|field|checkbox|tabs|table|data-table|dropdown-menu|input-group|native-select|pagination|switch)\.tsx$/.test(id))
            return 'administration';
          if (/\/pages\/(Settings|Market|PluginTable|ConfigTransfer)\.tsx$/.test(id)) return 'administration';
        }
      }
    }
  }
});
