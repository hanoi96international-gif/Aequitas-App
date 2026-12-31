// Quantengeld QK3: eine vorgelegte Zahlung zu Ende bringen (aequitas
// forschung/quantengeld/UMSTELLUNG.md 3.4, "So zahlt die App ueber die Dienste";
// x/humanity/keeper/quanten_s_zahlung_dienst.go).
//
// Die Vorlage steht schon auf der Kette. Jetzt braucht die Kette die Messung der
// Inhaberin (y, x und Salz) und die Werte der Validatoren. zahlRunde macht einen
// Durchgang und sagt, wie es steht; der Aufrufer wiederholt ihn mit Pausen, bis
// die Kette geurteilt hat, und merkt sich y, x und Salz so lange im Geraet.
//
// WANN y UND x HERAUSGEHEN: erst, wenn die Vorlage auf der Kette die eigene ist und
// genug Validatoren sie endgueltig nennen. Vorher koennte sie noch aus der Kette
// fallen, und wer dann y, x und den Schluessel hat, unterschreibt eine neue. Danach
// legt die Bindung alles fest, und sie duerfen an alle.
//
// WEM DIE APP GLAUBT: ob bezahlt ist, nur der Kette. Was die Dienste melden,
// entscheidet nur, wann offengelegt wird und was die Seite als Zwischenstand zeigt.
import { QuantenSFehler, V_MAX } from './quantenS';
import { objektAus, senden } from './quantenSDienstAusgabe';
import { holeJson, type Umgebung } from './quantenSInhaberin';
import { offenlegungKoerper, vorlageBinden, zahlungStandLesen, type Offenlegung, type ZahlungStand, type ZahlVorlage } from './quantenSVorlage';

const NOTE_MAX = 65536;
const STAND_MAX = 4096;

/** Ein Validator des Tokens: Adresse aus der Ausgabe, api = Basis seiner Schnittstelle. */
export interface ZahlValidator {
  adresse: string;
  api: string;
}

/** Alles, was die App von ihrer Vorlage behaelt, bis die Kette geurteilt hat. */
export interface LaufendeZahlung {
  v: ZahlVorlage;
  o: Offenlegung;
  /** Schwelle des Tokens: so viele Validatoren braucht die Zahlung. */
  t: number;
  validatoren: ZahlValidator[];
}

/**
 * Wie es um die Zahlung steht.
 * Von der Kette, endgueltig nach dem Urteil: `bezahlt`, `zurueck` (zu spaet, der ganze
 * Wert ist zurueck), `abgelaufen` (Ende der Laufzeit, Wert zurueck).
 * Von der Kette, sonst: `unbekannt` (K steht nicht dort: noch nicht oder schon
 * vergessen), `ohne_vorlage` (die Vorlage fehlt noch), `fremd` (eine andere Vorlage:
 * Jemand hat den Schluessel).
 * Von den Diensten: `wartet` (noch nicht endgueltig, oder zu wenige antworten),
 * `offengelegt` (mindestens einer hat die Messung), `durchgefallen` (genug melden,
 * dass die Messung nicht besteht; der Wert kommt am Ende der Laufzeit zurueck).
 */
export type ZahlLage = 'bezahlt' | 'zurueck' | 'abgelaufen' | 'unbekannt' | 'ohne_vorlage' | 'fremd' | 'wartet' | 'offengelegt' | 'durchgefallen';

const URTEILE: Record<string, ZahlLage> = { eingeloest: 'bezahlt', zurueck: 'zurueck', abgelaufen: 'abgelaufen' };

/**
 * So viele Validatoren muessen dasselbe melden: v - t + 1, hoechstens t. Weniger
 * koennten es auch dann melden, wenn alle ehrlichen etwas anderes sagen; mehr als t
 * braucht es nicht, damit es weitergeht, solange die Schwelle antwortet.
 */
export function zahlGenug(t: number, v: number): number {
  if (!Number.isInteger(t) || !Number.isInteger(v) || t < 1 || t > v || v > V_MAX) throw new QuantenSFehler('Zahlung: Schwelle oder Validatoren', 'geraet');
  return Math.min(t, v - t + 1);
}

