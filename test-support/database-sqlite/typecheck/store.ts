// Compile the real implementation against the shared contract; no runtime code.
import type { SyncLocalStore } from '../../contracts/index.js';
import { openLocalStore } from '../src/index.js';

export const verifyStoreContract: (filename: string) => SyncLocalStore = openLocalStore;
