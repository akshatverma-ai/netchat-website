import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        app: resolve(import.meta.dirname, 'app.html'),
      },
    },
  },
  plugins: [
    {
      name: 'netchat-app-rewrite',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === '/app' || req.url?.startsWith('/app/') || req.url?.startsWith('/app?')) {
            req.url = '/app.html';
          }
          next();
        });
      },
    },
  ],
});
