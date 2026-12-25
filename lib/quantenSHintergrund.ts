// Quantengeld: Bezahlen und Empfangen, ohne dass jemand etwas antippt (QA3c).
//
// Solange die App im Vordergrund und die Wallet entsperrt ist, laeuft hier eine
// Schleife mit drei Teilen, nacheinander:
//   empfang   den Kasten leeren (lib/quantenSBriefe.ts) und einloesen, was im
//             Eingang liegt (lib/quantenSEmpfang.ts)
//   zahlung   die eigene, schon freigegebene Zahlung weiterfuehren
//             (lib/quantenSZahlung.ts)
//   pfand     faellige Pfaender zurueckholen (pfaenderHolen in lib/quantenSInhaberin.ts)
//
// Freigeben, erneuern, zurueckholen und abbrechen kann nur die Person; das ruft
// die Oberflaeche. Hier wird nie gefragt: Ist die Wallet oder der Schluessel des
// Tokens gesperrt, meldet der Teil `gesperrt` und wartet auf anstossen().
//
// GRENZEN: nie zwei Runden zugleich; je Teil ein Abstand von KURZ_MS, solange
// etwas laeuft, sonst LANG_MS (pfand: PFAND_MS); nach Fehlern doppelt so lange,
// hoechstens FEHLER_MAX_MS. Ein Teil, der scheitert, haelt die anderen nicht auf.

import { WalletGesperrt } from './quantenSAutomatik';
import { QuantenSFehler, fehlerMeldung, type QuantenSArt } from './quantenS';
import { briefeHolen } from './quantenSBriefe';
import { empfangRunde, type EmpfangRunde } from './quantenSEmpfang';
import { pfaenderHolen, type Umgebung } from './quantenSInhaberin';
import { SchluesselGesperrt, zahlungLesen, zahlungRunde, type ZahlungSchritt, type ZahlungWege } from './quantenSZahlung';

export const KURZ_MS = 15_000;
export const LANG_MS = 60_000;
export const PFAND_MS = 3_600_000;
export const FEHLER_MAX_MS = 600_000;

export const TEILE = ['empfang', 'zahlung', 'pfand'] as const;
export type Teil = (typeof TEILE)[number];

export interface HintergrundStand {
  /** Zahlungen an diese Wallet, die noch nicht eingeloest sind */
  offen: EmpfangRunde['offen'];
  /** der letzte Schritt der eigenen Zahlung; null = keine */
  zahlung: ZahlungSchritt | null;
  /** Teile, die auf die Person warten: Wallet oder Schluessel ist gesperrt */
  gesperrt: Teil[];
  /** letzter Fehler je Teil, mit seiner Art, wenn er eine hat (QuantenSFehler); nach der naechsten Runde ohne Fehler ist er weg */
  fehler: Partial<Record<Teil, { text: string; art?: QuantenSArt }>>;
}

export const HINTERGRUND_LEER: HintergrundStand = { offen: [], zahlung: null, gesperrt: [], fehler: {} };

export interface HintergrundWege extends ZahlungWege {
  /** Umgebung, die nie fragt (still in mitGemerktemSchluessel, lib/quantenSZahlung.ts) */
  u: Umgebung;
  /** vergisst den gemerkten Schluessel */
  leeren: () => void;
  /** nach jedem Teil; der Stand gilt fuer die Anzeige */
  melden: (s: HintergrundStand) => void;
}

export interface Hintergrund {
  /** Alle Teile gleich noch einmal, etwa nach dem Entsperren oder Freigeben. Waehrend einer Runde: danach, hoechstens einmal. */
  anstossen: () => void;
  /** Endet nach dem laufenden Teil (jeder Schritt sichert vor dem Senden und laesst sich fortsetzen); danach meldet es nichts mehr. */
  stop: () => void;
  fertig: Promise<void>;
}

export function hintergrundStarten(w: HintergrundWege): Hintergrund {
  const { ablage } = w.u;
  if (!ablage) throw new Error('keine Ablage fuer den Hintergrund');
  let s = HINTERGRUND_LEER;
  let ende = false;
  let wecken: () => void = () => {};
  const setze = (neu: Partial<HintergrundStand>) => {
    s = { ...s, ...neu };
  };

  /** Je Teil: eine Runde. Ergebnis: Millisekunden bis zur naechsten. */
  const teile: Record<Teil, () => Promise<number>> = {
    empfang: async () => {
      const b = await briefeHolen({ ...w.u, ablage }, w.wallet);
      const { offen } = await empfangRunde(w.u, w);
      setze({ offen });
      return b.mehr || offen.length > 0 ? KURZ_MS : LANG_MS;
    },
    zahlung: async () => {
      if ((await zahlungLesen(w.u)) === null) {
        setze({ zahlung: null });
        return LANG_MS;
      }
      const weiter = await zahlungRunde(w.u, w, (zahlung) => setze({ zahlung }), w.leeren)();
      return weiter === 'weiter' ? KURZ_MS : LANG_MS;
    },
    pfand: async () => {
      await pfaenderHolen(w.u);
      return PFAND_MS;
    },
  };
  /** Wann der Teil wieder dran ist, und wie lang seine Pause dafuer sein sollte. */
  const ab: Record<Teil, number> = { empfang: 0, zahlung: 0, pfand: 0 };
  const dauer: Record<Teil, number> = { empfang: 0, zahlung: 0, pfand: 0 };
  const inFolge: Record<Teil, number> = { empfang: 0, zahlung: 0, pfand: 0 };

  // Weiter vorn, als seine Pause reicht: Die Uhr wurde zurueckgestellt.
  const faellig = (t: Teil): boolean => ab[t] <= w.u.jetzt() || ab[t] > w.u.jetzt() + dauer[t];

  const einTeil = async (t: Teil): Promise<void> => {
    const { [t]: _, ...fehler } = s.fehler;
    const gesperrt = s.gesperrt.filter((x) => x !== t);
    let pause: number;
    ab[t] = Infinity; // anstossen waehrend der Runde setzt es auf 0
    try {
      pause = await teile[t]();
      inFolge[t] = 0;
      setze({ fehler, gesperrt });
    } catch (e) {
      if (e instanceof WalletGesperrt || e instanceof SchluesselGesperrt) {
        pause = LANG_MS;
        setze({ fehler, gesperrt: [...gesperrt, t] });
      } else {
        pause = Math.min(FEHLER_MAX_MS, KURZ_MS * 2 ** ++inFolge[t]);
        setze({ fehler: { ...fehler, [t]: { text: fehlerMeldung(e), art: e instanceof QuantenSFehler ? e.art : undefined } }, gesperrt });
      }
    }
    dauer[t] = pause;
    ab[t] = Math.min(ab[t], w.u.jetzt() + pause);
    if (!ende) w.melden(s);
  };

  const schleife = async (): Promise<void> => {
    while (!ende) {
      for (const t of TEILE) if (!ende && faellig(t)) await einTeil(t);
      const pause = Math.min(...TEILE.map((t) => ab[t])) - w.u.jetzt();
      if (ende || TEILE.some(faellig)) continue;
      await new Promise<void>((weiter) => {
        const uhr = setTimeout(weiter, pause);
        wecken = () => {
          clearTimeout(uhr);
          weiter();
        };
      });
    }
  };
  return {
    anstossen: () => {
      for (const t of TEILE) ab[t] = 0;
      wecken();
    },
    stop: () => {
      ende = true;
      wecken();
    },
    fertig: schleife(),
  };
}
