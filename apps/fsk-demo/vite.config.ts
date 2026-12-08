import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// basicSsl gives a self-signed HTTPS cert so phones on the same Wi-Fi
// can open the dev server (getUserMedia needs a secure context).
export default defineConfig({
  base: './',
  plugins: [basicSsl()],
});
