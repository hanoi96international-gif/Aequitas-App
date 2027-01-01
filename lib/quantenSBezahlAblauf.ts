// Quantengeld: was die Seite „Bezahlen“ tut (QA3c), ohne ihre Oberflaeche.
//
//   angebotHolen     prueft den Auftrag und rechnet aus, was er kostet. Die Seite
//                    zeigt das der Person, bevor sie freigibt.
//   freigeben        nach der Bestaetigung: holt, wenn noetig, Geld aus dem Tresor,
//                    entsperrt die Wallet und gibt die Zahlung frei. Alles Weitere
//                    macht der Lauf im Hintergrund (lib/quantenSHintergrund.ts).
//   nachfuellen      dasselbe Holen, wenn vor dem Binden Geld fuer das Pfand fehlt.
//   zahlungAufgeben  bricht eine Zahlung ab, die nicht mehr weitergeht, mit den
//                    Rueckfragen, die zahlungAbbrechen verlangt (Nr. 222).
//
// AUS DEM TRESOR geht nur, was die Person gesehen hat, und zu jeder Bestaetigung
// hoechstens einmal: Ein Angebot gilt fuer genau einen Aufruf, und die Aufrufe
// laufen nacheinander. Vor jedem Senden plant es neu und prueft noch einmal, ob
// die Zahlung gehen kann und das Geld noch braucht. Reicht das Guthaben
// inzwischen (etwa weil ein Senden mit unklarem Ausgang doch gebucht ist), sendet
// es nichts; braucht es mehr als bestaetigt, wirft es AngebotVeraltet, und die
// Seite legt ein neues vor.
import { QuantenSFehler } from './quantenS';
import { AusgabeVerloren, vorbei } from './quantenSDienstAusgabe';
import { deckungAbwarten, deckungPlanen, pfandFuer, pfandPlanen, type DeckungPlan, type DeckungWege } from './quantenSDeckung';
import type { Umgebung } from './quantenSInhaberin';
import { holeLaufzeitAb } from './quantenSPraeparator';
import { VerlustBestaetigen, ZahlungVerloren, nochBelegt, pfandFehlt, schadenAnsehen, zahlungAbbrechen, zahlungFreigeben, zahlungVorpruefen, type Auftrag, type ZahlungWege } from './quantenSZahlung';

/** entsperren und ausTresor muessen von selbst in begrenzter Zeit enden: Freigeben und Nachfuellen warten in einer Reihe darauf. Eine Frist hier waere falsch, denn danach koennte ein spaetes Senden neben dem naechsten laufen. */
export interface BezahlWege {
  u: Umgebung;
  w: ZahlungWege;
  d: DeckungWege;
  /** Adresse der eigenen Wallet */
  wallet: string;
  /** Fragt die Person nach Biometrie oder Code; wirft, wenn sie ablehnt oder nicht rechtzeitig antwortet (ENTSPERREN_MS in contexts/QuantengeldContext.tsx). */
  entsperren: () => Promise<void>;
  /** Sendet aus dem Tresor an die Wallet (hooks/use-tresor-senden.ts). Wirft nur, wenn sicher nichts gesendet ist; ist der Ausgang unklar, endet es ohne Fehler. */
  ausTresor: (t: NonNullable<DeckungPlan['ausTresor']>, wallet: string) => Promise<void>;
  /** Stoesst den Lauf im Hintergrund an (contexts/QuantengeldContext.tsx): Erst jetzt gibt es fuer ihn etwas zu tun. */
  anstossen: () => void;
}

export interface Angebot extends Auftrag {
  /** Mikro-AEQ, die zusaetzlich gebunden und erst Tage spaeter wieder frei werden */
  pfand: number;
  plan: DeckungPlan;
  /** Der neue Token hat eine Laufzeit: Loest ihn niemand ein, kommt sein Wert danach zurueck. Das gilt ab einem Stichtag, den der Knoten nennt; vorbei ist er erst, wenn die Uhr des Geraets es sagt und der Knoten einen Block danach hat. Sagt der Knoten es nicht, ist es false: lieber zu viel gewarnt als zu wenig. */
  laeuftAb: boolean;
}

