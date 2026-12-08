// "Publish" is a deliberately multi-step, slow action so we can show a
// *partially completed action* being reconstructed. Its progress is session
// state: crash the tab at step 3 and any device you open next offers to resume
// from step 3 — not from scratch, and not silently lost.

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApp, useSession } from '../store';

export const PUBLISH_STEPS = ['Validating widgets', 'Rendering snapshots', 'Building share links', 'Notifying viewers'];

interface PublishCtl {
  running: boolean;
  start: (dash: string) => void;
  resume: () => void;
  cancel: () => void;
}

const Ctx = createContext<PublishCtl | null>(null);
export const usePublish = () => useContext(Ctx)!;

const STEP_MS = 1600;

export function PublishProvider({ children }: { children: ReactNode }) {
  const { engine, toast } = useApp();
  const [s, session] = useSession();
  const [running, setRunning] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (!running) return;
    const p = session.state.pending;
    if (!p) {
      setRunning(false);
      return;
    }
    timer.current = setTimeout(() => {
      const cur = session.state.pending;
      if (!cur) return;
      if (cur.step + 1 < cur.total) {
        session.update({ pending: { ...cur, step: cur.step + 1 } });
      } else {
        engine.setMany({
          [`doc/dash/${cur.dash}/stage`]: 'published',
          [`doc/dash/${cur.dash}/publishedAt`]: Date.now(),
        });
        session.update({ pending: null });
        setRunning(false);
        toast(engine.online ? 'Dashboard published.' : 'Published offline — it will go live as soon as you reconnect.', 'ok');
      }
    }, STEP_MS);
    return () => clearTimeout(timer.current);
  }, [running, s.pending?.step, s.pending?.dash, engine, session, toast]);

  const ctl: PublishCtl = {
    running,
    start: (dash) => {
      session.update({ pending: { action: 'publish', dash, step: 0, total: PUBLISH_STEPS.length, startedAt: Date.now() } });
      setRunning(true);
    },
    resume: () => setRunning(true),
    cancel: () => {
      setRunning(false);
      session.update({ pending: null });
    },
  };
  return <Ctx.Provider value={ctl}>{children}</Ctx.Provider>;
}
