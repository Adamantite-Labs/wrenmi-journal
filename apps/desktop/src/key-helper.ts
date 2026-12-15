import { connect } from 'node:net';

import { keyAccessPipe, loadFido2Addon, parseKeyAccessArgs, serveKeyAccess } from '@wrenmi/container/key-access';

const args = parseKeyAccessArgs(process.argv.slice(2));
if (args === null) process.exit(2);

const addon = loadFido2Addon();
if (addon === null) process.exit(3);

setInterval(() => {
  try {
    process.kill(args.pid, 0);
  } catch {
    process.exit(0);
  }
}, 1000).unref();

const socket = connect(keyAccessPipe(args.pipeId));
socket.on('error', () => process.exit(1));
serveKeyAccess(socket, addon, args).then(
  () => process.exit(0),
  () => process.exit(1),
);
