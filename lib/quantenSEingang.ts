// Quantengeld, Bezahlen ohne Handarbeit (QA3b, Teil 1): die Vorlage kommt
// ueber den Briefkasten statt als QR-Code.
//
// Wer bezahlt, hat den Token gebunden, die empfangende Person gewaehlt und die
// Vorlage unterschrieben (lib/quantenSInhaberin.ts, einloesen). vorlageSenden
// schickt sie als Huelle der Art `vorlage` (lib/quantenSHuelle.ts) an die
// Wallet der empfangenden Person: nur sie kann die Huelle oeffnen.
//
// Auf dem anderen Geraet lesen zwei Stellen den Kasten der Wallet: runde()
// (lib/quantenSPraepAblauf.ts) und oeffnungenSammeln (lib/quantenSStelleWegB.ts).
// Beide geben jede Huelle dieser Art hierher (vorlagenAufnehmen), BEVOR sie ihre
// Liste der erledigten Huellen sichern: Endet die App dazwischen, kommt derselbe
// Brief noch einmal, und die zweite Aufnahme aendert nichts. Einloesen tut die
// Vorlage im EINGANG erst ein spaeterer Schritt (annehmenAlsStelle in
// lib/quantenSStelle.ts).
//
// Hier wird nur die Form geprueft. Ob der Token auf der Kette steht, ob diese
// Wallet seine Annahmestelle ist und ob die Inhaberin unterschrieben hat, prueft
// annehmenAlsStelle vor dem Anmelden. Ein Eintrag im Eingang heisst deshalb nie
// "bezahlt".
//
// GRENZEN: Jeder registrierte Mensch darf Briefe schicken, auch falsche. Der
// Eingang nimmt hoechstens EINGANG_MAX Vorlagen, fuer jede eigene Wallet je
// Absender hoechstens EINGANG_JE_ABSENDER, jede hoechstens N_MAX Bits, zusammen hoechstens
// EINGANG_TEXT_MAX Zeichen (geprueft vor dem Schreiben und beim Lesen). So fuellt
// ihn ein Absender nicht allein. Dass ein Absender ein registrierter Mensch ist,
// prueft nur der Knoten beim Ablegen; die Huelle belegt nur seinen Schluessel.
// Ein unehrlicher Knoten kann den Eingang darum mit erfundenen Absendern fuellen,
// verdraengen kann er nichts. K steht oeffentlich auf der Kette; darum zaehlt der
// Eintrag je Empfaenger, Absender UND K, und eine fremde Vorlage zu demselben K
// verdraengt die echte nicht. Ist der Eingang voll, wird abgelehnt, nie etwas
// verdraengt; der Absender schickt seine Vorlage spaeter noch einmal.
//
// BESCHAEDIGT: Ist der Eingang nicht lesbar (Fehler des Geraets), legt ihn die
// naechste eintreffende Vorlage beiseite (EINGANG_BESCHAEDIGT) und beginnt einen
// neuen. Sonst ginge ab da jede Vorlage verloren. Was darin lag, kommt mit der
// naechsten Sendung seines Absenders wieder, solange sein Token lebt.
//
// Geheim ist die Vorlage nicht: Einloesen kann sie nur die Annahmestelle, deren
// Adresse bei der Ausgabe des Tokens steht. Sie liegt darum in der Ablage.

import { ethers } from 'ethers';
import { ablegen } from './briefkasten';
import { N_MAX, QuantenSFehler, adresseVon, fehlerMeldung, kanonisch, unterschreiben, type QuantenSArt } from './quantenS';
import { einpacken, type Nachricht } from './quantenSHuelle';
import type { Speicher, Vorlage } from './quantenSInhaberin';
import type { Empfaenger, Zufall } from './quantenSPraeparieren';
import { vorlageLesen } from './quantenSStelle';

export const EINGANG = 'aequitas.quantenS.eingang';
export const EINGANG_MAX = 32;
export const EINGANG_JE_ABSENDER = 2;
/** Zeichen einer Vorlage als Text: N_MAX Bits, dazu K, Unterschrift und in Weg B die Gelosten. */
export const VORLAGE_TEXT_MAX = N_MAX + 4096;
/** Der zuletzt beschaedigte Eingang, beiseitegelegt; die App liest ihn nicht. */
export const EINGANG_BESCHAEDIGT = 'aequitas.quantenS.eingang.beschaedigt';
/** Der ganze Eingang als Text: je Eintrag die Vorlage (ihre Anfuehrungszeichen zaehlen dort doppelt) und die uebrigen Felder. */
export const EINGANG_TEXT_MAX = EINGANG_MAX * (VORLAGE_TEXT_MAX + 1024);

const ADRESSE = /^0x[0-9a-f]{40}$/;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

