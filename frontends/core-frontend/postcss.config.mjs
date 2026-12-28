import { fileURLToPath } from 'node:url';
/** @type {import('postcss-load-config').Config} */
export default {
  plugins: {
    tailwindcss: { config: fileURLToPath(new URL('./tailwind.config.cjs', import.meta.url)) },
    autoprefixer: {}
  }
};
