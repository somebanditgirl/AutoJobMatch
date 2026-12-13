// The service worker's logger: console plus the persisted, redacted ring
// buffer. Import `log` (or log.child('scope')) instead of calling console.
import { consoleSink, createLogger } from '../../shared/logger';
import { dataDb } from '../../storage/dataDb';
import { clearLog, exportLog, logStoreSink, type DebugExport } from './logStore';

export const log = createLogger('bg', { sinks: [consoleSink, logStoreSink(dataDb())] });

export function exportDebugLog(): Promise<DebugExport> {
  return exportLog(dataDb(), chrome.runtime.getManifest().version);
}

export function clearDebugLog(): Promise<void> {
  return clearLog(dataDb());
}