export interface EingangEintrag {
  /** eigene Wallet, an die die Huelle ging; nach einem Wechsel der Wallet liegen hier auch die der frueheren */
  an: string;
  /** Wallet, die die Huelle unterschrieben hat (geprueft beim Oeffnen der Huelle) */
  von: string;
  /** Sekunden, wann dieses Geraet sie aufgenommen hat */
  zeit: number;
  /** Text der Vorlage, wie annehmenAlsStelle ihn erwartet */
  vorlage: string;
  /** Token */
  k: string;
}

/** Der Text einer Vorlage, streng gelesen und in fester Form neu geschrieben. */
function vorlageText(text: string): { text: string; vorlage: Vorlage } {
  if (text.length > VORLAGE_TEXT_MAX) fehler('Vorlage zu gross', 'eingabe');
  const v = vorlageLesen(text);
  if (v.x.length > N_MAX) fehler('Vorlage: zu viele Stellen', 'eingabe');
  if (!kanonisch(v.vorlage)) fehler('Vorlage: Unterschrift', 'eingabe');
  const { k, b, x, vorlage, validatoren } = v;
  return { text: JSON.stringify(validatoren ? { k, b, x, vorlage, validatoren } : { k, b, x, vorlage }), vorlage: v };
}

/**
 * Der Eingang im Geraet, streng gelesen. Ist er beschaedigt, wirft es: Eine
 * leere Liste hiesse, eine erhaltene Vorlage still zu verlieren.
 */
export async function eingangLesen(ablage: Speicher): Promise<EingangEintrag[]> {
  const roh = await ablage.lesen(EINGANG);
  if (roh === null) return [];
  if (roh.length > EINGANG_TEXT_MAX) fehler('Eingang beschaedigt', 'geraet');
  let o: unknown;
  try {
    o = JSON.parse(roh);
  } catch {
    fehler('Eingang beschaedigt', 'geraet');
  }
  if (!Array.isArray(o) || o.length > EINGANG_MAX) fehler('Eingang beschaedigt', 'geraet');
  const gesehen = new Set<string>();
  return (o as unknown[]).map((e) => {
    const x = (e && typeof e === 'object' && !Array.isArray(e) ? e : {}) as Record<string, unknown>;
    if (Object.keys(x).sort().join(',') !== 'an,k,von,vorlage,zeit') fehler('Eingang beschaedigt', 'geraet');
    if (typeof x.an !== 'string' || !ADRESSE.test(x.an) || typeof x.von !== 'string' || !ADRESSE.test(x.von) || !Number.isSafeInteger(x.zeit) || (x.zeit as number) <= 0 || typeof x.vorlage !== 'string') fehler('Eingang beschaedigt', 'geraet');
    let k: string;
    try {
      k = vorlageText(x.vorlage as string).vorlage.k;
    } catch {
      fehler('Eingang beschaedigt', 'geraet');
    }
    const schl = `${x.an}|${x.von}|${k}`;
    if (k !== x.k || gesehen.has(schl)) fehler('Eingang beschaedigt', 'geraet');
    gesehen.add(schl);
    return { an: x.an, von: x.von, zeit: x.zeit as number, vorlage: x.vorlage as string, k };
  });
}

/**
 * Lesen, aendern, schreiben: immer nacheinander, sonst ginge ein Eintrag
 * verloren, wenn der Briefkasten geleert wird, waehrend ein anderer geht. Ein
 * Fehler haelt die naechsten nicht auf.
 */
let reihe: Promise<unknown> = Promise.resolve();
function nacheinander<T>(f: () => Promise<T>): Promise<T> {
  const lauf = reihe.then(f);
  reihe = lauf.catch(() => undefined);
  return lauf;
}

/**
 * Eine Huelle der Art `vorlage`, die an die eigene Wallet `an` ging, in den
 * Eingang legen. 'wiederholt' = dieselbe Vorlage desselben Absenders liegt schon
 * da. Schickt er zu demselben Token eine andere, gilt die neue (es ist sein
 * eigener Platz).
 */
