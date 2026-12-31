// Quantengeld QK3: mit einem Token aus dem Vorrat bezahlen, von der Freigabe bis zum
// Urteil der Kette (aequitas forschung/quantengeld/UMSTELLUNG.md 3.4). Der Vorrat:
// quantenSZahlBestand.ts; ein Durchgang ueber die Validatoren: quantenSZahlAblauf.ts.
//
//   zahlenBeginnen  waehlt den Token, zieht das Salz und sichert die Vorlage, BEVOR sie
//                   hinausgeht. Eine zweite Vorlage zu einem Token nimmt die Kette nie an;
//                   mit einem verlorenen Salz laege sein Wert bis zum Ende der Laufzeit fest.
//   zahlSchritt     reicht die Vorlage ein, legt y und x offen, sobald sie endgueltig ist,
//                   und haelt das Urteil der Kette fest. Nach jedem Abbruch einfach
//                   wieder aufrufen.
//
// Bezahlt ist erst, was die Kette sagt. Das Urteil steht im neuesten Block, und der kann
// zurueckfallen: Bis es FEST lang dasselbe ist, behaelt das Geraet y, x und Salz und
// sieht weiter nach; faellt es zurueck, geht die Zahlung weiter. Ein Token zahlt genau
// einmal; was vom Wert uebrig ist, geht als Wechselgeld an die eigene Wallet.
import { QuantenSFehler, fehlerMeldung, type QuantenSArt } from './quantenS';
import { SENDEN_RESERVE } from './quantenSAusgeberRunde';
import { schluesselVon, senden, vorbeiVorab, type AusgabeWege } from './quantenSDienstAusgabe';
import type { Umgebung } from './quantenSInhaberin';
import { zufallHex } from './geheimAblage';
import { zahlRunde, type LaufendeZahlung, type ZahlLage } from './quantenSZahlAblauf';
import { AUSGABE_NICHT_MEHR, FEST, FremdeVorlage, bestandLesen, bestandNacheinander, tokenAufKette, tokenHolen, tokenMessung, tokenSichern, zahlungOffen, type ZahlToken, type ZahlUrteil } from './quantenSZahlBestand';
import { vorlagePruefen, vorlegenAngaben, type Offenlegung, type ZahlVorlage } from './quantenSVorlage';

/** quantenSVorlageGilt: So lange nach ihrem Beginn nimmt die Kette eine Vorlage an. */
const VORLAGE_GILT = 3600;
/** Danach kommt sie in keinen Block mehr (Buchzeit zwei Minuten vor dem Block, eine Stunde fuer die Uhren). */
export const VORLAGE_NICHT_MEHR = VORLAGE_GILT + 120 + 3600;
/** So viel Laufzeit muss ein Token noch haben: die Vorlage, ihre 30 Minuten und eine halbe Stunde Abstand. */
export const REST_MIN = VORLAGE_GILT + 3600;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/** Bereite Token dieser Wallet, die reichen: zuerst der kleinste, bei gleichem Wert der, der zuerst ablaeuft. */
export function passendeToken(liste: ZahlToken[], wallet: string, betrag: number, jetzt: number): ZahlToken[] {
  return liste.filter((z) => z.stand === 'bereit' && z.ausgeber === wallet.toLowerCase() && z.deckung >= betrag && z.laeuftAb! > jetzt + REST_MIN)
    .sort((a, b) => a.deckung - b.deckung || a.laeuftAb! - b.laeuftAb!);
}

/**
 * Eine Zahlung mit der Freigabe der Person beginnen: `betrag` Mikro-AEQ von `wallet` an `an`. Sieht
 * auf der Kette nach, dass der Token lebt, genug wert ist und noch keine Vorlage hat.
 * Wirft FremdeVorlage, wenn doch.
 */
export function zahlenBeginnen(u: Umgebung, f: { wallet: string; an: string; betrag: number }): Promise<ZahlToken> {
  return bestandNacheinander(async () => {
    const jetzt = Math.floor(u.jetzt() / 1000);
    const passend = passendeToken(await bestandLesen(u), f.wallet, f.betrag, jetzt);
    for (const z of passend) {
      const v: ZahlVorlage = { k: z.k, an: f.an.trim().toLowerCase(), betrag: f.betrag, wechsel: z.ausgeber, beginn: jetzt };
      vorlagePruefen(v);
      const st = await tokenAufKette(u, z);
      if (st.lage === 'anders') fehler(`Token auf der Kette ist ein anderer (${st.feld})`, 'pruefung');
      if (st.lage !== 'lebt') continue;
      if (st.vorgelegt) throw new FremdeVorlage(z.k);
      if (st.wert < f.betrag) continue;
      return tokenSichern(u, { ...z, stand: 'vorgelegt', vorlage: v, salz: zufallHex(u, 32) });
    }
    return fehler('kein Token im Geraet reicht fuer diesen Betrag', 'reihenfolge');
  });
}

export interface ZahlSchritt {
  token: ZahlToken;
  /** `nicht_vorgelegt`: Die Vorlage kam nie in einen Block, der Token ist wieder bereit. */
  lage: ZahlLage | 'nicht_vorgelegt' | 'unklar';
  /** `warten` bei einem Urteil: Es kann noch zurueckfallen. */
  weiter: 'warten' | 'fertig';
  /** Warum der Knoten die Vorlage gerade nicht annimmt; vielleicht kennt er sie schon. */
  hinweis?: string;
}

