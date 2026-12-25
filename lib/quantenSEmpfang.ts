// Quantengeld, Empfangen ohne Handarbeit (QA3b, Teil 3): Die Vorlagen im Eingang
// (lib/quantenSEingang.ts) werden von allein eingeloest. empfangRunde sieht zu
// jeder bei der Kette nach und tut, was gerade geht:
//
//   - Der Token ist fuer diese Wallet gewaehlt: die Vorlage pruefen wie eine
//     Annahmestelle (annahmeVorbereiten in lib/quantenSStelle.ts) und anmelden.
//     Angemeldet wird nur, was nach der eigenen Rechnung besteht: Jeder
//     Fehlversuch bringt den Token dem Ende naeher.
//   - Es ist angemeldet: Das Urteil liest eine spaetere Runde.
//   - Der Token ist beendet: Das Ergebnis kommt in die Liste EMPFANG, die Vorlage
//     aus dem Eingang.
//
// Die Validatoren nennt die App selbst, nie die Vorlage. Eine Vorlage aus Weg B
// (sie nennt Geloste) bleibt liegen, bis der Token beendet ist: Sie braucht
// lib/quantenSStelleWegB.ts.
//
// REIHENFOLGE: Die Anmeldung ist gemerkt, bevor sie hinausgeht. Endet die App
// dazwischen, meldet die naechste Runde noch einmal an oder liest das Urteil.
//
// `erhalten` heisst: Der Knoten hat die Anmeldung dieses Geraets angenommen, und
// die Kette nennt den Token eingeloest. Ist nicht sicher, wessen Anmeldung es war
// (die App endete beim Senden), heisst es `unklar`; das Guthaben zeigt es dann.
//
// GRENZEN: hoechstens EINGANG_MAX Vorlagen (lib/quantenSEingang.ts), je Runde
// hoechstens ANNAHMEN_JE_RUNDE volle Pruefungen (zuerst, wer am laengsten nicht
// dran war), hoechstens EMPFANG_MAX gemerkte Ergebnisse. Was der Knoten nicht
// kennt oder was nachweislich nicht zu dieser Wallet gehoert, macht seinen Platz
// frei. Solange der Token lebt, schickt der Absender seine Vorlage immer wieder;
// eine zu frueh entfernte kommt also noch einmal.
import { QuantenSFehler, adresseVon, fehlerMeldung, unterschriftVon, vorlageText, type KettenStand } from './quantenS';
import { schluesselAus } from './quantenSAusgeber';
import { eingangEntfernen, eingangLesen, type EingangEintrag } from './quantenSEingang';
import { stand, type Speicher, type Umgebung, type ValidatorAngabe } from './quantenSInhaberin';
import type { WalletSchluessel } from './quantenSPraepAblauf';
import { OeffnungFehltNoch, annahmeVorbereiten, nachweisVergessen, vorlageLesen } from './quantenSStelle';

export const EMPFANG = 'aequitas.quantenS.empfang';
/** So viele Ergebnisse merkt sich das Geraet; die aeltesten fallen heraus, laufende nie. */
export const EMPFANG_MAX = 64;
export const ANNAHMEN_JE_RUNDE = 4;
/** So lange (Sekunden) wartet eine Vorlage, deren Token der Knoten nicht kennt; er kann hinterherhinken. */
export const UNBEKANNT_BIS = 3600;
/** So lange (Sekunden) bleibt eine Vorlage an eine andere eigene Wallet liegen. */
export const FREMD_BIS = 30 * 86400;
const EMPFANG_TEXT_MAX = EMPFANG_MAX * 512;
const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;

export type EmpfangStand = 'angemeldet' | 'erhalten' | 'unklar' | 'abgewiesen';
const STAENDE: EmpfangStand[] = ['angemeldet', 'erhalten', 'unklar', 'abgewiesen'];

export interface Empfang {
  /** Token */
  k: string;
  /** eigene Wallet */
  an: string;
  /** wer bezahlt hat (Absender der Vorlage) */
  von: string;
  /** Mikro-AEQ: Deckung des Tokens, wie die Kette sie vor der Anmeldung nannte */
  deckung: number;
  /** angemeldet: Das Urteil steht aus. abgewiesen: Die Vorlage besteht nicht; dieses Geraet meldet den Token nicht mehr an. */
  stand: EmpfangStand;
  /** Fehlversuche des Tokens vor der eigenen Anmeldung */
  fehl: number;
  /** Der Knoten hat die Anmeldung angenommen. */
  gesendet: boolean;
  /** Die eigene Anmeldung stand auf der Kette. */
  gesehen: boolean;
  /** Sekunden: letzte Aenderung */
  zeit: number;
}

export interface EmpfangWege {
  wallet: WalletSchluessel;
  /** Die Validatoren in der Reihenfolge der Abschnitte (validatorKennung in lib/quantenSStelle.ts). */
  validatoren: () => Promise<ValidatorAngabe[]>;
}

