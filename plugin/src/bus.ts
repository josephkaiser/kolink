// Hands the button press from index.js to the App view (mounted later).
export type Job = { kind: 'pick' };

type Listener = (job: Job) => void;

let pending: Job | null = null;
const listeners = new Set<Listener>();

export function dispatch(job: Job) {
  if (listeners.size === 0) {
    pending = job; // the view isn't mounted yet: it takes this when it subscribes
    return;
  }
  listeners.forEach(l => l(job));
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  if (pending) {
    const job = pending;
    pending = null;
    l(job);
  }
  return () => {
    listeners.delete(l);
  };
}