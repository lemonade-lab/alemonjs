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
