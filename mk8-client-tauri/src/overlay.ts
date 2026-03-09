import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

const mmrValue = document.getElementById('mmrValue')!;
const rankLabel = document.getElementById('rankLabel')!;
const deltaRow = document.getElementById('deltaRow')!;
const deltaValue = document.getElementById('deltaValue')!;

let previousMmr: number | null = null;
let displayedMmr: number | null = null;
let animFrame: number | null = null;

// ── Animate MMR counter ───────────────────────────────
function animateMmr(from: number, to: number, duration = 800) {
  if (animFrame) cancelAnimationFrame(animFrame);
  const start = performance.now();
  const diff = to - from;

  function tick(now: number) {
    const elapsed = now - start;
    const t = Math.min(elapsed / duration, 1);
    // ease-out cubic
    const ease = 1 - Math.pow(1 - t, 3);
    const current = Math.round(from + diff * ease);
    mmrValue.textContent = String(current);
    if (t < 1) {
      animFrame = requestAnimationFrame(tick);
    } else {
      mmrValue.textContent = String(to);
      animFrame = null;
    }
  }

  animFrame = requestAnimationFrame(tick);
}

async function fetchMmr() {
  try {
    const json = await invoke<string>('fetch_player_mmr');
    const data = JSON.parse(json);
    const players: Array<{ name: string; mmr: number; rankLabel?: string }> = data.players || [];

    if (players.length === 0) {
      mmrValue.className = 'mmr-value';
      mmrValue.textContent = '—';
      rankLabel.textContent = '';
      return;
    }

    const player = players[0];
    const mmr = Math.round(player.mmr);

    mmrValue.className = 'mmr-value';
    rankLabel.textContent = player.rankLabel || '';

    // Animate counter if value changed
    if (displayedMmr !== null && displayedMmr !== mmr) {
      animateMmr(displayedMmr, mmr);
    } else if (displayedMmr === null) {
      // First load, just set directly
      mmrValue.textContent = String(mmr);
    }
    // If same value, keep current display (no flicker)

    // Show delta only if MMR actually changed
    if (previousMmr !== null) {
      const diff = mmr - previousMmr;
      if (diff !== 0) {
        deltaRow.classList.remove('hidden');
        deltaValue.textContent = String(Math.abs(diff));
        if (diff > 0) {
          deltaValue.className = 'delta-value delta-positive';
        } else {
          deltaValue.className = 'delta-value delta-negative';
        }
        // Auto-hide delta after 15s
        setTimeout(() => deltaRow.classList.add('hidden'), 15000);
      }
      // diff === 0 → don't show anything
    }

    previousMmr = mmr;
    displayedMmr = mmr;
  } catch (e) {
    mmrValue.className = 'mmr-value error';
    mmrValue.textContent = '✕';
    console.error('MMR fetch error:', e);
  }
}

// ── Ryujinx focus detection ───────────────────────────
let overlayVisible = false;

async function pollRyujinxFocus() {
  try {
    const focused = await invoke<boolean>('is_ryujinx_focused');
    if (focused && !overlayVisible) {
      await invoke('show_overlay');
      overlayVisible = true;
    } else if (!focused && overlayVisible) {
      await invoke('hide_overlay');
      overlayVisible = false;
    }
  } catch {
    // If command fails, keep current state
  }
}

// Poll focus every 500ms
setInterval(pollRyujinxFocus, 500);
pollRyujinxFocus();

// ── Listen for race-sent events ───────────────────────
listen('watcher-event', (ev) => {
  const msg = String(ev.payload || '');
  if (msg.startsWith('✅ sent') || msg.startsWith('sent')) {
    setTimeout(fetchMmr, 3000);
  }
});

// ── Initial fetch + periodic refresh ──────────────────
fetchMmr();
setInterval(fetchMmr, 60_000);
