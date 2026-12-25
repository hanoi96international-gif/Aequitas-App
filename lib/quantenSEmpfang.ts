// Quantengeld, Empfangen ohne Handarbeit (QA3b, Teil 3): Die Vorlagen im Eingang
// (lib/quantenSEingang.ts) werden von allein eingeloest. empfangRunde sieht zu
// jeder bei der Kette nach und tut, was gerade geht:
//
//   - Der Token ist fuer diese Wallet gewaehlt: die Vorlage pruefen wie eine
//     Annahmestelle (annahmeVorbereiten in lib/quantenSStelle.ts) und anmelden.
//     Angemeldet wird nur, was nach der eigenen Rechnung besteht: Jeder
//     Fehlversuch bringt den Token dem Ende naeher.
//   - Es ist angemeldet: Das Urteil liest eine spaetere Runde, auch wenn die
//     Vorlage inzwischen nicht mehr im Eingang liegt.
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
// ERGEBNIS: Eine einzelne Antwort des Knotens kann falsch oder veraltet sein.
// Jedes Ergebnis steht darum erst als `vorlaeufig` da und gilt, wenn eine Runde
// es nach ENDE_PRUEFEN Sekunden (kennt der Knoten den Token nicht: UNBEKANNT_BIS)
// noch einmal feststellt. Auch danach ist es nicht fuer immer: Kommt dieselbe
// Vorlage nach NOCHMAL_AB wieder und lebt der Token, prueft die Runde neu.
//
// `erhalten` heisst: Der Token ist an der Stelle dieser Wallet eingeloest. Bis zum
// Ende der Frist fuer einen Nachweis nennt die Kette zu einem Token mit Pfand der
// Inhaberin die Stelle, die ihn NICHT eingeloest hat (`nachweis_stelle`); dann ist
// es sicher. Welche die eigene ist, steht im Eintrag, seit der Token lebte: Eine
// Vorlage, die spaeter kommt, aendert daran nichts. Nennt die Kette keine Stelle,
// zaehlt, was dieses Geraet gesehen hat: Der Knoten hat seine Anmeldung angenommen
// oder auf der Kette gezeigt, danach beim selben Stand keine fremde und auch nicht
// mehr Fehlversuche. War die App in der Zeit zu, kann das dann falsch sein. Sonst
// heisst es `unklar`; das Guthaben zeigt es. Den Stoff fuer einen Nachweis loescht
// es nur, wenn die Kette die eigene Stelle nennt.
//
// GRENZEN: hoechstens EINGANG_MAX Vorlagen (lib/quantenSEingang.ts; ist der
// Eingang voll, kommt eine echte erst mit einer spaeteren Sendung), je Runde
// hoechstens ANNAHMEN_JE_RUNDE volle Pruefungen und VERFOLGT_JE_RUNDE Nachfragen
// zu Anmeldungen ohne Vorlage (zuerst, wer am laengsten nicht dran war; das merkt
// sich die Ablage), je Token hoechstens VERSUCHE_MAX eigene Anmeldungen, nach
// denen ein Fehlversuch dazukam (was der Knoten abwies, zaehlt nicht), und
// hoechstens EMPFANG_MAX Ergebnisse. Was der
// Knoten nicht kennt oder was nachweislich nicht zu dieser Wallet gehoert, macht
// seinen Platz frei. Solange der Token lebt, schickt der Absender seine Vorlage
// immer wieder; eine zu frueh entfernte kommt also noch einmal.
import { QuantenSFehler, adresseVon, fehlerMeldung, unterschriftVon, vorlageText, type KettenStand, type QuantenSArt } from './quantenS';
import { schluesselAus } from './quantenSAusgeber';
import { EINGANG_MAX, eingangEntfernen, eingangLesen, type EingangEintrag } from './quantenSEingang';
import { stand, type Speicher, type Umgebung, type ValidatorAngabe } from './quantenSInhaberin';
import type { WalletSchluessel } from './quantenSPraepAblauf';
import { OeffnungFehltNoch, annahmeVorbereiten, nachweisVergessen, vorlageLesen } from './quantenSStelle';
import { ENDE_PRUEFEN } from './quantenSZahlung';

