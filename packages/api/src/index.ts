export { startApiServer, type ApiServer } from './server.js';
export {
  ApiFailure,
  MAX_BODY_BYTES,
  MAX_FILE_BODY_BYTES,
  Router,
  errorBody,
  type ApiResponse,
  type Handler,
  type RequestContext,
} from './router.js';
export {
  MAX_SOCKET_PATH_BYTES,
  apiSocketPath,
  assertUsableSocketPath,
  isWindows,
  runtimeDirectory,
  socketPathFor,
} from './socket.js';
export { SESSION_HEADER, buildRoutes } from './routes.js';
export { sendBody } from './send-body.js';
export { keptCopiesAt } from './kept-copies.js';
export { readZip } from './zip-read.js';
export { writeZip } from './zip.js';
export {
  AUTO_LOCK_BLUR_MAX_MS,
  AUTO_LOCK_BLUR_MIN_MS,
  AUTO_LOCK_IDLE_MAX_MS,
  AUTO_LOCK_IDLE_MIN_MS,
  DEFAULT_AUTO_LOCK,
  SOFT_EXPIRY_MAX_MS,
  SOFT_EXPIRY_MIN_MS,
  type AutoLock,
} from '@wrenmi/api-contract';
export { VaultSessionManager } from './vault-session.js';
export { keyService, type KeyService, type PresentKey } from './security-keys.js';
export {
  SEED_ENTRY_COUNT,
  createContainerWithVaults,
  type CreateContainerOptions,
  type CreatedContainerSummary,
} from './creation.js';
