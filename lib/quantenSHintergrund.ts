// Quantengeld: Bezahlen und Empfangen, ohne dass jemand etwas antippt (QA3c).
//
// Solange die App im Vordergrund ist, laeuft hier eine Schleife mit fuenf Teilen,
// nacheinander:
//   schnell   laufende Zahlungen mit einem Token aus dem Vorrat (zahlungenRunde in
//             lib/quantenSZahlLauf.ts)
//   empfang   den Kasten leeren (lib/quantenSBriefe.ts) und einloesen, was im
//             Eingang liegt (lib/quantenSEmpfang.ts)
//   zahlung   die eigene, schon freigegebene Zahlung weiterfuehren
//             (lib/quantenSZahlung.ts)
//   vorrat    Token fuer Zahlungen vorbereiten und nachfuellen (vorratRunde ebenda)
//   pfand     faellige Pfaender zurueckholen (pfaenderHolen in lib/quantenSInhaberin.ts)
//
// Freigeben, erneuern, zurueckholen und abbrechen kann nur die Person; das ruft
// die Oberflaeche. Hier wird nie gefragt: Braucht ein Teil die Wallet oder den
// Schluessel des Tokens und ist er gesperrt, meldet er in `gesperrt`, was ihm
// fehlt. Er versucht es alle LANG_MS wieder und gleich nach anstossen(). Was
// beides nicht braucht, laeuft auch mit gesperrter Wallet.
//
// GRENZEN: nie zwei Runden eines Laufs zugleich; je Teil ein Abstand von KURZ_MS,
// solange etwas laeuft, sonst LANG_MS (pfand: PFAND_MS). Im Teil schnell sind es
// SCHNELL_MS, solange eine Zahlung vorgelegt oder nach dem Offenlegen gebucht wird;
// dazwischen wartet sie etwa fuenf Minuten, bis die Vorlage endgueltig ist. Laeuft etwas
// laenger als SCHNELL_MAX Runden (schnell: ZAHLUNG_MAX, das reicht fuer die 30 Minuten
// einer Vorlage), gilt auch dafuer LANG_MS, bis es fertig ist oder die Person
// anstoesst: Ein Knoten, der immer mehr Briefe meldet, haelt das Geraet nicht im
// schnellen Takt. Nach Fehlern wartet ein Teil doppelt so lange wie zuvor, hoechstens
// FEHLER_MAX_MS. Ein Teil, der scheitert, haelt die anderen nicht auf. Ein neuer
// Lauf (die App war kurz weg) setzt Takt und Stand des vorigen fort; auf jeden Teil
// ausser pfand wartet er hoechstens KURZ_MS nach dessen letztem Beginn.

import { WalletGesperrt } from './quantenSAutomatik';
import { QuantenSFehler, fehlerMeldung, knotenText, type QuantenSArt } from './quantenS';
import { briefeHolen } from './quantenSBriefe';
import { empfangRunde, type EmpfangRunde } from './quantenSEmpfang';
import { pfaenderHolen } from './quantenSInhaberin';
import { vorratRunde, zahlungenRunde, type VorratLauf } from './quantenSZahlLauf';
import type { ZahlSchritt } from './quantenSZahlen';
import { SchluesselGesperrt, zahlungLesen, zahlungRunde, type StilleUmgebung, type ZahlungSchritt, type ZahlungWege } from './quantenSZahlung';

export const SCHNELL_MS = 4_000;
export const KURZ_MS = 15_000;
export const LANG_MS = 60_000;
export const PFAND_MS = 3_600_000;
export const FEHLER_MAX_MS = 600_000;
export const SCHNELL_MAX = 20;
export const ZAHLUNG_MAX = 120;

export const TEILE = ['schnell', 'empfang', 'zahlung', 'vorrat', 'pfand'] as const;
export type Teil = (typeof TEILE)[number];