export async function vorlageAufnehmen(u: { ablage: Speicher; jetzt: () => number }, an: string, m: Nachricht): Promise<{ k: string; art: 'neu' | 'wiederholt' }> {
  if (m.art !== 'vorlage') fehler('keine Vorlage', 'eingabe');
  if (!ADRESSE.test(an)) fehler('eigene Adresse', 'eingabe');
  let roh: string;
  try {
    roh = ethers.toUtf8String(m.nutzlast);
  } catch {
    fehler('Vorlage: kein Text', 'eingabe');
  }
  const { text, vorlage } = vorlageText(roh);
  const { k } = vorlage;
  return nacheinander(async () => {
    const da = await eingangLesen(u.ablage);
    const alt = da.find((e) => e.an === an && e.von === m.von && e.k === k);
    if (alt?.vorlage === text) return { k, art: 'wiederholt' };
    const rest = da.filter((e) => e !== alt);
    if (rest.length >= EINGANG_MAX) fehler('Eingang voll', 'reihenfolge');
    if (rest.filter((e) => e.an === an && e.von === m.von).length >= EINGANG_JE_ABSENDER) fehler('Eingang: zu viele Vorlagen dieses Absenders', 'reihenfolge');
    rest.push({ an, von: m.von, zeit: Math.floor(u.jetzt() / 1000), vorlage: text, k });
    const neu = JSON.stringify(rest);
    // Was eingangLesen nicht mehr annimmt, darf nie geschrieben werden: Sonst waeren auch die uebrigen Eintraege verloren.
    if (neu.length > EINGANG_TEXT_MAX) fehler('Eingang voll', 'reihenfolge');
    await u.ablage.schreiben(EINGANG, neu, false);
    return { k, art: 'neu' };
  });
}

/**
 * Einen beschaedigten Eingang beiseitelegen und mit einem leeren beginnen; true =
 * das war noetig. Erst beiseite, dann loeschen: Endet die App dazwischen, laeuft
 * es noch einmal.
 */
function eingangErneuern(ablage: Speicher): Promise<boolean> {
  return nacheinander(async () => {
    try {
      await eingangLesen(ablage);
      return false;
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) throw e; // Die Ablage selbst: nichts anfassen.
    }
    const roh = (await ablage.lesen(EINGANG)) ?? '';
    await ablage.schreiben(EINGANG_BESCHAEDIGT, roh.slice(0, EINGANG_TEXT_MAX), false);
    await ablage.loeschen(EINGANG);
    return true;
  });
}

/**
 * Die Vorlagen unter den fertigen Nachrichten eines Kastens aufnehmen; andere
 * Arten uebergeht es. Aufrufen, BEVOR die Liste der erledigten Huellen gesichert
 * und quittiert wird. Eine Vorlage, die der Eingang ablehnt, steht mit dem Grund
 * in `abgelehnt`, ebenso, dass ein beschaedigter Eingang neu beginnt. Wirft die Ablage selbst, wirft es auch: Dann ist nichts
 * erledigt, und der Brief kommt wieder.
 */
export async function vorlagenAufnehmen(
  u: { ablage: Speicher; jetzt: () => number },
  an: string,
  fertig: Nachricht[],
): Promise<{ neu: { k: string; von: string }[]; wiederholt: string[]; abgelehnt: string[] }> {
  const aus = { neu: [] as { k: string; von: string }[], wiederholt: [] as string[], abgelehnt: [] as string[] };
  const vorlagen = fertig.filter((m) => m.art === 'vorlage');
  if (vorlagen.length > 0 && (await eingangErneuern(u.ablage))) aus.abgelehnt.push('Eingang beschaedigt: beiseitegelegt und neu begonnen');
  for (const m of vorlagen) {
    try {
      const r = await vorlageAufnehmen(u, an, m);
      if (r.art === 'neu') aus.neu.push({ k: r.k, von: m.von });
      else aus.wiederholt.push(r.k);
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) throw e;
      aus.abgelehnt.push(fehlerMeldung(e).slice(0, 200));
    }
  }
  return aus;
}

/** Einen erledigten Eintrag entfernen (eingeloest, tot oder nachweislich falsch). */
export async function eingangEntfernen(ablage: Speicher, an: string, von: string, k: string): Promise<void> {
  await nacheinander(async () => {
    const da = await eingangLesen(ablage);
    const rest = da.filter((e) => !(e.an === an && e.von === von && e.k === k));
    if (rest.length !== da.length) await ablage.schreiben(EINGANG, JSON.stringify(rest), false);
  });
}

/**
 * Die Vorlage an die empfangende Person schicken: verschluesselt an ihren
 * Schluessel, unterschrieben von der Wallet, die bezahlt. Gibt die Zahl der
 * Briefe. Angekommen heisst nicht eingeloest: Das zeigt nur die Kette.
 */
export async function vorlageSenden(
  u: { fetchFn: typeof fetch; apiBasis: string; zufall: Zufall; jetzt: () => number },
  schluessel: string,
  an: Empfaenger,
  vorlage: Vorlage,
): Promise<number> {
  const { text } = vorlageText(JSON.stringify(vorlage));
  const jetzt = Math.floor(u.jetzt() / 1000);
  const briefe = einpacken(schluessel, an, 'vorlage', ethers.toUtf8Bytes(text), jetzt, u.zufall);
  const signer = { signMessage: async (n: string) => unterschreiben(schluessel, n) };
  for (const b of briefe) await ablegen(adresseVon(schluessel), an.adresse, b, signer, jetzt, u.fetchFn, u.apiBasis);
  return briefe.length;
}
