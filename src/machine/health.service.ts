import http from 'http';
import fs from 'fs/promises';
import path from 'path';
import { logger } from '@shared/utils/logger.js';
import { browserService } from './browser.service.js';
import { CONFIG, machineEnv } from './config.js';
import { isPathInsideRoots } from './schemas/file.schema.js';

const startTime = Date.now();

let server: http.Server | null = null;
let grpcConnected: boolean = false;

export function setGrpcConnected(connected: boolean): void {
  grpcConnected = connected;
}

function buildHealthResponse() {
  const memUsage = process.memoryUsage();
  return {
    status: 'ok',
    uptime: Math.floor((Date.now() - startTime) / 1000),
    activeSessions: browserService.getActiveSessions(),
    memory: {
      rss: Math.round(memUsage.rss / 1024 / 1024),
      heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
      heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
    },
    grpcConnected: grpcConnected,
  };
}

/**
 * 截图文件按后缀给 Content-Type：云端会话是 .webp（PR-4），本地会话仍是 .jpeg / .jpg；
 * 其它后缀按二进制流给，不再一律写死 image/jpeg
 */
function screenshotContentType(filename: string): string {
  const extension = path.extname(filename).toLowerCase();
  if (extension === '.webp') return 'image/webp';
  if (extension === '.jpeg' || extension === '.jpg') return 'image/jpeg';
  return 'application/octet-stream';
}

export function startHealthServer(port?: number): void {
  const healthPort = port || machineEnv.MACHINE_HEALTH_PORT;
  const healthHost = machineEnv.MACHINE_HEALTH_HOST;

  if (server) {
    logger.warn(`Health server already running on port ${healthPort}`);
    return;
  }

  server = http.createServer(async (req, res) => {
    if (req.url === '/health' && req.method === 'GET') {
      const body = buildHealthResponse();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    } else if (req.url?.startsWith('/screenshots/') && req.method === 'GET') {
      try {
        const filename = path.basename(req.url);
        const filePath = path.join(CONFIG.dataDir, 'screenshots', filename);
        // 根目录包含性判断代替字符串前缀，防 `<dataDir>/screenshots-evil` 这类同前缀目录被放行
        if (!isPathInsideRoots(filePath, [path.join(CONFIG.dataDir, 'screenshots')])) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        const data = await fs.readFile(filePath);
        res.writeHead(200, { 'Content-Type': screenshotContentType(filename), 'Content-Length': data.length });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not Found');
      }
    } else {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logger.error(`Health server port ${healthPort} is already in use`);
    } else {
      logger.error('Health server error:', err);
    }
  });

  server.listen(healthPort, healthHost, () => {
    logger.info(`Health server listening on ${healthHost}:${healthPort}`);
  });
}

export async function stopHealthServer(): Promise<void> {
  if (!server) return;
  const serverToClose = server;
  return new Promise((resolve) => {
    serverToClose.close(() => {
      server = null;
      logger.info('Health server stopped');
      resolve();
    });
  });
}