export interface HintergrundStand {
  /** Zahlungen an diese Wallet, die noch nicht eingeloest sind */
  offen: EmpfangRunde['offen'];
  /** der letzte Schritt der eigenen Zahlung; null = keine */
  zahlung: ZahlungSchritt | null;
  /** der letzte Schritt jeder Zahlung aus dem Vorrat, die in der letzten Runde lief */
  schnell: ZahlSchritt[];
  /** die letzte Runde fuer den Vorrat; null = es war nichts zu tun */
  vorrat: VorratLauf | null;
  /** Teile, die auf die Person warten, und was ihnen fehlt: die Wallet oder der Schluessel des Tokens */
  gesperrt: Partial<Record<Teil, 'wallet' | 'schluessel'>>;
  /** letzter Fehler je Teil (hoechstens 200 Zeichen), mit seiner Art, wenn er eine hat (QuantenSFehler); nach der naechsten Runde ohne Fehler ist er weg */
  fehler: Partial<Record<Teil, { text: string; art?: QuantenSArt }>>;
}

export const HINTERGRUND_LEER: HintergrundStand = { offen: [], zahlung: null, schnell: [], vorrat: null, gesperrt: {}, fehler: {} };

interface Takt {
  /** Wann der Teil wieder dran ist, und wie lang seine Pause dafuer sein sollte */
  ab: number;
  dauer: number;
  /** Beginn der letzten Runde */
  zuletzt: number;
  /** Fehler und schnelle Runden in Folge */
  fehler: number;
  schnell: number;
}

/** Was von einem Lauf zum naechsten bleibt, nur im Arbeitsspeicher; je Wallet eines. */
export interface HintergrundGedaechtnis {
  stand: HintergrundStand;
  takt: Record<Teil, Takt>;
}

export function hintergrundGedaechtnis(): HintergrundGedaechtnis {
  const neu = (): Takt => ({ ab: 0, dauer: 0, zuletzt: -Infinity, fehler: 0, schnell: 0 });
  return { stand: HINTERGRUND_LEER, takt: { schnell: neu(), empfang: neu(), zahlung: neu(), vorrat: neu(), pfand: neu() } };
}

export interface HintergrundWege extends ZahlungWege {
  /** Adresse der Wallet der App */
  adresse: string;
  /** gibt dem Lauf seine eigene Umgebung, die nie fragt (mitGemerktemSchluessel, lib/quantenSZahlung.ts) */
  still: () => StilleUmgebung;
  /** vergisst den gemerkten Schluessel */
  leeren: () => void;
  /** nach jedem Teil; der Stand gilt fuer die Anzeige */
  melden: (s: HintergrundStand) => void;
  gedaechtnis: HintergrundGedaechtnis;
}

export interface Hintergrund {
  /** Alle Teile gleich noch einmal, etwa nach dem Entsperren oder Freigeben. Waehrend einer Runde: danach, hoechstens einmal. */
  anstossen: () => void;
  /**
   * Beginnt keinen Teil mehr und meldet nichts mehr. Der laufende Teil bekommt weder
   * Wallet noch Schluessel mehr: Braucht er sie noch einmal, hoert er dort auf. Was er
   * schon hat, benutzt er zu Ende (hoechstens die Wartezeiten auf Knoten und Validator).
   * Das ist so gewollt, auch wenn die Person die Wallet wechselt oder entfernt: Er fuehrt
   * nur fort, was sie freigegeben hat oder was eingegangen ist, und sichert jeden Schritt,
   * bevor er sendet; mittendrin aufzuhoeren naehme nichts zurueck.
   */
  stop: () => void;
  fertig: Promise<void>;
}

