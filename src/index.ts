import { NovexiaSaasShell } from './ui/saasShell.ts';
import { updateManager } from './services/updateManager.ts';
import { createUpdateNotificationBanner } from './ui/updateUi.ts';
import { AmbientMusicPlayer } from './ui/musicPlayer.ts';
import { startLegacyXrScene } from './xr/legacyScene.ts';

function showFatalBootFallback(root: HTMLElement): void {
  const wrap = document.createElement('div');
  wrap.className = 'min-h-screen bg-[#05070B] text-[#F8FAFC] flex items-center justify-center px-6';
  const card = document.createElement('div');
  card.className = 'max-w-md w-full rounded-2xl border border-[#D4AF37]/35 bg-[#0D1119] p-6 text-center space-y-4';
  const title = document.createElement('h1');
  title.className = 'font-[Manrope] text-lg font-extrabold text-[#F0D98A]';
  title.textContent = 'Impossible de démarrer CRYPTOSCAN IA';
  const desc = document.createElement('p');
  desc.className = 'text-xs text-[#94A3B8] leading-relaxed';
  desc.textContent = 'Une erreur inattendue s’est produite lors du chargement. Veuillez recharger la page.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'px-5 py-2.5 rounded-xl bg-[#D4AF37] text-[#05070B] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C] transition';
  btn.textContent = 'Recharger l’application';
  btn.addEventListener('click', () => window.location.reload());
  card.append(title, desc, btn);
  wrap.appendChild(card);
  root.replaceChildren(wrap);
}

function bootstrapApp(): void {
  const params = new URLSearchParams(window.location.search);
  if (params.get('mode') === 'xr') {
    document.body.classList.add('xr-mode');
    startLegacyXrScene();
    return;
  }

  const root = document.getElementById('root');
  if (!root) {
    throw new Error('Root container #root not found.');
  }

  try {
    updateManager.start();
    const updateBanner = createUpdateNotificationBanner();
    document.body.appendChild(updateBanner.element);

    const musicPlayer = new AmbientMusicPlayer();
    document.body.appendChild(musicPlayer.element);

    const app = new NovexiaSaasShell(root);
    void app.mount().catch((err) => {
      console.error('App startup error:', err);
      showFatalBootFallback(root);
    });

    window.addEventListener('beforeunload', () => {
      musicPlayer.dispose();
      updateBanner.dispose();
      updateManager.dispose();
      app.dispose();
    });
  } catch (err) {
    console.error('App bootstrap error:', err);
    showFatalBootFallback(root);
  }
}

function attemptOneShotCacheRecovery(reason: unknown): boolean {
  const msg = reason instanceof Error ? reason.message : String(reason ?? '');
  const looksLikeStaleModule =
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('does not provide an export named') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('error loading dynamically imported module');
  if (!looksLikeStaleModule) return false;
  try {
    const key = 'novexia_sw_recovery_once';
    if (window.sessionStorage.getItem(key) === '1') return false;
    window.sessionStorage.setItem(key, '1');
    const cleanupTasks: Array<Promise<unknown>> = [];
    if ('serviceWorker' in navigator) {
      cleanupTasks.push(
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister())))
          .catch(() => undefined),
      );
    }
    if ('caches' in window) {
      cleanupTasks.push(
        caches
          .keys()
          .then((keys) => Promise.all(keys.filter((k) => k.startsWith('novexia-')).map((k) => caches.delete(k))))
          .catch(() => undefined),
      );
    }
    void Promise.all(cleanupTasks).finally(() => window.location.reload());
    return true;
  } catch {
    return false;
  }
}

window.addEventListener('error', (e) => {
  attemptOneShotCacheRecovery(e.error ?? e.message);
});

window.addEventListener('unhandledrejection', (e) => {
  attemptOneShotCacheRecovery(e.reason);
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapApp, { once: true });
} else {
  bootstrapApp();
}
