import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { config } from './server/config.ts';
import { attachCorrelationId } from './server/middleware.ts';
import authRoutes from './server/routes/auth.ts';
import superAdminRoutes from './server/routes/superAdmin.ts';
import hospitalRoutes from './server/routes/hospital.ts';

export function createExpressApp() {
  const app = express();
  app.set('trust proxy', 1);

  // Security headers (CSP disabled for Vite dev inline script compatibility; hardened frame policy omitted for AI Studio iframe)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    })
  );

  // Strict CORS — never wildcard '*' on authenticated endpoints
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin) {
      const host = req.get('x-forwarded-host') || req.get('host');
      let allowed = false;
      try {
        allowed = new URL(origin).host === host || config.corsAllowedOrigins.includes(origin);
      } catch {
        allowed = false;
      }
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Requested-With, X-Hospital-Id'
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(attachCorrelationId);
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'hosorter-api' });
  });

  app.use('/api', authRoutes);
  app.use('/api/super-admin', superAdminRoutes);
  app.use('/api', hospitalRoutes);

  // Global sanitized error handler
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Server Error]', err.message);
    if ((err as any).code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Uploaded file exceeds the allowed size limit.' });
      return;
    }
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  });

  return app;
}

async function startServer() {
  const app = createExpressApp();

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`Hosorter listening on http://localhost:${config.port}`);
  });
}

// Start server only when executed directly (allows importing createExpressApp in tests)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]).endsWith(`${path.sep}server.ts`);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start Hosorter server:', err);
    process.exit(1);
  });
}
