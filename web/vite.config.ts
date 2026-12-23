import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // keep the Host header: the server's origin check compares Origin with Host
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: false },
      '/.well-known': { target: 'http://localhost:3000', changeOrigin: false },
    },
  },
});