export function hintergrundStarten({ still, leeren, melden, gedaechtnis: g, adresse, ...wege }: HintergrundWege): Hintergrund {
  const { u, ende: schliessen } = still();
  const { ablage } = u;
  if (!ablage) throw new Error('keine Ablage fuer den Hintergrund');
  let ende = false;
  let wecken: () => void = () => {};
  const w: ZahlungWege = {
    ...wege,
    wallet: {
      entsperren: async () => {
        if (ende) throw new WalletGesperrt();
        return wege.wallet.entsperren();
      },
    },
  };
  const setze = (neu: Partial<HintergrundStand>) => {
    if (!ende) g.stand = { ...g.stand, ...neu };
  };

  /** Je Teil: eine Runde. Ergebnis: Millisekunden bis zur naechsten. */
  const teile: Record<Teil, () => Promise<number>> = {
    schnell: async () => {
      const l = await zahlungenRunde(u, w, adresse, (schnell) => setze({ schnell }));
      // Besteht eine Messung nicht, gibt es bis zum Ende der Laufzeit nichts zu tun, und ein Urteil muss nur noch stehen bleiben.
      const laeuft = l.filter((e) => e.weiter === 'warten' && !e.token.durchgefallen && e.token.stand !== 'beendet');
      if (laeuft.length === 0) return LANG_MS;
      return laeuft.some((e) => e.lage === 'ohne_vorlage' || e.lage === 'offengelegt') ? SCHNELL_MS : KURZ_MS;
    },
    empfang: async () => {
      const b = await briefeHolen({ ...u, ablage }, w.wallet);
      const { offen } = await empfangRunde(u, w);
      setze({ offen });
      return b.mehr || offen.length > 0 ? KURZ_MS : LANG_MS;
    },
    zahlung: async () => {
      if ((await zahlungLesen(u)) === null) {
        setze({ zahlung: null });
        return LANG_MS;
      }
      const vergessen = () => {
        if (!ende) leeren();
      };
      const weiter = await zahlungRunde(u, w, (zahlung) => setze({ zahlung }), vergessen)();
      return weiter === 'weiter' ? KURZ_MS : LANG_MS;
    },
    vorrat: async () => {
      const l = await vorratRunde(u, w, adresse, (x) => setze({ vorrat: x.mehr || x.gescheitert.length > 0 ? x : null }));
      return l.mehr ? KURZ_MS : LANG_MS;
    },
    pfand: async () => {
      await pfaenderHolen(u);
      return PFAND_MS;
    },
  };
  const { takt } = g;
  const angestossen = new Set<Teil>();
  // Weiter vorn, als seine Pause reicht: Die Uhr wurde zurueckgestellt.
  const faellig = (t: Teil): boolean => takt[t].ab <= u.jetzt() || takt[t].ab > u.jetzt() + takt[t].dauer;
  const pausieren = (t: Teil, dauer: number, ab = u.jetzt() + dauer) => {
    takt[t] = { ...takt[t], ab, dauer };
  };
  for (const t of ['schnell', 'empfang', 'zahlung', 'vorrat'] as const) pausieren(t, Math.min(takt[t].dauer, KURZ_MS), Math.min(takt[t].ab, takt[t].zuletzt + KURZ_MS));

  const einTeil = async (t: Teil): Promise<void> => {
    angestossen.delete(t);
    takt[t].zuletzt = u.jetzt();
    pausieren(t, LANG_MS); // Endet der Lauf vor dem Teil, gilt das fuer den naechsten.
    const r = await teile[t]().then((pause) => ({ pause }), (e: unknown) => ({ e }));
    if (ende) return;
    const { [t]: _f, ...fehler } = g.stand.fehler;
    const { [t]: _g, ...gesperrt } = g.stand.gesperrt;
    let pause = LANG_MS;
    if ('pause' in r) {
      takt[t].fehler = 0;
      takt[t].schnell = r.pause > KURZ_MS ? 0 : takt[t].schnell + 1;
      if (takt[t].schnell <= (t === 'schnell' ? ZAHLUNG_MAX : SCHNELL_MAX)) pause = r.pause;
      setze({ fehler, gesperrt });
    } else if (r.e instanceof WalletGesperrt || r.e instanceof SchluesselGesperrt) {
      setze({ fehler, gesperrt: { ...gesperrt, [t]: r.e instanceof WalletGesperrt ? 'wallet' : 'schluessel' } });
    } else {
      pause = Math.min(FEHLER_MAX_MS, KURZ_MS * 2 ** ++takt[t].fehler);
      setze({ fehler: { ...fehler, [t]: { text: knotenText(fehlerMeldung(r.e)), art: r.e instanceof QuantenSFehler ? r.e.art : undefined } }, gesperrt });
    }
    pausieren(t, angestossen.has(t) ? 0 : pause);
    melden(g.stand);
  };

  const schleife = async (): Promise<void> => {
    while (!ende) {
      for (const t of TEILE) if (!ende && faellig(t)) await einTeil(t);
      const pause = Math.min(...TEILE.map((t) => takt[t].ab)) - u.jetzt();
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
      for (const t of TEILE) {
        angestossen.add(t);
        takt[t].schnell = 0;
        pausieren(t, 0);
      }
      wecken();
    },
    stop: () => {
      ende = true;
      schliessen();
      wecken();
    },
    fertig: schleife(),
  };
}
