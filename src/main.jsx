import React from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { toast } from 'sonner';
import './styles/app.css';
import { App } from './ui-react/App.jsx';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
    </React.StrictMode>
  );
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const workers = navigator.serviceWorker;
  let updateRequested = false;
  workers.addEventListener('controllerchange', () => {
    if (updateRequested) window.location.reload();
  });

  function offerUpdate(worker) {
    if (!worker || !workers.controller) return;
    toast('小涛有新版本', {
      id: 'companion-update',
      description: '发完正在写的消息，再刷新应用。',
      duration: Infinity,
      action: {
        label: '刷新应用',
        onClick: () => {
          updateRequested = true;
          worker.postMessage({ type: 'SKIP_WAITING' });
        }
      }
    });
  }

  window.addEventListener('load', () => {
    workers.register('./sw.js').then((registration) => {
      offerUpdate(registration.waiting);
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed') offerUpdate(worker);
        });
      });
    }).catch(() => {});
  }, { once: true });
}
