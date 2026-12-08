export interface Op {
  key: string;
  value: unknown;
  hlc: string;
  dev: string;
  user: string;
  /** HLC of the version the author saw when editing (conflict detection). */
  base: string | null;
}

export type NetStatus = 'connecting' | 'online' | 'offline';

export interface LogEvent {
  id: number;
  at: number;
  kind: 'local' | 'remote' | 'ack' | 'reject' | 'net' | 'conflict' | 'tab' | 'restore';
  text: string;
  key?: string;
}

export interface DeviceInfo {
  dev: string;
  user: string;
  deviceName: string;
  lastSeen: number;
  online: boolean;
  tabs: number;
  route: string | null;
}

export interface Identity {
  ws: string;
  user: string;
  dev: string;
  tab: string;
  deviceName: string;
}
