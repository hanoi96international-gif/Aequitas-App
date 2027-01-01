// Bezahlen und Empfangen mit Quantengeld, app-weit: startet den Lauf im
// Hintergrund (lib/quantenSHintergrund.ts), solange die App im Vordergrund und
// eine Wallet der App da ist, und gibt der Oberflaeche seinen Stand.
//
// Der Lauf fragt nie nach Biometrie oder Code. Das tut nur `entsperren`, und das
// ruft nur ein Knopf.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useWallet } from '@/contexts/WalletContext';
import { QuantenSFehler } from '@/lib/quantenS';
import { zahlungWege } from '@/lib/quantenSGeraet';
import { HINTERGRUND_LEER, hintergrundGedaechtnis, hintergrundStarten, type Hintergrund, type HintergrundStand } from '@/lib/quantenSHintergrund';
import { schluesselFehlt, standardUmgebung, type Umgebung } from '@/lib/quantenSInhaberin';
import { brauchtSchluessel, mitGemerktemSchluessel, zahlungLesen, type ZahlungWege } from '@/lib/quantenSZahlung';
import { lockWallet, unlockWallet } from '@/lib/wallet';

/** So lange darf die App nach einer Abfrage brauchen, um wieder im Vordergrund zu sein. */
export const ZURUECK_MS = 2000;
/** So lange wartet `entsperren` hoechstens auf die Person. */
export const ENTSPERREN_MS = 120_000;
/** Endet eine Abfrage des Geraets nie, haengen sich auch spaetere Aufrufe an sie; dann hilft nur ein Neustart der App. */
const ZU_LANGE = 'Das Geraet hat nicht geantwortet. Hilft ein zweiter Versuch nicht, die App bitte neu starten.';

interface Wert {
  stand: HintergrundStand;
  /** Umgebung und Wege fuer die Knoepfe der Oberflaeche; u merkt sich den Schluessel des Tokens. */
  u: Umgebung;
  wege: ZahlungWege;
  /**
   * Fragt ab, was der Lauf braucht, und stoesst ihn an. Lehnt die Person ab, wirft es
   * sofort, und ebenso, wenn die App danach nicht binnen ZURUECK_MS wieder im
   * Vordergrund ist (dann ist die Wallet wieder gesperrt). Ist die eigene Zahlung nicht
   * lesbar, entsperrt es die Wallet trotzdem (zum Empfangen); den Fehler meldet der
   * Lauf. Laeuft es schon, gilt dieselbe Abfrage.
   *
   * Antwortet die Person nicht binnen ENTSPERREN_MS, wirft es; ist die App dann nicht
   * im Vordergrund, haelt der Lauf an wie sonst im Hintergrund. Die Abfrage des
   * Geraets laesst sich nicht zuruecknehmen. Steht sie noch offen, wartet der naechste
   * Aufruf auf sie, statt ein zweites Mal zu fragen. Kommt die Antwort, wenn niemand
   * mehr wartet, folgt keine weitere Abfrage; war es die der Wallet, ist die Wallet
   * offen, wie nach jedem Entsperren.
   */
  entsperren: () => Promise<void>;
  anstossen: () => void;
}

const Ctx = createContext<Wert | null>(null);

const imVordergrund = () => AppState.currentState === 'active';

/** Wartet, bis die App wieder im Vordergrund ist, hoechstens ZURUECK_MS. */
function zurueck(): Promise<boolean> {
  if (imVordergrund()) return Promise.resolve(true);
  return new Promise((ok) => {
    const ende = () => {
      clearTimeout(uhr);
      sub.remove();
      ok(imVordergrund());
    };
    const uhr = setTimeout(ende, ZURUECK_MS);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') ende();
    });
  });
}