/** Das Angebot gilt nicht (mehr): Es braucht mehr oder etwas anderes aus dem Tresor, als die Person bestaetigt hat, die Zahlung braucht es nicht mehr, die Wallet ist eine andere, oder es ist schon verwendet. Gesendet ist nichts. */
export class AngebotVeraltet extends QuantenSFehler {
  constructor() {
    super('das Angebot gilt nicht mehr, es braucht eine neue Bestaetigung', 'kette');
  }
}

/** Was der Person vorliegt und noch nicht verwendet ist. Eine Kopie oder ein selbst gebautes Angebot steht nicht darin und gilt nicht; aendern laesst es sich auch nicht (einfrieren). */
const offen = new WeakSet<object>();
function vorlegen<T extends object>(angebot: T): T {
  offen.add(einfrieren(angebot));
  return angebot;
}
/** Friert x samt allem darin ein. */
function einfrieren<T extends object>(x: T): T {
  for (const y of Object.values(x)) if (y && typeof y === 'object') einfrieren(y);
  return Object.freeze(x);
}
/** Eine Bestaetigung gilt fuer genau einen Aufruf, auch wenn der scheitert. */
function verwenden(angebot: object): void {
  if (!offen.delete(angebot)) throw new AngebotVeraltet();
}

let reihe: Promise<unknown> = Promise.resolve();
/** Freigeben und Nachfuellen laufen nacheinander; ein Fehler haelt den naechsten Aufruf nicht auf. */
function nacheinander<T>(f: () => Promise<T>): Promise<T> {
  const lauf = reihe.then(f, f);
  reihe = lauf.catch(() => undefined);
  return lauf;
}

export async function angebotHolen(b: BezahlWege, { an, deckung }: Auftrag): Promise<Angebot> {
  an = { ...an }; // Eingefroren wird die Kopie, nicht das Objekt des Aufrufers.
  await zahlungVorpruefen(b.u, b.w, { an, deckung, ausgeber: b.wallet });
  const ab = await holeLaufzeitAb(b.u.fetchFn, b.u.apiBasis);
  return vorlegen({ an, deckung, pfand: pfandFuer(deckung), plan: await deckungPlanen(b.d, b.wallet, deckung), laeuftAb: ab !== null && ab > 0 && (await vorbei(b.u, ab)) });
}

/** Der Plan fuer das Pfand allein: Der Token der laufenden Zahlung ist schon ausgegeben. null: Ihr fehlt kein Pfand (mehr), oder es gibt sie nicht. */
export async function pfandAngebot(b: BezahlWege, deckung: number): Promise<DeckungPlan | null> {
  if (!(await pfandFehlt(b.u, { deckung, ausgeber: b.wallet }))) return null;
  return vorlegen(await pfandPlanen(b.d, b.wallet, deckung));
}

/**
 * Holt, was nach dem neuen Plan fehlt, und wartet darauf. unnoetig: Braucht die
 * Zahlung es inzwischen nicht mehr (der Lauf hat gebunden, bevor es hier zu sehen
 * war), ist nichts mehr abzuwarten.
 * GRENZE: Verglichen wird die Gebuehr, wie sie aus der Auskunft des Knotens folgt.
 * Die Ueberweisung selbst traegt keine Obergrenze dafuer; zoege die Kette mehr ab,
 * koennte die App es nicht verhindern.
 */
async function auffuellen(b: BezahlWege, bestaetigt: DeckungPlan, neu: DeckungPlan, unnoetig?: () => Promise<boolean>): Promise<void> {
  if (neu.ausgeber !== bestaetigt.ausgeber) throw new AngebotVeraltet();
  const t = neu.ausTresor;
  if (!t) return;
  const max = bestaetigt.ausTresor;
  if (!max || max.von !== t.von || t.mikro > max.mikro || t.gebuehr > max.gebuehr) throw new AngebotVeraltet();
  await b.ausTresor(t, neu.ausgeber);
  if (!(await deckungAbwarten(b.d, neu, b.u.warten)) && !(await unnoetig?.())) throw new QuantenSFehler('das Geld aus dem Tresor ist noch nicht auf der Wallet angekommen', 'netz');
}

