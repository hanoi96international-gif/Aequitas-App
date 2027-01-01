// Quantengeld QK3: eine vorgelegte Zahlung zu Ende bringen (aequitas
// forschung/quantengeld/UMSTELLUNG.md 3.4, "So zahlt die App ueber die Dienste";
// x/humanity/keeper/quanten_s_zahlung_dienst.go).
//
// Die Vorlage steht schon auf der Kette. Jetzt braucht die Kette die Messung der
// Inhaberin (y, x und Salz) und die Werte der Validatoren. zahlRunde macht einen
// Durchgang und sagt, wie es steht; der Aufrufer wiederholt ihn mit Pausen, bis
// die Kette geurteilt hat, und merkt sich y, x und Salz so lange im Geraet.
//
// WANN y UND x HERAUSGEHEN: erst, wenn die Vorlage auf der Kette die eigene ist und t
// Validatoren (die Schwelle des Tokens) sie endgueltig nennen. Vorher koennte sie noch
// aus der Kette fallen, und wer dann y, x und den Schluessel hat, unterschreibt eine
// neue. Danach legt die Bindung alles fest, und sie duerfen an alle.
//
// WEM DIE APP GLAUBT: ob bezahlt ist, nur der Kette, so wie sie der eigene Knoten zeigt.
// Was die Dienste melden, entscheidet nur, wann offengelegt wird und was die Seite als
// Zwischenstand zeigt, und zaehlt erst, wenn t es melden: Bis zu t - 1 luegende
// Validatoren bringen die App weder dazu, etwas herauszugeben, noch zu einem falschen
// Zwischenstand. Ab t kennen sie zusammen ohnehin die Werte des Tokens; bei einem
// einzigen Validator ist das er allein.
// Aufhalten koennen die Zahlung schon v - t + 1, wenn sie schweigen oder "noch nicht
// endgueltig" melden (bei t = v einer): Dann bleiben y und x hier, die Lage bleibt
// wartet, und der Wert kommt mit dem Ende der Laufzeit zurueck. Ohne t Validatoren
// koennte auch die Kette nicht buchen.
//
// GRENZEN: eine Anfrage an den Knoten und hoechstens zwei je Validator, jede mit Frist.
// Die Groesse einer Antwort prueft die App erst, wenn sie geladen ist (fetch gibt sie
// hier nur ganz heraus): Bis zur Frist kann ein boeser Validator Speicher fuellen.
import { QuantenSFehler, V_MAX } from './quantenS';
import { objektAus, senden } from './quantenSDienstAusgabe';
import { apiPruefen, holeJson, type Umgebung } from './quantenSInhaberin';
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
 * Von der Kette, das Urteil zu K: `bezahlt`, `zurueck` (zu spaet, der ganze Wert ist
 * zurueck), `abgelaufen` (Ende der Laufzeit, Wert zurueck). So sieht es der eigene Knoten
 * in seinem neuesten Block. Der kann noch zurueckfallen, dann ist die Lage wieder offen:
 * y, x und Salz behaelt der Aufrufer, bis das Urteil einige Zeit steht. Welche Vorlage
 * bezahlt wurde, sagt der Knoten nach dem Urteil nicht mehr.
 * Von der Kette, sonst: `unbekannt` (K steht nicht dort: noch nicht oder schon
 * vergessen), `ohne_vorlage` (die Vorlage fehlt noch), `fremd` (eine andere Vorlage:
 * Jemand hat den Schluessel).
 * Von den Diensten: `wartet` (zu wenige nennen die Vorlage endgueltig oder haben die
 * Messung), `offengelegt` (t haben die Messung, mindestens ein ehrlicher also auch),
 * `durchgefallen` (t melden, dass die Messung nicht besteht; der Wert kommt am Ende der
 * Laufzeit zurueck).
 */
export type ZahlLage = 'bezahlt' | 'zurueck' | 'abgelaufen' | 'unbekannt' | 'ohne_vorlage' | 'fremd' | 'wartet' | 'offengelegt' | 'durchgefallen';

const URTEILE: Record<string, ZahlLage> = { eingeloest: 'bezahlt', zurueck: 'zurueck', abgelaufen: 'abgelaufen' };

/** Eine Schnittstelle in einer Schreibweise. Die URL-Klasse der App laesst Grossbuchstaben im Namen stehen. */
export function einheitlich(api: string): string {
  const u = new URL(api);
  return `${u.protocol}//${u.host.toLowerCase()}${u.pathname}`;
}