export const EMPFANG = 'aequitas.quantenS.empfang';
/** Die Reihenfolge der Vorlagen und Anmeldungen: zuletzt, wer zuletzt dran war. */
export const EMPFANG_REIHE = 'aequitas.quantenS.empfang.reihe';
/** So viele Ergebnisse merkt sich das Geraet; die aeltesten fallen heraus, laufende erst, wenn alle laufen. */
export const EMPFANG_MAX = 64;
export const ANNAHMEN_JE_RUNDE = 4;
/** So viele Anmeldungen, deren Vorlage nicht mehr im Eingang liegt, fragt eine Runde hoechstens ab. */
export const VERFOLGT_JE_RUNDE = 4;
/** So oft meldet dieses Geraet einen Token hoechstens an, wenn danach jedes Mal ein Fehlversuch dazukam, der auch der einer anderen Anmeldung sein kann. */
export const VERSUCHE_MAX = 2;
/** So lange (Sekunden) wartet eine Vorlage, deren Token der Knoten nicht kennt; er kann hinterherhinken. */
export const UNBEKANNT_BIS = 3600;
/** So lange (Sekunden) nach dem Ergebnis geht dieselbe Vorlage ohne Nachfrage weg. */
export const NOCHMAL_AB = 3600;
/** So lange (Sekunden) bleibt eine Vorlage an eine andere eigene Wallet liegen, und so lange verfolgt das Geraet eine Anmeldung ohne Vorlage oder einer anderen eigenen Wallet, an der sich nichts aendert. */
export const FREMD_BIS = 30 * 86400;
const EMPFANG_TEXT_MAX = EMPFANG_MAX * 512;
const REIHE_MAX = EINGANG_MAX + EMPFANG_MAX;
const HEX64 = /^[0-9a-f]{64}$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;

export type EmpfangErgebnis = 'erhalten' | 'unklar' | 'abgewiesen';
export type EmpfangStand = 'laeuft' | EmpfangErgebnis;
const ERGEBNISSE: EmpfangErgebnis[] = ['erhalten', 'unklar', 'abgewiesen'];

/** Woran die Runde ein Ergebnis erkannte: am Ende auf der Kette, an einem Token, den der Knoten nicht kennt, an einem Fehlversuch nach der eigenen Anmeldung, an der eigenen Rechnung. */
type Grund = 'ende' | 'weg' | 'fehl' | 'rechnung';
const GRUENDE: Grund[] = ['ende', 'weg', 'fehl', 'rechnung'];

