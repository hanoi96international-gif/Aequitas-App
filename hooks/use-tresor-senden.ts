// Senden aus dem Tresor fuer eine Seite (lib/tresor.ts, ausTresorSenden):
// Frist, Ergebnis zeigen, dann das offene Senden freigeben (erledigt()).
// Die Tresor-Seite (app/tresor.tsx) nutzt es; jede weitere Seite, die aus
// dem Tresor sendet, nutzt dasselbe, damit der Schutz vor doppeltem Zahlen
// ueberall gleich gilt.
//
// Zu sehen ist die Seite, solange sie den Fokus der Navigation hat und die
// App im Vordergrund ist (AppState 'active'). Kommt das Ergebnis eines
// Sendens, waehrend ein anderer Bildschirm die Seite verdeckt oder die App im
// Hintergrund ist, wartet sein erledigt() hier, bis beides wieder gilt. Wird
// die Seite vorher geschlossen, ruft es niemand: Das offene Senden bleibt
// gemerkt (lib/tresor.ts).
import { useCallback, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { FRIST_MS } from '@/lib/frist';
import { withTimeout } from '@/lib/signer';
import { ausTresorSenden, type TresorErgebnis } from '@/lib/tresor';

// Senden: Biometrie, Nonce, Unterschrift und Einreichen. Nach dieser Frist
// reicht ausTresorSenden nichts mehr ein.
export const TRESOR_TIMEOUT_MS = 120_000;
// So lange wartet die Seite auf das Ergebnis: bis TRESOR_TIMEOUT_MS wird
// eingereicht, danach wartet ausTresorSenden hoechstens FRIST_MS auf die
// Kopfzeilen und FRIST_MS auf den Koerper der Antwort (lib/tresor.ts), dazu
// 5 s Spielraum. Danach ist der Ausgang unklar.
export const TRESOR_SEITE_MS = TRESOR_TIMEOUT_MS + 2 * FRIST_MS + 5_000;

/**
 * 'unklar': Die Frist der Seite ist um, oder etwas Unerwartetes ist
 * geschehen. Eingereicht sein kann die Ueberweisung trotzdem. Ein spaeteres
 * Ergebnis verwirft die Seite und ruft sein erledigt() nie; das offene Senden
 * bleibt gemerkt.
 */
export type TresorSendenErgebnis = TresorErgebnis | 'unklar';

/**
 * senden(an, wei, von, zeigen): sendet aus dem Tresor von (der Adresse, die
 * die Seite fuer diese Wallet zeigt) und ruft zeigen mit dem Ergebnis. Erst
 * danach, da die Seite das Ergebnis zeigt, gibt es das offene Senden frei
 * (erledigt()), sofort, wenn die Seite zu sehen ist, sonst, sobald sie wieder
 * zu sehen ist. Hoechstens FRIST_MS; bleibt der Eintrag, zahlt das naechste
 * Senden trotzdem nicht doppelt. Wirft zeigen selbst, ruft senden es noch
 * einmal mit 'unklar' und gibt nichts frei; wirft zeigen auch dann, endet
 * senden ohne weiteres Zeigen. senden endet erst danach und wirft nie.
 */
export function useTresorSenden(): {
  senden: (an: string, wei: bigint, von: string, zeigen: (r: TresorSendenErgebnis) => void) => Promise<void>;
} {
  const fokus = useRef(false);
  const wartet = useRef<(() => Promise<void>) | null>(null);
  const nachholen = useCallback((app: AppStateStatus) => {
    if (!fokus.current || app !== 'active') return;
    const erledigt = wartet.current;
    wartet.current = null;
    if (erledigt) void erledigt();
  }, []);
  useFocusEffect(
    useCallback(() => {
      fokus.current = true;
      nachholen(AppState.currentState);
      const abo = AppState.addEventListener('change', nachholen);
      return () => {
        fokus.current = false;
        abo.remove();
      };
    }, [nachholen]),
  );

  const senden = useCallback(async (an: string, wei: bigint, von: string, zeigen: (r: TresorSendenErgebnis) => void) => {
    try {
      const r = await withTimeout(ausTresorSenden(an, wei, { von, bis: Date.now() + TRESOR_TIMEOUT_MS }), TRESOR_SEITE_MS, 'frist');
      zeigen(r);
      if (r.erledigt) {
        if (fokus.current && AppState.currentState === 'active') await withTimeout(r.erledigt(), FRIST_MS, 'speicher').catch(() => undefined);
        else wartet.current = r.erledigt;
      }
    } catch {
      try {
        zeigen('unklar');
      } catch {
        // Auch das Zeigen von 'unklar' scheitert: Es bleibt nichts zu zeigen,
        // erledigt() laeuft nicht.
      }
    }
  }, []);

  return { senden };
}
