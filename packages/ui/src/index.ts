import type { VaultStatusResponse } from '@wrenmi/api-contract';

export interface Transport {
  request(method: string, path: string, body?: unknown): Promise<unknown>;
}

export async function getVaultStatus(t: Transport): Promise<VaultStatusResponse> {
  return (await t.request('GET', '/api/v1/vault/status')) as VaultStatusResponse;
}
