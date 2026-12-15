import type { ClientRequest } from 'node:http';

export function sendBody(req: ClientRequest, payload: Buffer | undefined): void {
  if (payload === undefined) {
    req.end();
    return;
  }
  let sent = false;
  req.setHeader('expect', '100-continue');
  req.once('continue', () => {
    sent = true;
    req.end(payload);
  });
  req.once('response', (res) => {
    if (!sent) res.once('end', () => req.destroy());
  });
  req.flushHeaders();
}
