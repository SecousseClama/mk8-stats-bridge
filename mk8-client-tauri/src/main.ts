import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// ── DOM refs ──────────────────────────────────────────────
const watcherStatus = document.getElementById('watcherStatus')!;
const statusBadge = document.getElementById('statusBadge')!;
const eventLog = document.getElementById('eventLog')!;
const sentCountEl = document.getElementById('sentCount')!;
const panel = document.getElementById('watcherPanel')!;

let sentCount = 0;

// ── Helpers ───────────────────────────────────────────────
function setWatcherStatus(text: string, state: 'running' | 'stopped' | 'error' | 'idle') {
  watcherStatus.textContent = text;
  watcherStatus.className = `status-value status-${state}`;
  statusBadge.className = `toggle-badge badge-${state}`;
}

function addEvent(msg: string) {
  const div = document.createElement('div');
  div.className = 'event-item';
  const time = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  div.innerHTML = `<span class="event-time">${time}</span> ${msg}`;
  eventLog.prepend(div);
  // Keep max 30 events
  while (eventLog.children.length > 30) {
    eventLog.removeChild(eventLog.lastChild!);
  }
}

// ── Panel toggle ──────────────────────────────────────────
document.getElementById('panelToggle')?.addEventListener('click', () => {
  panel.classList.toggle('collapsed');
});

document.getElementById('minimizePanel')?.addEventListener('click', () => {
  panel.classList.add('collapsed');
});

// ── Watcher controls ──────────────────────────────────────
document.getElementById('startWatcherBtn')?.addEventListener('click', async () => {
  try {
    await invoke('start_watcher');
    setWatcherStatus('En cours...', 'running');
    addEvent('🟢 Watcher démarré');
  } catch (e: any) {
    setWatcherStatus('Erreur: ' + (e?.message || e), 'error');
    addEvent('🔴 Erreur démarrage: ' + (e?.message || e));
  }
});

document.getElementById('stopWatcherBtn')?.addEventListener('click', async () => {
  try {
    await invoke('stop_watcher');
    setWatcherStatus('Arrêté', 'stopped');
    addEvent('🔴 Watcher arrêté');
  } catch (e: any) {
    setWatcherStatus('Erreur: ' + (e?.message || e), 'error');
  }
});

document.getElementById('refreshBtn')?.addEventListener('click', async () => {
  await refreshStatus();
});

// ── Status polling ────────────────────────────────────────
async function refreshStatus() {
  try {
    const status = await invoke<string>('watcher_status');
    if (status === 'running') {
      setWatcherStatus('Actif ✅', 'running');
    } else {
      setWatcherStatus('Arrêté', 'stopped');
    }
  } catch {
    setWatcherStatus('Non connecté', 'idle');
  }
}

// ── Watcher events from Rust ──────────────────────────────
listen('watcher-event', (ev) => {
  const msg = String(ev.payload || '');

  if (msg.startsWith('sent')) {
    sentCount++;
    sentCountEl.textContent = String(sentCount);
    const raceKey = msg.replace('sent ', '');
    addEvent(`✅ Course envoyée: <strong>${raceKey}</strong>`);
    setWatcherStatus('Actif ✅', 'running');
  } else if (msg.startsWith('error')) {
    addEvent(`⚠️ ${msg}`);
    setWatcherStatus('Erreur', 'error');
  } else if (msg === 'app-ready') {
    addEvent('🚀 Application prête');
  } else {
    addEvent(msg);
  }
});

// ── Init ──────────────────────────────────────────────────
setWatcherStatus('Initialisation...', 'idle');
addEvent('🚀 MK8 Client démarré');

// Auto-start watcher and refresh status
(async () => {
  await refreshStatus();
  // Auto-start watcher on launch
  try {
    await invoke('start_watcher');
    setWatcherStatus('Actif ✅', 'running');
    addEvent('🟢 Watcher auto-démarré');
  } catch (e: any) {
    const msg = String(e?.message || e || '');
    if (msg.includes('LOG_DIR_NOT_FOUND')) {
      addEvent('⚠️ Dossier de logs Ryujinx introuvable');
      setWatcherStatus('Dossier logs manquant', 'error');
      // Prompt user to pick the folder
      try {
        const path = await invoke<string>('pick_log_dir');
        addEvent(`📁 Dossier sélectionné: ${path}`);
        // Retry start
        await invoke('start_watcher');
        setWatcherStatus('Actif ✅', 'running');
        addEvent('🟢 Watcher démarré');
      } catch (pickErr: any) {
        const pickMsg = String(pickErr?.message || pickErr || '');
        if (pickMsg.includes('cancelled')) {
          addEvent('❌ Sélection annulée — le watcher ne peut pas démarrer');
          setWatcherStatus('Dossier logs requis', 'error');
        } else {
          addEvent('🔴 Erreur: ' + pickMsg);
          setWatcherStatus('Erreur', 'error');
        }
      }
    } else {
      addEvent('⚡ Watcher: ' + msg);
    }
  }
})();

// Poll status every 10s
setInterval(refreshStatus, 10000);

// ── Listen to tray menu actions ───────────────────────────
listen('tray-action', async (ev) => {
  const action = String(ev.payload || '');
  if (action === 'start_watcher') {
    try {
      await invoke('start_watcher');
      setWatcherStatus('Actif ✅', 'running');
      addEvent('🟢 Watcher démarré (via tray)');
    } catch (e: any) {
      addEvent('🔴 Erreur: ' + (e?.message || e));
    }
  } else if (action === 'stop_watcher') {
    try {
      await invoke('stop_watcher');
      setWatcherStatus('Arrêté', 'stopped');
      addEvent('🔴 Watcher arrêté (via tray)');
    } catch (e: any) {
      addEvent('🔴 Erreur: ' + (e?.message || e));
    }
  }
});
