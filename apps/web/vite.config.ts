import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const base = loadEnv(mode, process.cwd(), 'VITE_').VITE_API_BASE_URL ?? '';
  if (base) {
    const url = new URL(base);
    if (
      url.origin !== base ||
      url.protocol !== 'https:' ||
      url.hostname.endsWith('.railway.internal')
    )
      throw new Error(
        'VITE_API_BASE_URL must be empty or the exact public HTTPS frontend origin',
      );
  }
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '^/api(?:/|$)': process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
        '/health': process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
      },
    },
  };
});
