/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Full WebSocket URL of the sync server, e.g. wss://sync.example.com/sync. Optional. */
  readonly VITE_SYNC_URL?: string;
}
