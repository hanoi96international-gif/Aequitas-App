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
// AUS DEM TRESOR geht nur, was die Person gesehen hat: Vor jedem Senden plant es
// neu. Reicht das Guthaben inzwischen (etwa weil ein Senden mit unklarem Ausgang
// doch gebucht ist), sendet es nichts; braucht es mehr als bestaetigt, wirft es
// AngebotVeraltet, und die Seite legt ein neues vor.
import { QuantenSFehler } from './quantenS';
import { AusgabeVerloren } from './quantenSDienstAusgabe';
import { deckungAbwarten, deckungPlanen, pfandFuer, pfandPlanen, type DeckungPlan, type DeckungWege } from './quantenSDeckung';
import type { Umgebung } from './quantenSInhaberin';
import { VerlustBestaetigen, ZahlungVerloren, zahlungAbbrechen, zahlungFreigeben, zahlungVorpruefen, type Auftrag, type ZahlungWege } from './quantenSZahlung';

export interface BezahlWege {
  u: Umgebung;
  w: ZahlungWege;
  d: DeckungWege;
  /** Adresse der eigenen Wallet */
  wallet: string;
  /** Fragt die Person nach Biometrie oder Code; wirft, wenn sie ablehnt. */
  entsperren: () => Promise<void>;
  /** Sendet aus dem Tresor an die Wallet (hooks/use-tresor-senden.ts). Wirft nur, wenn sicher nichts gesendet ist; ist der Ausgang unklar, endet es ohne Fehler. */
  ausTresor: (t: NonNullable<DeckungPlan['ausTresor']>, wallet: string) => Promise<void>;
}

export interface Angebot extends Auftrag {
  /** Mikro-AEQ, die zusaetzlich gebunden und erst Tage spaeter wieder frei werden */
  pfand: number;
  plan: DeckungPlan;
}

/** Es braucht mehr oder etwas anderes aus dem Tresor, als die Person bestaetigt hat. Gesendet ist nichts. */
export class AngebotVeraltet extends QuantenSFehler {
  constructor() {
    super('Guthaben oder Gebuehr haben sich geaendert', 'kette');
  }
}

export async function angebotHolen(b: BezahlWege, { an, deckung }: Auftrag): Promise<Angebot> {
  await zahlungVorpruefen(b.u, b.w, { an, deckung, ausgeber: b.wallet });
  return { an, deckung, pfand: pfandFuer(deckung), plan: await deckungPlanen(b.d, b.wallet, deckung) };
}

/** Der Plan fuer das Pfand allein: Der Token ist schon ausgegeben. */
export const pfandAngebot = (b: BezahlWege, deckung: number): Promise<DeckungPlan> => pfandPlanen(b.d, b.wallet, deckung);

async function auffuellen(b: BezahlWege, bestaetigt: DeckungPlan, neu: DeckungPlan): Promise<void> {
  const t = neu.ausTresor;
  if (!t) return;
  const max = bestaetigt.ausTresor;
  if (!max || max.von !== t.von || t.mikro > max.mikro || t.gebuehr > max.gebuehr) throw new AngebotVeraltet();
  await b.ausTresor(t, neu.ausgeber);
  if (!(await deckungAbwarten(b.d, neu, b.u.warten))) throw new QuantenSFehler('das Geld aus dem Tresor ist noch nicht auf der Wallet angekommen', 'netz');
}

/** Nach der Bestaetigung der Person. Danach laeuft die Zahlung von allein; scheitert etwas davor, ist nichts freigegeben. */
export async function freigeben(b: BezahlWege, a: Angebot): Promise<void> {
  // Erst das Geld: Die Abfrage des Tresors sperrt die Wallet wieder.
  await auffuellen(b, a.plan, await deckungPlanen(b.d, b.wallet, a.deckung));
  await b.entsperren();
  await zahlungFreigeben(b.u, b.w, { an: a.an, deckung: a.deckung });
}

export async function nachfuellen(b: BezahlWege, bestaetigt: DeckungPlan): Promise<void> {
  await auffuellen(b, bestaetigt, await pfandPlanen(b.d, b.wallet, bestaetigt.deckung));
}

export type Rueckfrage =
  /** Gesicherte Daten sind beschaedigt; aufraeumen? */
  | { art: 'beschaedigt' }
  /** Der Token ist nicht mehr zu verwenden; seinen Wert aufgeben? gesendet: Die empfangende Person kann ihn vielleicht noch einloesen. */
  | { art: 'verlust'; k: string; deckung: number; gesendet: boolean };

/**
 * Die Zahlung aufgeben. Jede Rueckfrage stellt es hoechstens einmal und nur, wenn
 * es ohne sie nicht weitergeht. false: Die Person will nicht, und es ist nichts
 * geaendert. Laesst sich der Token noch verwenden, wirft es.
 */
export async function zahlungAufgeben(u: Umgebung, fragen: (r: Rueckfrage) => Promise<boolean>): Promise<boolean> {
  const opt: { verlorenAufraeumen?: boolean; tokenAufgeben?: string } = {};
  for (;;) {
    try {
      await zahlungAbbrechen(u, opt);
      return true;
    } catch (e) {
      if (!opt.verlorenAufraeumen && (e instanceof ZahlungVerloren || e instanceof AusgabeVerloren)) {
        if (!(await fragen({ art: 'beschaedigt' }))) return false;
        opt.verlorenAufraeumen = true;
      } else if (opt.tokenAufgeben === undefined && e instanceof VerlustBestaetigen) {
        if (!(await fragen({ art: 'verlust', k: e.k, deckung: e.deckung, gesendet: e.gesendet }))) return false;
        opt.tokenAufgeben = e.k;
      } else throw e;
    }
  }
}
