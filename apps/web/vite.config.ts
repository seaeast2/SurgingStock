import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiEnv = new URL('../api/.env', import.meta.url);
const port = process.env.PORT ??
  (existsSync(apiEnv) ? parseEnv(readFileSync(apiEnv, 'utf8')).PORT : undefined) ??
  '3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': `http://127.0.0.1:${port}` },
  },
});
