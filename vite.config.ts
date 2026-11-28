import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      // frontend polls the backend through here in dev — no CORS hassle
      '/api': 'http://localhost:4000',
    },
  },
});