/** Was die Kette zum Token sagt: ein Urteil, oder die Bindung der Vorlage ('' = keine). */
async function aufKette(u: Pick<Umgebung, 'fetchFn' | 'apiBasis'>, z: LaufendeZahlung): Promise<{ lage: ZahlLage } | { bindung: string }> {
  const K = z.v.k;
  const { status, json } = await holeJson(u, `${u.apiBasis}/quanten-w/note?k=${K}`, NOTE_MAX);
  if (status === 404) return { lage: 'unbekannt' };
  const n = json as { k?: unknown; tot?: unknown; urteil?: unknown; probe_art?: unknown; n?: unknown; t?: unknown; v?: unknown; vorlage?: { bindung?: unknown } | null } | null;
  if (!n || typeof n !== 'object' || n.k !== K) throw new QuantenSFehler('Token auf der Kette nicht lesbar', 'antwort');
  if (n.tot === true) {
    const lage = typeof n.urteil === 'string' && Object.prototype.hasOwnProperty.call(URTEILE, n.urteil) ? URTEILE[n.urteil] : undefined;
    if (!lage) throw new QuantenSFehler('Token beendet, das Urteil ist nicht lesbar', 'antwort');
    return { lage };
  }
  if (n.probe_art !== 3) throw new QuantenSFehler('Token auf der Kette ist keiner fuer Zahlungen', 'pruefung');
  if (n.n !== z.o.y.length || n.t !== z.t || n.v !== z.validatoren.length) throw new QuantenSFehler('Token auf der Kette hat andere Stellen, Schwelle oder Validatoren', 'pruefung');
  if (n.vorlage === undefined) return { bindung: '' };
  if (typeof n.vorlage?.bindung !== 'string') throw new QuantenSFehler('Vorlage auf der Kette nicht lesbar', 'antwort');
  return { bindung: n.vorlage.bindung };
}

/**
 * Ein Durchgang: nachsehen, offenlegen, wo es noch fehlt, und sagen, wie es steht.
 * vorOffenlegen laeuft in jedem Durchgang, in dem y und x an jemanden hinausgehen sollen,
 * und zwar davor; wirft es, bleiben sie in diesem Durchgang hier.
 */
export async function zahlRunde(u: Pick<Umgebung, 'fetchFn' | 'apiBasis'>, z: LaufendeZahlung, vorOffenlegen?: () => Promise<void>): Promise<ZahlLage> {
  const v = z.validatoren.length;
  if (!Number.isInteger(z.t) || z.t < 1 || z.t > v || v > V_MAX) throw new QuantenSFehler('Zahlung: Schwelle oder Validatoren', 'geraet');
  // Ihre Antworten sind nicht unterschrieben: nur https, und dieselbe Schnittstelle zaehlt
  // nur einmal, auch anders geschrieben. Zwei Namen fuer einen Dienst erkennt die App nicht.
  const apis = z.validatoren.map((x) => apiPruefen(x.api));
  if (new Set(z.validatoren.map((x) => x.adresse)).size !== v || new Set(apis.map(einheitlich)).size !== v) throw new QuantenSFehler('Zahlung: ein Validator doppelt', 'geraet');
  const K = z.v.k;
  const eigene = vorlageBinden(z.v, z.o);
  const kette = await aufKette(u, z);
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
  const url = (i: number): string => `${apis[i]}/quanten-w/validator/zahlung`;
  const vorher = await Promise.all(z.validatoren.map((x, i) => stand(x, async () => (await holeJson(u, `${url(i)}?k=${K}`, STAND_MAX)).json)));
  if (vorher.filter((s) => s !== null).length < z.t) return 'wartet';

  const koerper: unknown = JSON.parse(offenlegungKoerper(z.v, z.o, kette.bindung));
  if (vorher.some((s) => !s?.offengelegt)) await vorOffenlegen?.();
  const nachher = await Promise.all(z.validatoren.map((x, i) => {
    if (vorher[i]?.offengelegt) return vorher[i];
    return stand(x, async () => objektAus(await senden(u, url(i), koerper, STAND_MAX, 'Offenlegung'), 'Offenlegung'));
  }));
  if (nachher.filter((s) => s?.durchgefallen).length >= z.t) return 'durchgefallen';
  return nachher.filter((s) => s?.offengelegt).length >= z.t ? 'offengelegt' : 'wartet';
}
