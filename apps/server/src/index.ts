import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

/**
 * Minimal API server skeleton (PRD §11).
 * Only /health is live in this INIT; the full REST + WebSocket surface is
 * specified in docs/api-contract.md and tracked in docs/task-breakdown.md.
 */

const PORT = Number(process.env.PORT ?? 3001);

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { status: 'ok', service: 'company-poker-club', version: '0.1.0' });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/') {
    sendJson(res, 200, {
      service: 'company-poker-club',
      docs: 'See docs/api-contract.md for the full API surface.',
    });
    return;
  }
  sendJson(res, 404, { error: 'not_found', path: url.pathname });
});

server.listen(PORT, () => {
  console.log(`company-poker-club server listening on http://localhost:${PORT}`);
});