export interface Empfang {
  /** Token */
  k: string;
  /** eigene Wallet */
  an: string;
  /** welche der beiden Stellen des Tokens sie ist */
  b: 0 | 1;
  /** wer den Brief mit der Vorlage geschickt hat; ob diese Wallet auch bezahlt hat, prueft niemand */
  von: string;
  /** Mikro-AEQ: Deckung des Tokens, wie die Kette sie nannte */
  deckung: number;
  /** abgewiesen: Die Vorlage besteht nicht. */
  stand: EmpfangStand;
  /** nur bei `laeuft`: das Ergebnis, das seit `seit` (Sekunden) feststeht, aber noch nicht gilt */
  vorlaeufig?: { stand: EmpfangErgebnis; grund: Grund; seit: number };
  /** eigene Anmeldungen, jede bei einem anderen Stand der Fehlversuche; 0 = nie angemeldet */
  versuche: number;
  /** Fehlversuche des Tokens vor der letzten eigenen Anmeldung */
  fehl: number;
  /** Der Knoten hat sie angenommen. */
  gesendet: boolean;
  /** Sie stand auf der Kette. */
  gesehen: boolean;
  /** Der Token lebte danach mit mehr Fehlversuchen: Was dann eingeloest wird, ist nicht die eigene. */
  ueberholt?: true;
  /** Sekunden: Seitdem nennt der Knoten weniger Fehlversuche als `fehl`. */
  rueckstand?: number;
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
  const { k, an, b, von, deckung, stand: s, versuche, fehl, gesendet, gesehen, zeit, vorlaeufig, ueberholt, rueckstand } = x;
  if (typeof k !== 'string' || !HEX64.test(k) || typeof an !== 'string' || !ADRESSE.test(an) || typeof von !== 'string' || !ADRESSE.test(von) || (b !== 0 && b !== 1)) return null;
  if (!ganz(deckung) || (s !== 'laeuft' && !ERGEBNISSE.includes(s as EmpfangErgebnis)) || !ganz(versuche) || !ganz(fehl) || typeof gesendet !== 'boolean' || typeof gesehen !== 'boolean' || !ganz(zeit)) return null;
  if ((ueberholt !== undefined && ueberholt !== true) || (rueckstand !== undefined && !ganz(rueckstand))) return null;
  const aus: Empfang = { k, an, b, von, deckung, stand: s as EmpfangStand, versuche, fehl, gesendet, gesehen, zeit };
  if (ueberholt) aus.ueberholt = ueberholt;
  if (rueckstand !== undefined) aus.rueckstand = rueckstand;
  if (vorlaeufig === undefined) return aus;
  const v = vorlaeufig as Empfang['vorlaeufig'] | null;
  if (s !== 'laeuft' || !v || !ERGEBNISSE.includes(v.stand) || !GRUENDE.includes(v.grund) || !ganz(v.seit)) return null;
  return { ...aus, vorlaeufig: { stand: v.stand, grund: v.grund, seit: v.seit } };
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

/** Einen Eintrag ersetzen oder anfuegen; ist die Liste voll, faellt das aelteste Ergebnis heraus (laufen alle, der aelteste). */
async function merken(ablage: Speicher, neu: Empfang): Promise<Empfang> {
  const liste = (await empfangLesen(ablage)).filter((e) => !dasselbe(e, neu));
  while (liste.length >= EMPFANG_MAX) {
    const i = liste.findIndex((e) => e.stand !== 'laeuft');
    liste.splice(Math.max(i, 0), 1);
  }
  await ablage.schreiben(EMPFANG, JSON.stringify([...liste, neu]), false);
  return neu;
}

/** Die Anmeldung kam sicher nicht an: zurueck zu der davor. Gab es keine, faellt der Eintrag weg; ein vorlaeufiges Ergebnis auch, denn die eigene Rechnung hat eben bestanden. */
async function zurueck(ablage: Speicher, vorher: Empfang | undefined, e: { k: string; an: string }): Promise<void> {
  if (vorher && vorher.versuche > 0) await merken(ablage, { ...vorher, vorlaeufig: undefined });
  else await ablage.schreiben(EMPFANG, JSON.stringify((await empfangLesen(ablage)).filter((x) => !dasselbe(x, e))), false);
}

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

function ablageVon(u: Umgebung): Speicher {
  if (!u.ablage) fehler('keine Ablage fuer den Empfang', 'geraet');
  return u.ablage;
}

export interface EmpfangRunde {
  /** in dieser Runde beendet, mit Ergebnis */
  fertig: Empfang[];
  /** Vorlagen an diese Wallet, die noch laufen, mit dem Grund, wenn es nicht weiterging */
  offen: { k: string; von: string; grund?: string }[];
}

let reihe: Promise<unknown> = Promise.resolve();

/**
 * Eine Runde ueber den Eingang und die laufenden Anmeldungen. Runden laufen
 * nacheinander; eine Vorlage, die scheitert, haelt die uebrigen nicht auf. Nur ein
 * Fehler des Geraets (Ablage, Wallet) bricht die Runde ab. Gibt es nichts zu tun,
 * fragt es weder das Netz noch nach der Wallet.
 */
export function empfangRunde(u: Umgebung, w: EmpfangWege): Promise<EmpfangRunde> {
  const lauf = reihe.then(() => runde(u, w));
  reihe = lauf.catch(() => undefined);
  return lauf;
}

/** Was eine Runde weiterbringt: eine Vorlage aus dem Eingang, oder eine Anmeldung, deren Vorlage nicht mehr da ist. */
type Posten = Omit<EingangEintrag, 'vorlage'> & { vorlage?: string };
const postenId = (e: { k: string; an: string; von: string }) => `${e.an}|${e.von}|${e.k}`;

async function reiheLesen(ablage: Speicher): Promise<string[]> {
  try {
    const o: unknown = JSON.parse((await ablage.lesen(EMPFANG_REIHE)) ?? '[]');
    return (Array.isArray(o) ? o : []).filter((x): x is string => typeof x === 'string').slice(0, REIHE_MAX);
  } catch {
    return []; // nur die Reihenfolge
  }
}

async function runde(u: Umgebung, w: EmpfangWege): Promise<EmpfangRunde> {
  const ablage = ablageVon(u);
  const aus: EmpfangRunde = { fertig: [], offen: [] };
  const eingang = await eingangLesen(ablage);
  const laufend = (await empfangLesen(ablage)).filter((m) => m.stand === 'laeuft');
  if (eingang.length === 0 && laufend.length === 0) return aus;
  const s = schluesselAus((await w.wallet.entsperren()).privateKey);
  const ich = adresseVon(s);
  const jetzt = Math.floor(u.jetzt() / 1000);
  for (const e of eingang) if (e.an !== ich && Math.abs(jetzt - e.zeit) > FREMD_BIS) await eingangEntfernen(ablage, e.an, e.von, e.k);
  for (const m of laufend) if (m.an !== ich && Math.abs(jetzt - m.zeit) > FREMD_BIS) await vergessen(ablage, m, jetzt);
  const meine = eingang.filter((e) => e.an === ich);
  const verfolgt = laufend.filter((m) => m.an === ich && !meine.some((e) => dasselbe(e, m)));
  const alle: Posten[] = [...meine, ...verfolgt.map(({ k, an, von, zeit }) => ({ k, an, von, zeit }))];
  const ids = alle.map(postenId);
  let folge = (await reiheLesen(ablage)).filter((id) => ids.includes(id));
  const platz = new Map(ids.map((id) => [id, folge.indexOf(id)])); // -1: noch nie dran
  alle.sort((a, b) => platz.get(postenId(a))! - platz.get(postenId(b))!);
  /** Gesichert, bevor es losgeht: Endet die App dabei, ist beim naechsten Mal ein anderer zuerst dran. */
  const dran = async (e: Posten) => {
    folge = [...folge.filter((id) => id !== postenId(e)), postenId(e)];
    await ablage.schreiben(EMPFANG_REIHE, JSON.stringify(folge), false);
  };
  let gefragt: Promise<ValidatorAngabe[]> | undefined;
  const validatoren = () =>
    (gefragt ??= (async () => w.validatoren())().catch((f) => (f instanceof QuantenSFehler ? Promise.reject(f) : fehler(fehlerMeldung(f), 'netz'))));
  let annahmen = 0;
  let nachfragen = 0;
  for (const e of alle) {
    const { vorlage } = e;
    if (vorlage === undefined) {
      if (nachfragen >= VERFOLGT_JE_RUNDE) continue;
      nachfragen++;
      await dran(e);
    }
    const pruefen = async () => {
      if (vorlage === undefined || annahmen >= ANNAHMEN_JE_RUNDE) return null;
      annahmen++;
      await dran(e);
      return annahmeVorbereiten(u, s, vorlage, await validatoren(), undefined, 0);
    };
    try {
      const r = await eine(u, e, jetzt, pruefen);
      if (r === 'offen') aus.offen.push({ k: e.k, von: e.von });
      else {
        if (vorlage !== undefined) await eingangEntfernen(ablage, e.an, e.von, e.k);
        if (r) aus.fertig.push(r);
      }
    } catch (f) {
      if (!(f instanceof QuantenSFehler)) throw f;
      aus.offen.push({ k: e.k, von: e.von, grund: fehlerMeldung(f).slice(0, 200) });
    }
  }
  return aus;
}

/** Gehoert die Vorlage nachweislich nicht zu diesem Token, oder nicht zu dieser Wallet? Eine unlesbare Antwort beweist nichts, auch nicht, dass sie stimmt: Dann wirft es. */
function falsch(vorlage: string, an: string, st: KettenStand): boolean {
  const v = vorlageLesen(vorlage);
  const stellen = st.stellen as unknown;
  const adresse = (x: unknown): x is string => typeof x === 'string' && ADRESSE.test(x);
  if (!Array.isArray(stellen) || stellen.length !== 2 || !stellen.every(adresse) || !adresse(st.inhaber)) return fehler('Stand: Stellen oder Inhaberin', 'antwort');
  return stellen[v.b] !== an || !unterschriftVon(vorlageText(v.k, v.b, v.x), v.vorlage, st.inhaber);
}

/** Eine Anmeldung, an der sich FREMD_BIS lang nichts aenderte, nicht weiter verfolgen. */
const vergessen = (ablage: Speicher, m: Empfang, jetzt: number): Promise<Empfang> => merken(ablage, { ...m, stand: 'unklar', vorlaeufig: undefined, zeit: jetzt });

/** Hat die Kette die eigene Anmeldung abgewiesen? Sicher ist es, wenn sie dort stand; sonst nimmt es das nach VERSUCHE_MAX Anmeldungen an. */
const abgelehnt = (m: Empfang, fehl: number): boolean => fehl > m.fehl && (m.gesehen || m.versuche >= VERSUCHE_MAX);

/** Eine Vorlage oder Anmeldung weiterbringen. 'offen': laeuft weiter; null: weg ohne (neues) Ergebnis; sonst das Ergebnis. */
async function eine(u: Umgebung, e: Posten, jetzt: number, pruefen: () => Promise<Awaited<ReturnType<typeof annahmeVorbereiten>> | null>): Promise<Empfang | 'offen' | null> {
  const ablage = ablageVon(u);
  let m = (await empfangLesen(ablage)).find((x) => dasselbe(x, e));
  if (!m && e.vorlage === undefined) return null; // Der Eintrag fiel in dieser Runde aus der vollen Liste.
  // Die gemerkte Stelle geht vor: Sie stammt aus einer Vorlage, die am lebenden Token geprueft ist (falsch). Ist er beendet, laesst sich keine mehr pruefen.
  const b = m ? m.b : (vorlageLesen(e.vorlage!).b as 0 | 1);
  const beendet = m !== undefined && m.stand !== 'laeuft';
  if (beendet && jetzt >= m!.zeit && jetzt <= m!.zeit + NOCHMAL_AB) return null; // dieselbe Vorlage kam noch einmal
  const st = await stand(u, e.k);
  if (beendet && (!st || st.tot === true)) return null;

  /** Das Ergebnis gilt, wenn es schon `frist` Sekunden lang dasselbe ist; sonst merkt es sich, seit wann. */
  const ende = async (von: Empfang, wie: EmpfangErgebnis, grund: Grund, frist = ENDE_PRUEFEN): Promise<Empfang | 'offen'> => {
    const v = von.vorlaeufig;
    if (!v || v.stand !== wie || v.grund !== grund || v.seit > jetzt) {
      await merken(ablage, { ...von, stand: 'laeuft', vorlaeufig: { stand: wie, grund, seit: jetzt }, zeit: jetzt });
      return 'offen';
    }
    return jetzt < v.seit + frist ? 'offen' : merken(ablage, { ...von, stand: wie, vorlaeufig: undefined, zeit: jetzt });
  };

  if (!st) {
    if (!m) return Math.abs(jetzt - e.zeit) <= UNBEKANNT_BIS ? 'offen' : null;
    // Ein beendeter Token verschwindet irgendwann von der Kette; was sie vorher sagte, gilt weiter.
    const v = m.vorlaeufig;
    return v?.grund === 'ende' ? ende(m, v.stand, 'ende', UNBEKANNT_BIS) : ende(m, 'unklar', 'weg', UNBEKANNT_BIS);
  }
  if (st.tot === true) {
    if (!m) return null;
    if (st.urteil === 'tot') return ende(m, 'abgewiesen', 'ende');
    const { nachweis_stelle: andere } = st as { nachweis_stelle?: unknown };
    const hier = andere === 0 || andere === 1 ? andere !== b : null; // null: Die Kette sagt nicht, welche Stelle es war.
    const eigene = st.urteil === 'eingeloest' && (hier ?? ((m.gesendet || m.gesehen) && !m.ueberholt));
    const r = await ende(m, eigene ? 'erhalten' : 'unklar', 'ende');
    if (r !== 'offen' && r.stand === 'erhalten' && hier) await nachweisVergessen(u, e.k).catch(() => {});
    return r;
  }

  // Der Token lebt.
  const { fehl, deckung } = st as { fehl?: unknown; deckung?: unknown };
  if (!ganz(fehl) || !ganz(deckung)) fehler('Stand: Fehlversuche oder Deckung', 'antwort');
  if (e.vorlage !== undefined && falsch(e.vorlage, e.an, st)) return null;
  if (beendet && abgelehnt(m!, fehl)) return null;
  const grund = m?.vorlaeufig?.grund;
  if (m && (beendet || grund === 'ende' || grund === 'weg' || (grund === 'fehl' && !abgelehnt(m, fehl)))) {
    m = await merken(ablage, { ...m, stand: 'laeuft', vorlaeufig: undefined, zeit: jetzt }); // Das Ergebnis stimmte nicht.
  }
  if (m && m.versuche > 0 && fehl < m.fehl) {
    // Der Knoten hinkt hinterher, oder die hoehere Zahl stimmte nicht. Das zweite gilt erst nach der Frist; bis dahin bleibt die eigene Anmeldung, wie sie ist.
    if (m.rueckstand === undefined || m.rueckstand > jetzt) m = await merken(ablage, { ...m, rueckstand: jetzt });
    if (jetzt < m.rueckstand! + ENDE_PRUEFEN) return 'offen';
  } else if (m && (m.rueckstand !== undefined || (m.versuche > 0 && fehl > m.fehl && !m.ueberholt))) {
    m = await merken(ablage, { ...m, rueckstand: undefined, ueberholt: fehl > m.fehl ? true : m.ueberholt });
  }
  /** Der Eintrag zur eigenen Anmeldung bei f Fehlversuchen; ist es dieselbe noch einmal, bleibt, was schon bekannt ist. */
  const angemeldet = (f: number): Empfang => {
    const alt = m && m.versuche > 0 && m.fehl === f ? m : null;
    return {
      k: e.k, an: e.an, b, von: m?.von ?? e.von, deckung, stand: 'laeuft', fehl: f, zeit: jetzt,
      versuche: alt ? alt.versuche : (m?.versuche ?? 0) + 1, gesendet: alt?.gesendet === true, gesehen: alt?.gesehen === true, ueberholt: alt?.ueberholt,
    };
  };
  if (st.anmeldung != null) {
    const { stelle } = st.anmeldung as { stelle?: unknown };
    // Auch eine Anmeldung, die von Hand hinausging: Ihr Ausgang gehoert in die Liste.
    if (stelle === e.an) {
      if (!(m?.gesehen && m.fehl === fehl) || m.ueberholt) m = await merken(ablage, { ...angemeldet(fehl), gesehen: true, ueberholt: undefined });
    } else if (typeof stelle === 'string' && ADRESSE.test(stelle) && m && m.fehl === fehl && (m.gesendet || m.gesehen)) {
      m = await merken(ablage, { ...m, gesendet: false, gesehen: false, zeit: jetzt }); // Was jetzt eingeloest wird, ist nicht die eigene.
    }
  } else if (m && abgelehnt(m, fehl)) return ende(m, 'abgewiesen', 'fehl');
  if (e.vorlage === undefined) return m && Math.abs(jetzt - m.zeit) > FREMD_BIS ? vergessen(ablage, m, jetzt) : 'offen';
  if (st.anmeldung != null) return 'offen';
  if (st.gebunden !== true || st.gewaehlt !== true) return 'offen';
  if (vorlageLesen(e.vorlage).validatoren !== undefined) return 'offen'; // Weg B
  const v = m?.vorlaeufig;
  if (v && jetzt >= v.seit && jetzt < v.seit + ENDE_PRUEFEN) return 'offen'; // Die eigene Rechnung wies sie ab; sie wiederholt es erst dann.
  try {
    const bereit = await pruefen();
    if (!bereit || bereit.fehl < fehl) return 'offen'; // Weniger Fehlversuche als eben: Die zweite Antwort ist aelter als die erste.
    if (bereit.erg.vorab !== 'besteht') return ende(m ?? { ...angemeldet(bereit.fehl), versuche: 0 }, 'abgewiesen', 'rechnung');
    const neu = await merken(ablage, angemeldet(bereit.fehl));
    try {
      await bereit.anmelden();
    } catch (f) {
      // Sicher nicht angenommen: Es war kein Versuch, und was vorher galt, gilt weiter. Bei `netz` ist es offen.
      if (f instanceof QuantenSFehler && f.art !== 'netz') await zurueck(ablage, m, e);
      throw f;
    }
    await merken(ablage, { ...neu, gesendet: true, ueberholt: undefined });
  } catch (f) {
    if (!(f instanceof OeffnungFehltNoch)) throw f;
  }
  return 'offen';
}