export function QuantengeldProvider({ children }: { children: React.ReactNode }) {
  const { address, mode } = useWallet();
  const [m] = useState(() => mitGemerktemSchluessel(standardUmgebung()));
  const wege = useMemo(() => zahlungWege(m.u), [m]);
  const [stand, setStand] = useState(HINTERGRUND_LEER);
  const gedaechtnis = useRef(hintergrundGedaechtnis());
  const lauf = useRef<Hintergrund | null>(null);
  /** Darauf wartet gerade jemand. */
  const abfrage = useRef<Promise<void> | null>(null);
  /** Die Abfrage am Geraet; sie kann laenger dauern, als jemand auf sie wartet. */
  const geraet = useRef<Promise<void> | null>(null);
  const wallet = mode === 'local' ? address : null;

  const anhalten = useCallback(() => {
    lauf.current?.stop();
    lauf.current = null;
    m.leeren();
  }, [m]);

  useEffect(() => {
    setStand(HINTERGRUND_LEER);
    gedaechtnis.current = hintergrundGedaechtnis();
    const starten = () => {
      if (wallet) lauf.current ??= hintergrundStarten({ ...wege, adresse: wallet, still: m.still, leeren: m.leeren, melden: setStand, gedaechtnis: gedaechtnis.current });
    };
    if (imVordergrund()) starten();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') starten();
      // Eine Abfrage nimmt der App kurz den Vordergrund; danach entscheidet `entsperren`.
      // Den Schluessel vergisst es auch, wenn ohne Wallet der App nichts laeuft.
      else if (!abfrage.current) anhalten();
    });
    return () => {
      sub.remove();
      anhalten();
    };
  }, [wallet, m, wege, anhalten]);

  const abfragen = useCallback(async () => {
    let da = false;
    try {
      // Der Schluessel des Tokens zuerst: Seine Abfrage nimmt der App den
      // Vordergrund, und dabei sperrt sich die Wallet (lib/wallet.ts).
      const z = await zahlungLesen(m.u).catch(() => null);
      const wartet = Object.values(gedaechtnis.current.stand.gesperrt).includes('schluessel');
      // Liegt nachweislich keiner im Geraet, weiss es der Lauf danach auch und macht damit weiter.
      if (wartet || brauchtSchluessel(z)) await schluesselFehlt(m.u);
      if (!abfrage.current) throw new QuantenSFehler(ZU_LANGE, 'geraet'); // Niemand wartet mehr: nicht noch einmal fragen.
      await unlockWallet();
    } finally {
      da = await zurueck();
      if (!da) {
        anhalten();
        lockWallet();
      }
    }
    if (!da) throw new Error('Die App war nach der Abfrage nicht im Vordergrund, die Wallet ist wieder gesperrt');
    lauf.current?.anstossen();
  }, [m, anhalten]);
  const entsperren = useCallback(() => {
    if (abfrage.current) return abfrage.current;
    geraet.current ??= abfragen().finally(() => {
      geraet.current = null;
    });
    let uhr: ReturnType<typeof setTimeout>;
    const frist = new Promise<never>((_, nein) => {
      uhr = setTimeout(() => nein(new QuantenSFehler(ZU_LANGE, 'geraet')), ENTSPERREN_MS);
    });
    abfrage.current = Promise.race([geraet.current, frist]).finally(() => {
      clearTimeout(uhr);
      abfrage.current = null;
      if (!imVordergrund()) anhalten(); // Solange jemand wartet, haelt der Horcher nicht an.
    });
    return abfrage.current;
  }, [abfragen, anhalten]);

  const anstossen = useCallback(() => lauf.current?.anstossen(), []);
  const wert = useMemo(() => ({ stand, u: m.u, wege, entsperren, anstossen }), [stand, m, wege, entsperren, anstossen]);
  return <Ctx.Provider value={wert}>{children}</Ctx.Provider>;
}

export function useQuantengeld(): Wert {
  const w = useContext(Ctx);
  if (!w) throw new Error('useQuantengeld ohne QuantengeldProvider');
  return w;
}