const ganz = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

function empfangAus(e: unknown): Empfang | null {
  const x = (e && typeof e === 'object' && !Array.isArray(e) ? e : {}) as Record<string, unknown>;
  const { k, an, von, deckung, stand: s, fehl, gesendet, gesehen, zeit } = x;
  if (typeof k !== 'string' || !HEX64.test(k) || typeof an !== 'string' || !ADRESSE.test(an) || typeof von !== 'string' || !ADRESSE.test(von)) return null;
  if (!ganz(deckung) || !STAENDE.includes(s as EmpfangStand) || !ganz(fehl) || typeof gesendet !== 'boolean' || typeof gesehen !== 'boolean' || !ganz(zeit)) return null;
  return { k, an, von, deckung, stand: s as EmpfangStand, fehl, gesendet, gesehen, zeit };
}

/**
 * Laufende und beendete Eingaenge dieses Geraets, aelteste zuerst. Ist die Liste
 * beschaedigt, bleiben die Eintraege, die fuer sich gelten: Sie dient der Anzeige
 * und haelt keine Zahlung auf.
 */
export async function empfangLesen(ablage: Speicher): Promise<Empfang[]> {
  const roh = await ablage.lesen(EMPFANG);
  let o: unknown = null;
  try {
    o = roh !== null && roh.length <= EMPFANG_TEXT_MAX ? JSON.parse(roh) : null;
  } catch {
    // unten: keine Liste
  }
  return (Array.isArray(o) ? o : []).slice(0, EMPFANG_MAX).map(empfangAus).filter((e): e is Empfang => e !== null);
}

const dasselbe = (a: { k: string; an: string }, b: { k: string; an: string }) => a.k === b.k && a.an === b.an;

/** Einen Eintrag ersetzen oder anfuegen; ist die Liste voll, faellt das aelteste Ergebnis heraus. */
async function merken(ablage: Speicher, neu: Empfang): Promise<Empfang> {
  const liste = (await empfangLesen(ablage)).filter((e) => !dasselbe(e, neu));
  while (liste.length >= EMPFANG_MAX) {
    const i = liste.findIndex((e) => e.stand !== 'angemeldet');
    liste.splice(Math.max(i, 0), 1);
  }
  await ablage.schreiben(EMPFANG, JSON.stringify([...liste, neu]), false);
  return neu;
}

function ablageVon(u: Umgebung): Speicher {
  if (!u.ablage) throw new QuantenSFehler('keine Ablage fuer den Empfang', 'geraet');
  return u.ablage;
}

export interface EmpfangRunde {
  /** in dieser Runde beendet, mit Ergebnis */
  fertig: Empfang[];
  /** Vorlagen an diese Wallet, die noch laufen, mit dem Grund, wenn es nicht weiterging */
  offen: { k: string; von: string; grund?: string }[];
}

let reihe: Promise<unknown> = Promise.resolve();
/** Wann eine Vorlage zuletzt voll geprueft wurde; nur fuer die Reihenfolge, darum nur im Arbeitsspeicher. */
const zuletzt = new Map<string, number>();
let zaehler = 0;

/** Eine Runde ueber den Eingang. Runden laufen nacheinander; eine Vorlage, die scheitert, haelt die uebrigen nicht auf. Ohne Vorlagen fragt es weder das Netz noch nach der Wallet. */
export function empfangRunde(u: Umgebung, w: EmpfangWege): Promise<EmpfangRunde> {
  const lauf = reihe.then(() => runde(u, w));
  reihe = lauf.catch(() => undefined);
  return lauf;
}

const schluesselZu = (e: EingangEintrag) => `${e.an}|${e.von}|${e.k}`;

async function runde(u: Umgebung, w: EmpfangWege): Promise<EmpfangRunde> {
  const ablage = ablageVon(u);
  const aus: EmpfangRunde = { fertig: [], offen: [] };
  const eingang = await eingangLesen(ablage);
  if (eingang.length === 0) return aus;
  const s = schluesselAus((await w.wallet.entsperren()).privateKey);
  const ich = adresseVon(s);
  const jetzt = Math.floor(u.jetzt() / 1000);
  for (const e of eingang) if (e.an !== ich && Math.abs(jetzt - e.zeit) > FREMD_BIS) await eingangEntfernen(ablage, e.an, e.von, e.k);
  const meine = eingang.filter((e) => e.an === ich).sort((a, b) => (zuletzt.get(schluesselZu(a)) ?? 0) - (zuletzt.get(schluesselZu(b)) ?? 0));
  for (const id of [...zuletzt.keys()]) if (!meine.some((e) => schluesselZu(e) === id)) zuletzt.delete(id);
  let annahmen = 0;
  for (const e of meine) {
    const pruefen = async () => {
      if (annahmen >= ANNAHMEN_JE_RUNDE) return null;
      annahmen++;
      zuletzt.set(schluesselZu(e), ++zaehler);
      return annahmeVorbereiten(u, s, e.vorlage, await w.validatoren(), undefined, 0);
    };
    try {
      const r = await eine(u, e, jetzt, pruefen);
      if (r === 'offen') aus.offen.push({ k: e.k, von: e.von });
      else {
        await eingangEntfernen(ablage, e.an, e.von, e.k);
        if (r) aus.fertig.push(r);
      }
    } catch (f) {
      if (!(f instanceof QuantenSFehler)) throw f;
      aus.offen.push({ k: e.k, von: e.von, grund: fehlerMeldung(f).slice(0, 200) });
    }
  }
  return aus;
}

