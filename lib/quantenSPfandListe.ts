// Quantengeld: die Pfaender der Inhaberin, die noch auf der Kette liegen (OFFEN
// Nr. 224). Die Bindung eines Tokens nimmt der Menschen-Wallet ein Pfand
// (Deckung plus 10 %). Zurueck kommt es erst sieben Tage nach dem Ende des
// Tokens und nur, wenn jemand es mit der Kennung K des Tokens anfordert. Der
// Knoten zeigt einen beendeten Token aber nur fuer etwa acht Tage sicher. Darum
// merkt sich das Geraet jedes K, bevor es bindet (einloesen in
// lib/quantenSInhaberin.ts), und vergisst es erst, wenn das Pfand zurueck ist
// (pfaenderHolen ebendort) oder die Kette an 30 Tagen kein Pfand dazu kannte.
// Das zweite ist noetig, denn nicht jedes kommt zurueck: Besteht ein Nachweis
// einer Faelschung, bekommt es die andere Annahmestelle.
//
// Ein K ist oeffentlich (es steht in der Ausgabe auf der Kette). Die Liste
// liegt darum in der Ablage der App, nicht im sicheren Speicher. Was darin
// steht, ist nie eine Aussage ueber Geld: Ob ein Pfand da ist, sagt die Kette.
import { QuantenSFehler, type QuantenSArt } from './quantenS';
import type { Speicher } from './quantenSInhaberin';

export const PFAENDER = 'aequitas.quantenS.inhaberin.pfaender';
/** So viele Pfaender duerfen zugleich offen sein. */
export const PFAENDER_MAX = 256;
const EINTRAG_MAX = 256;
const HEX64 = /^[0-9a-f]{64}$/;

export interface PfandEintrag {
  /** Token */
  k: string;
  /** Mikro-AEQ, wie die Kette es zuletzt nannte; 0 = noch nicht gesehen */
  betrag: number;
  /** Sekunden: erst danach zahlt die Kette zurueck; 0 = der Token lief zuletzt noch */
  nach: number;
  /** Sekunden: zuletzt bei der Kette nachgesehen oder es versucht; 0 = noch nie. Wer am laengsten nicht dran war, kommt zuerst. */
  zuletzt: number;
  /** wie oft (hoechstens einmal am Tag) die Kette kein Pfand mehr kannte */
  leer: number;
  /** Der Knoten hat die Rueckgabe angenommen; sie steht vielleicht noch nicht auf der Kette. */
  geholt: boolean;
}

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

const zahl = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

function eintragAus(x: Partial<PfandEintrag> | null): PfandEintrag | null {
  if (!x || typeof x !== 'object' || typeof x.k !== 'string' || !HEX64.test(x.k)) return null;
  const { k, betrag, nach, zuletzt, leer, geholt } = x;
  if (!zahl(betrag) || !zahl(nach) || !zahl(zuletzt) || !zahl(leer) || typeof geholt !== 'boolean') return null;
  return { k, betrag, nach, zuletzt, leer, geholt };
}

/**
 * Die gemerkten Pfaender. Ist die Liste beschaedigt, liest es daraus noch jedes
 * K, das sich finden laesst: Die Kette wird zu jedem gefragt, ein falsches kostet
 * nur diese Fragen, ein verlorenes das Pfand.
 */
export async function pfaenderLesen(ablage: Speicher): Promise<PfandEintrag[]> {
  const roh = await ablage.lesen(PFAENDER);
  if (roh === null) return [];
  const text = roh.slice(0, PFAENDER_MAX * EINTRAG_MAX);
  try {
    const l = (JSON.parse(text) as Partial<PfandEintrag>[]).map(eintragAus);
    if (l.length <= PFAENDER_MAX && l.every((e) => e !== null) && new Set(l.map((e) => e!.k)).size === l.length) return l as PfandEintrag[];
  } catch {
    // unten
  }
  return [...new Set(text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g) ?? [])].slice(0, PFAENDER_MAX).map(neuerEintrag);
}

const neuerEintrag = (k: string): PfandEintrag => ({ k, betrag: 0, nach: 0, zuletzt: 0, leer: 0, geholt: false });

/** Lesen, aendern, schreiben: immer nacheinander, sonst ginge ein Eintrag verloren. Ein Fehler haelt die naechsten nicht auf. */
let reihe: Promise<unknown> = Promise.resolve();
function aendern(ablage: Speicher, f: (l: PfandEintrag[]) => PfandEintrag[]): Promise<void> {
  const lauf = reihe.then(async () => {
    const l = await pfaenderLesen(ablage);
    const neu = f(l);
    if (neu !== l) await ablage.schreiben(PFAENDER, JSON.stringify(neu), false);
  });
  reihe = lauf.catch(() => undefined);
  return lauf;
}

/** Ein K merken, bevor sein Pfand gegeben wird. Wirft, wenn das nicht gelingt oder die Liste voll ist: Dann darf nichts gebunden werden. */
export async function pfandMerken(ablage: Speicher | undefined, k: string): Promise<void> {
  if (!HEX64.test(k)) fehler('K', 'eingabe');
  if (!ablage) fehler('keine Ablage fuer das Pfand', 'geraet');
  await aendern(ablage, (l) => {
    if (l.some((e) => e.k === k)) return l;
    if (l.length >= PFAENDER_MAX) fehler('zu viele offene Pfaender', 'reihenfolge');
    return [...l, neuerEintrag(k)];
  });
}

/** Den Eintrag zu k ersetzen oder (null) entfernen. Steht er nicht mehr da, bleibt es dabei. */
export function pfandSetzen(ablage: Speicher, k: string, neu: PfandEintrag | null): Promise<void> {
  return aendern(ablage, (l) => (l.some((e) => e.k === k) ? l.flatMap((e) => (e.k !== k ? [e] : neu ? [neu] : [])) : l));
}
