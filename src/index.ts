import { NovexiaSaasShell } from './ui/saasShell.ts';
import { updateManager } from './services/updateManager.ts';
import { createUpdateNotificationBanner } from './ui/updateUi.ts';
import { startLegacyXrScene } from './xr/legacyScene.ts';

document.addEventListener('DOMContentLoaded', () => {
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
  updateManager.start();
  const updateBanner = createUpdateNotificationBanner();
  document.body.appendChild(updateBanner.element);

  const app = new NovexiaSaasShell(root);
  void app.mount();

  window.addEventListener('beforeunload', () => {
    updateBanner.dispose();
    updateManager.dispose();
    app.dispose();
  });
});
