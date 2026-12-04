import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export function startFocusObserver() {
  let current;
  let previous;
  let changedAt = 0;
  const executable = fileURLToPath(new URL('./focus-observer', import.meta.url));
  const observer = process.platform === 'darwin' ? spawn(executable, { stdio: ['ignore', 'pipe', 'ignore'] }) : null;
  if (observer) {
    observer.on('error', () => { current = undefined; });
    observer.once('exit', () => { current = undefined; });
    const lines = createInterface({ input: observer.stdout });
    lines.on('line', bundleId => {
      if (bundleId !== current) {
        previous = current;
        current = bundleId;
        changedAt = Date.now();
      }
    });
  }
  return {
    isVoiceOSOverlay: () => current === 'com.voiceos.app' && previous === 'com.google.Chrome' && Date.now() - changedAt < 15_000,
    close: () => observer?.kill(),
  };
}