/** Gehoert die Vorlage nachweislich nicht zu diesem Token, oder nicht zu dieser Wallet? */
function falsch(e: EingangEintrag, st: KettenStand): boolean {
  const v = vorlageLesen(e.vorlage);
  const stellen = st.stellen as unknown;
  if (!Array.isArray(stellen) || typeof st.inhaber !== 'string') return false; // eine unlesbare Antwort beweist nichts
  return stellen[v.b] !== e.an || !unterschriftVon(vorlageText(v.k, v.b, v.x), v.vorlage, st.inhaber);
}

/** Eine Vorlage weiterbringen. 'offen': bleibt im Eingang; null: weg ohne Ergebnis; sonst das Ergebnis. */
async function eine(u: Umgebung, e: EingangEintrag, jetzt: number, pruefen: () => Promise<Awaited<ReturnType<typeof annahmeVorbereiten>> | null>): Promise<Empfang | 'offen' | null> {
  const ablage = ablageVon(u);
  const m = (await empfangLesen(ablage)).find((x) => dasselbe(x, e));
  if (m && m.stand !== 'angemeldet') return null; // schon beendet: dieselbe Vorlage kam noch einmal
  const ende = (eintrag: Empfang, wie: EmpfangStand) => merken(ablage, { ...eintrag, stand: wie, zeit: jetzt });
  const st = await stand(u, e.k);
  if (!st) {
    if (Math.abs(jetzt - (m?.zeit ?? e.zeit)) <= UNBEKANNT_BIS) return 'offen';
    return m ? ende(m, 'unklar') : null;
  }
  if (st.tot === true) {
    if (!m || st.urteil === 'tot') return m ? ende(m, 'abgewiesen') : null;
    if (st.urteil !== 'eingeloest' || !(m.gesendet || m.gesehen)) return ende(m, 'unklar');
    await nachweisVergessen(u, e.k).catch(() => {}); // eingeloest: einen Nachweis gibt es dann nicht
    return ende(m, 'erhalten');
  }
  if (falsch(e, st)) return null;
  const eintrag = (fehl: number): Empfang => {
    const alt = m?.fehl === fehl ? m : null; // dieselbe Anmeldung noch einmal
    return {
      k: e.k, an: e.an, von: m?.von ?? e.von, deckung: ganz(st.deckung) ? st.deckung : 0, stand: 'angemeldet', fehl,
      gesendet: alt?.gesendet === true, gesehen: alt?.gesehen === true, zeit: jetzt,
    };
  };
  if (st.anmeldung != null) {
    // Auch eine Anmeldung, die von Hand hinausging: Ihr Ausgang gehoert in die Liste.
    const eigene = (st.anmeldung as { stelle?: unknown }).stelle === e.an && ganz(st.fehl);
    if (eigene && !(m?.gesehen && m.fehl === st.fehl)) await merken(ablage, { ...eintrag(st.fehl as number), gesehen: true });
    return 'offen';
  }
  // Die Kette hat die eigene Anmeldung abgewiesen, obwohl sie nach der eigenen
  // Rechnung bestand: nicht noch einmal. Einen Fehlversuch, der nicht sicher der
  // eigene war, kann auch die zahlende Person verbraucht haben (mit einer Vorlage
  // fuer ihre eigene Stelle); dann geht es weiter.
  if (m?.gesehen && st.fehl !== m.fehl) return ende(m, 'abgewiesen');
  if (vorlageLesen(e.vorlage).validatoren !== undefined) return 'offen'; // Weg B
  try {
    const bereit = await pruefen();
    if (!bereit) return 'offen';
    const neu = eintrag(bereit.fehl);
    if (bereit.erg.vorab !== 'besteht') return ende(neu, 'abgewiesen');
    await merken(ablage, neu);
    await bereit.anmelden();
    await merken(ablage, { ...neu, gesendet: true });
  } catch (f) {
    if (!(f instanceof OeffnungFehltNoch)) throw f;
  }
  return 'offen';
}