function laufende(z: ZahlToken): LaufendeZahlung {
  if (!z.vorlage || !z.salz) fehler('Zahlung im Geraet unvollstaendig', 'geraet');
  const o: Offenlegung = { ...tokenMessung(z), salz: z.salz };
  return { v: z.vorlage, o, t: z.t, validatoren: z.validatoren };
}

/** Ein Schritt der Zahlung mit dem Token k. */
export function zahlSchritt(u: Umgebung, w: Pick<AusgabeWege, 'wallet'>, k: string): Promise<ZahlSchritt> {
  return bestandNacheinander(async () => {
    let z = await tokenHolen(u, k);
    if (z.stand === 'beendet' && !zahlungOffen(z)) return { token: z, lage: z.urteil!, weiter: 'fertig' };
    if (!zahlungOffen(z)) fehler('mit diesem Token laeuft keine Zahlung', 'reihenfolge');
    const l = laufende(z);
    const vergessen = await vorbeiVorab(u, l.v.beginn + AUSGABE_NICHT_MEHR);
    const verfallen = await vorbeiVorab(u, l.v.beginn + VORLAGE_NICHT_MEHR);
    const fest = z.urteilSeit === undefined ? () => false : await vorbeiVorab(u, z.urteilSeit + FEST);
    const lage = await zahlRunde(u, l, async () => {
      if (!z.preisgegeben) z = await tokenSichern(u, { ...z, preisgegeben: true });
    });
    const urteil = urteilAus(z, lage, vergessen);
    if (urteil) return urteilHalten(u, z, urteil, fest);
    if (z.stand === 'beendet') {
      // Der Block mit dem Urteil ist zurueckgefallen: Die Zahlung laeuft wieder.
      const { urteil: _u, urteilSeit: _s, ...rest } = z;
      z = await tokenSichern(u, { ...rest, stand: 'vorgelegt' });
    }
    switch (lage) {
      case 'ohne_vorlage':
        return vorlegen(u, w, z, l, verfallen);
      case 'offengelegt':
        return { token: z.offengelegt ? z : await tokenSichern(u, { ...z, offengelegt: true }), lage, weiter: 'warten' };
      case 'durchgefallen':
        return { token: z.durchgefallen ? z : await tokenSichern(u, { ...z, durchgefallen: true }), lage, weiter: 'warten' };
      default:
        return { token: z, lage, weiter: 'warten' };
    }
  });
}

function urteilAus(z: ZahlToken, lage: ZahlLage, vergessen: () => boolean): ZahlUrteil | null {
  if (lage === 'bezahlt' || lage === 'zurueck' || lage === 'abgelaufen') return lage;
  if (lage !== 'unbekannt') return null;
  // Der Token stand auf der Kette, als die Zahlung begann. Einen beendeten vergisst sie nach gut zwei Stunden.
  return z.urteil ?? (vergessen() ? 'unklar' : null);
}

/** Das Urteil merken; nennt der Knoten es nach mehr als FEST noch einmal (fest), auch y, x und Salz loeschen. */
async function urteilHalten(u: Umgebung, z: ZahlToken, urteil: ZahlUrteil, fest: () => boolean): Promise<ZahlSchritt> {
  const jetzt = Math.floor(u.jetzt() / 1000);
  if (z.urteil !== urteil || z.urteilSeit === undefined || z.urteilSeit > jetzt) return { token: await tokenSichern(u, { ...z, stand: 'beendet', urteil, urteilSeit: jetzt }), lage: urteil, weiter: 'warten' };
  if (!fest()) return { token: z, lage: urteil, weiter: 'warten' };
  const { x: _x, salz: _s, urteilSeit: _t, ...rest } = z;
  return { token: await tokenSichern(u, { ...rest, y: '' }), lage: urteil, weiter: 'fertig' };
}

/** Die Vorlage steht nicht auf der Kette: einreichen, solange sie gilt; ist sie sicher verfallen, ist der Token wieder frei. */
async function vorlegen(u: Umgebung, w: Pick<AusgabeWege, 'wallet'>, z: ZahlToken, l: LaufendeZahlung, verfallen: () => boolean): Promise<ZahlSchritt> {
  // Sind y und x schon hinausgegangen, zahlte mit ihnen und dem Schluessel jeder: nie wieder bereit.
  if (!z.preisgegeben && verfallen()) {
    const { vorlage: _v, salz: _s, ...rest } = z;
    return { token: await tokenSichern(u, { ...rest, stand: 'bereit' }), lage: 'nicht_vorgelegt', weiter: 'fertig' };
  }
  const wartet: ZahlSchritt = { token: z, lage: 'ohne_vorlage', weiter: 'warten' };
  if (Math.floor(u.jetzt() / 1000) > l.v.beginn + VORLAGE_GILT - SENDEN_RESERVE) return wartet;
  const q = vorlegenAngaben(await schluesselVon(w, z.ausgeber), z.ausgeber, z.n, l.v, l.o);
  try {
    // Dieselbe Vorlage noch einmal ist harmlos: Zu einem Token nimmt die Kette genau eine.
    await senden(u, `${u.apiBasis}/quanten-w/s_vorlegen`, { wallet: '', zeit: l.v.beginn, quanten_w: q }, 4096, 'Vorlage');
  } catch (e) {
    if (!(e instanceof QuantenSFehler) || e.art !== 'kette') throw e;
    return { ...wartet, hinweis: fehlerMeldung(e) || undefined };
  }
  return wartet;
}