/** Nach der Bestaetigung der Person. Danach laeuft die Zahlung von allein; scheitert etwas davor, ist nichts freigegeben. */
export function freigeben(b: BezahlWege, a: Angebot): Promise<void> {
  return nacheinander(async () => {
    verwenden(a);
    const f = { an: a.an, deckung: a.deckung, ausgeber: a.plan.ausgeber };
    const neu = await deckungPlanen(b.d, b.wallet, a.deckung);
    await zahlungVorpruefen(b.u, b.w, f);
    // Erst das Geld: Die Abfrage des Tresors sperrt die Wallet wieder.
    await auffuellen(b, a.plan, neu);
    await b.entsperren();
    await zahlungFreigeben(b.u, b.w, f);
    b.anstossen(); // entsperren stiess ihn an, als die Zahlung noch nicht eingetragen war
  });
}

/** Nach der Bestaetigung eines pfandAngebot: das fehlende Geld aus dem Tresor holen. Binden tut danach der Lauf. */
export function nachfuellen(b: BezahlWege, bestaetigt: DeckungPlan): Promise<void> {
  return nacheinander(async () => {
    verwenden(bestaetigt);
    const { deckung } = bestaetigt;
    const neu = await pfandPlanen(b.d, b.wallet, deckung);
    const fehlt = () => pfandFehlt(b.u, { deckung, ausgeber: neu.ausgeber });
    if (!(await fehlt())) throw new AngebotVeraltet();
    await auffuellen(b, bestaetigt, neu, async () => !(await fehlt()));
    b.anstossen();
  });
}

export type Rueckfrage =
  /** Gesicherte Daten sind beschaedigt; aufraeumen? verlust: Danach kann Geld verloren sein, ohne dass die App den Token nennen kann; deckung: sein Wert in Mikro-AEQ, wenn bekannt, dazu kommt sein Pfand (schadenAnsehen). */
  | { art: 'beschaedigt'; verlust: boolean; deckung?: number }
  /** Der Token ist nicht mehr zu verwenden; seinen Wert aufgeben? pfand: Mikro-AEQ, die mit ihm gebunden sind (0 = keine). gesendet: Die empfangende Person kann ihn vielleicht noch einloesen, dann kommt das Pfand zurueck. laeuftAb: Sekunden; dann kommt der Wert von allein zurueck, wenn ihn bis dahin niemand einloest, das Pfand sieben Tage spaeter; null = beides nie. */
  | { art: 'verlust'; k: string; deckung: number; pfand: number; gesendet: boolean; laeuftAb: number | null };

/**
 * nein: Die Person will nicht, und es ist nichts geaendert. erledigt: Fuer die
 * Zahlung ist nichts mehr zu tun; holt sie noch einen Token zurueck, macht das der
 * Lauf. belegt: Sie ist weg, aber im Geraet liegt noch etwas, das jede neue sperrt
 * (nochBelegt); damit kommt die Person nur auf der Token-Seite weiter.
 */
export type Aufgegeben = 'nein' | 'erledigt' | 'belegt';

/**
 * Die Zahlung aufgeben. Jede Rueckfrage stellt es hoechstens einmal und nur, wenn
 * es ohne sie nicht weitergeht. Laesst sich der Token noch verwenden, wirft es.
 */
export async function zahlungAufgeben(u: Umgebung, fragen: (r: Rueckfrage) => Promise<boolean>): Promise<Aufgegeben> {
  const opt: { verlorenAufraeumen?: boolean; tokenAufgeben?: string } = {};
  for (;;) {
    try {
      await zahlungAbbrechen(u, opt);
      return (await nochBelegt(u)) ? 'belegt' : 'erledigt';
    } catch (e) {
      if (!opt.verlorenAufraeumen && (e instanceof ZahlungVerloren || e instanceof AusgabeVerloren)) {
        if (!(await fragen({ art: 'beschaedigt', ...(await schadenAnsehen(u)) }))) return 'nein';
        opt.verlorenAufraeumen = true;
      } else if (opt.tokenAufgeben === undefined && e instanceof VerlustBestaetigen) {
        if (!(await fragen({ art: 'verlust', k: e.k, deckung: e.deckung, pfand: e.pfand, gesendet: e.gesendet, laeuftAb: e.laeuftAb }))) return 'nein';
        opt.tokenAufgeben = e.k;
      } else throw e;
    }
  }
}
