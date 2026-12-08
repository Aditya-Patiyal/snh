import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { SyncEngine } from '../sync/engine';
import type { SessionStore } from './session';

interface Ctx {
  engine: SyncEngine;
  session: SessionStore;
  toast: (text: string, tone?: 'info' | 'warn' | 'ok') => void;
}

const AppCtx = createContext<Ctx | null>(null);

export function AppProvider({ value, children }: { value: Ctx; children: ReactNode }) {
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function useApp() {
  const c = useContext(AppCtx);
  if (!c) throw new Error('AppProvider missing');
  return c;
}

/** Re-render whenever the replica changes; returns the engine. */
export function useEngine() {
  const { engine } = useApp();
  useSyncExternalStore(engine.subscribe, engine.getVersion);
  return engine;
}

export function useDoc() {
  return useEngine().view('doc/');
}

export function useSession() {
  const { session } = useApp();
  const state = useSyncExternalStore(session.subscribe, session.getState);
  return [state, session] as const;
}

export function useCanEdit() {
  const role = useEngine().role;
  return role === 'owner' || role === 'editor';
}
