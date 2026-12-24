import { readFileSync } from 'fs';
import { join } from 'path';

import { AUFNAHME_BITRATE, FRIST_AUFNAHME_MS } from '@/lib/frist';

const bildschirm = readFileSync(join(__dirname, '../../app/biometric-capture.tsx'), 'utf8');

test('jede Videoaufnahme nennt eine Bitrate', () => {
  const aufrufe = bildschirm.match(/= useVideoOutput\(\{[^}]*\}\)/g) ?? [];
  expect(aufrufe.length).toBe(1);
  for (const a of aufrufe) expect(a).toContain('targetBitRate: AUFNAHME_BITRATE');
});

test('die laengste Aufnahme kommt auch ueber eine langsame Verbindung rechtzeitig an', () => {
  const laengsteS = Number(/const BURST_MAX_DURATION_S = (\d+);/.exec(bildschirm)?.[1]);
  expect(laengsteS).toBeGreaterThan(0);
  const beiEinemMbitMs = (AUFNAHME_BITRATE * laengsteS) / 1_000;
  // Rund eine Minute bleibt dem Dienst zum Zerlegen und Vergleichen.
  expect(beiEinemMbitMs).toBeLessThanOrEqual(FRIST_AUFNAHME_MS - 60_000);
  // Weniger als 4 Mbit/s ist nicht gemessen.
  expect(AUFNAHME_BITRATE).toBeGreaterThanOrEqual(4_000_000);
});