/** Was die Kette zu K sagt: ein Urteil, oder die Bindung der Vorlage ('' = keine). */
async function aufKette(u: Pick<Umgebung, 'fetchFn' | 'apiBasis'>, K: string): Promise<{ lage: ZahlLage } | { bindung: string }> {
  const { status, json } = await holeJson(u, `${u.apiBasis}/quanten-w/note?k=${K}`, NOTE_MAX);
  if (status === 404) return { lage: 'unbekannt' };
  const n = json as { k?: unknown; tot?: unknown; urteil?: unknown; probe_art?: unknown; vorlage?: { bindung?: unknown } | null } | null;
  if (!n || typeof n !== 'object' || n.k !== K) throw new QuantenSFehler('Token auf der Kette nicht lesbar', 'antwort');
  if (n.tot === true) {
    const lage = typeof n.urteil === 'string' && Object.prototype.hasOwnProperty.call(URTEILE, n.urteil) ? URTEILE[n.urteil] : undefined;
    if (!lage) throw new QuantenSFehler('Token beendet, das Urteil ist nicht lesbar', 'antwort');
    return { lage };
  }
  if (n.probe_art !== 3) throw new QuantenSFehler('Token auf der Kette ist keiner fuer Zahlungen', 'pruefung');
  if (n.vorlage === undefined) return { bindung: '' };
  if (typeof n.vorlage?.bindung !== 'string') throw new QuantenSFehler('Vorlage auf der Kette nicht lesbar', 'antwort');
  return { bindung: n.vorlage.bindung };
}

/**
 * Ein Durchgang: nachsehen, offenlegen, wo es noch fehlt, und sagen, wie es steht.
 * vorOffenlegen laeuft, bevor y und x zum ersten Mal hinausgehen; wirft es, bleiben sie hier.
 */
export async function zahlRunde(u: Pick<Umgebung, 'fetchFn' | 'apiBasis'>, z: LaufendeZahlung, vorOffenlegen?: () => Promise<void>): Promise<ZahlLage> {
  const genug = zahlGenug(z.t, z.validatoren.length);
  if (new Set(z.validatoren.map((x) => x.adresse)).size !== z.validatoren.length) throw new QuantenSFehler('Zahlung: ein Validator doppelt', 'geraet');
  const K = z.v.k;
  const eigene = vorlageBinden(z.v, z.o);
  const kette = await aufKette(u, K);
  if ('lage' in kette) return kette.lage;
  if (kette.bindung === '') return 'ohne_vorlage';
  if (kette.bindung !== eigene) return 'fremd';

  /** Sein Stand zur eigenen, endgueltigen Vorlage; null = nicht erreichbar, noch nicht so weit oder unbrauchbar. */
  const stand = async (x: ZahlValidator, antwort: () => Promise<unknown>): Promise<ZahlungStand | null> => {
    try {
      const s = zahlungStandLesen(await antwort(), K, x.adresse);
      return s.vorlage === eigene && s.endgueltig ? s : null;
    } catch (e) {
      if (e instanceof QuantenSFehler) return null;
      throw e;
    }
  };
  const url = (x: ZahlValidator): string => `${x.api}/quanten-w/validator/zahlung`;
  const vorher = await Promise.all(z.validatoren.map((x) => stand(x, async () => (await holeJson(u, `${url(x)}?k=${K}`, STAND_MAX)).json)));
  if (vorher.filter((s) => s !== null).length < genug) return 'wartet';

  const koerper: unknown = JSON.parse(offenlegungKoerper(z.v, z.o, kette.bindung));
  await vorOffenlegen?.();
  const nachher = await Promise.all(z.validatoren.map((x, i) => {
    if (vorher[i]?.offengelegt) return vorher[i];
    return stand(x, async () => objektAus(await senden(u, url(x), koerper, STAND_MAX, 'Offenlegung'), 'Offenlegung'));
  }));
  if (nachher.filter((s) => s?.durchgefallen).length >= genug) return 'durchgefallen';
  return nachher.some((s) => s?.offengelegt) ? 'offengelegt' : 'wartet';
}
