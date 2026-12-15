import { createServer, type Server } from 'node:http';

import { Router } from './router.js';
import {
  apiSocketPath,
  assertUsableSocketPath,
  clearStaleSocket,
  isWindows,
  restrictSocket,
} from './socket.js';

export interface ApiServer {
  readonly address: string;
  close(): Promise<void>;
}

export async function startApiServer(
  router: Router,
  options: { readonly socketPath?: string } = {},
): Promise<ApiServer> {
  const address = options.socketPath ?? apiSocketPath();
  assertUsableSocketPath(address);
  clearStaleSocket(address);

  const server: Server = createServer((req, res) => {
    void router.handle(req, res);
  });
  server.on('checkContinue', (req, res) => router.handleContinue(req, res));

  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  restrictSocket(address);

  return {
    address,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined && error !== null) {
            reject(error);
            return;
          }
          if (!isWindows) {
            try {
              clearStaleSocket(address);
            } catch { /* ignored */ }
          }
          resolve();
        });
      }),
  };
}
