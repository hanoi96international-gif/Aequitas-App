// Der Eintrag der eigenen Zahlung mit Quantengeld, wie ihn das Geraet haelt: fuer
// die Seite „Bezahlen“ und den Wallet-Tab, damit beide dasselbe sagen.
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { useQuantengeld } from '@/contexts/QuantengeldContext';
import { fehlerAngabe, type FehlerAngabe } from '@/lib/quantenSFehlerText';
import { ZahlungVerloren, zahlungLesen, type Zahlung } from '@/lib/quantenSZahlung';

/** undefined: noch nicht gelesen; null: keine; 'unlesbar': beschaedigt. */
export type ZahlungEintrag = Zahlung | null | 'unlesbar' | undefined;

/**
 * Liest nach jeder Runde des Laufs im Hintergrund, nach der Rueckkehr der App in den
 * Vordergrund und nach neuLesen(). Scheitert das Lesen, steht der Grund in fehler,
 * und der letzte Eintrag gilt weiter.
 */
export function useZahlung(): { zahlung: ZahlungEintrag; fehler: FehlerAngabe | null; neuLesen: () => void } {
  const { stand, u } = useQuantengeld();
  const [zahlung, setZahlung] = useState<ZahlungEintrag>(undefined);
  const [fehler, setFehler] = useState<FehlerAngabe | null>(null);
  const [gelesen, setGelesen] = useState(0);
  const neuLesen = useCallback(() => setGelesen((n) => n + 1), []);

  useEffect(() => {
    let weg = false;
    zahlungLesen(u).then(
      (z) => {
        if (weg) return;
        setZahlung(z);
        setFehler(null);
      },
      (e) => {
        if (weg) return;
        if (e instanceof ZahlungVerloren) setZahlung('unlesbar');
        else setFehler(fehlerAngabe(e));
      },
    );
    return () => {
      weg = true;
    };
  }, [u, stand, gelesen]);

  // Im Hintergrund ruht der Lauf; danach ist womoeglich verfallen, was noch dasteht.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') neuLesen();
    });
    return () => sub.remove();
  }, [neuLesen]);

  return { zahlung, fehler, neuLesen };
}
