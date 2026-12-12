// Profile page → AI Settings → "Job sites": opt in to automatic detection on
// ATS hosts. Each toggle requests or removes that ATS's optional host
// permission; the service worker registers content scripts to match
// (src/background/injection/atsRegistration.ts).
import { ATS_SOURCES, type AtsSource } from '../core/sources/atsHosts';

async function setEnabled(source: AtsSource, enabled: boolean): Promise<boolean> {
  const origins = [...source.origins];
  if (enabled) return chrome.permissions.request({ origins });
  await chrome.permissions.remove({ origins });
  return false;
}

function renderRow(source: AtsSource): HTMLElement {
  const row = document.createElement('label');
  row.className = 'ats-site';

  const box = document.createElement('input');
  box.type = 'checkbox';
  box.dataset.ats = source.id;

  const name = document.createElement('span');
  name.className = 'ats-site-name';
  name.textContent = source.label;

  const hosts = document.createElement('span');
  hosts.className = 'ats-site-hosts';
  hosts.textContent = source.hosts;

  row.append(box, name, hosts);

  void chrome.permissions.contains({ origins: [...source.origins] }).then((granted) => {
    box.checked = granted;
  });
  box.addEventListener('change', () => {
    const wanted = box.checked;
    box.disabled = true;
    setEnabled(source, wanted)
      .then((granted) => {
        box.checked = granted;
      })
      .catch(() => {
        box.checked = !wanted;
      })
      .finally(() => {
        box.disabled = false;
      });
  });
  return row;
}

export default defineUnlistedScript(() => {
  const root = document.getElementById('atsSites');
  if (!root) return;
  root.replaceChildren(...ATS_SOURCES.map(renderRow));
});
