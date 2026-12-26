// Quantengeld, Empfangen ohne Handarbeit (QA3c, Teil 1): der Briefkasten der
// eigenen Wallet, von allein geleert. briefeHolen legt jede Vorlage in den Eingang
// (lib/quantenSEingang.ts); eingeloest wird sie von empfangRunde
// (lib/quantenSEmpfang.ts).
//
// Denselben Kasten lesen runde (lib/quantenSPraepAblauf.ts) und oeffnungenSammeln
// (lib/quantenSStelleWegB.ts), beide nur auf den Seiten von Weg B und beide mit
// eigenem Zaehler. Sie brauchen auch die anderen Arten von Briefen. Quittieren
// loescht beim Knoten alle Briefe bis zu einer Nummer. Darum gilt hier:
//
//   - Vorlagen und Unlesbares sind mit dem Lesen erledigt. Liegt nichts anderes im
//     Kasten, quittiert es alles, und der naechste Aufruf beginnt wieder bei 0.
//   - Liegt ein Brief einer anderen Art darin, fragt es, ob diese Wallet oder
//     dieses Geraet in Weg B arbeitet (wegBArbeit). Wenn ja oder unklar, quittiert
//     es nur bis vor den ersten solchen Brief und merkt sich, bis wohin es gelesen
//     hat (BRIEFE_NACH). Dahinter quittiert es nichts mehr, bis es nach VON_VORN
//     Sekunden wieder bei 0 beginnt. Wenn nein, wartet niemand auf ihn, und er
//     geht mit weg.
//   - Ein Brief, dessen Absender die Uhr vorgeht, wird erst noch lesbar
//     (HuelleZuFrueh). Ab ihm bleibt alles liegen, und der naechste Aufruf liest
//     ihn noch einmal. Das gilt nur, wenn die Huelle die Zeit nennt, mit der er
//     beim Knoten eingeworfen wurde, wie bei jedem Absender dieser App: Der Knoten
//     nimmt hoechstens ZEIT_SPIEL Sekunden im Voraus an, und die eigene Uhr geht
//     hoechstens so weit nach (sonst liefert er nichts aus). Darum ist jeder
//     solche Brief spaetestens ZEIT_SPIEL Sekunden nach dem Einwurf lesbar, auch
//     wenn viele mit immer spaeteren Zeiten hintereinander liegen. Jede andere
//     Zeit ist erfunden: Der Brief gilt als unlesbar und haelt nichts auf.
//
// REIHENFOLGE: Es arbeitet Seite fuer Seite. Eine Vorlage liegt im Eingang, bevor
// ihr Brief quittiert ist. Endet die App dazwischen, kommt der Brief noch einmal,
// und die zweite Aufnahme aendert nichts. War sie inzwischen eingeloest, raeumt
// empfangRunde sie weg. Lehnt der Eingang eine Vorlage ab (er ist voll, oder ihr
// Absender hat dort schon EINGANG_JE_ABSENDER), geht ihr Brief trotzdem weg; sie
// kommt mit der naechsten Sendung ihres Absenders wieder.
//
// GRENZEN: hoechstens SEITEN_MAX Seiten je Aufruf (je Seite hoechstens 32 Briefe
// und 2 MB, lib/briefkasten.ts). Eine Vorlage passt immer in einen Brief
// (lib/quantenSHuelle.ts): Auf einen fehlenden Teil wartet es also nie.
import { ZEIT_SPIEL, abholen, quittieren } from './briefkasten';
import { adresseVon, fehlerMeldung, unterschreiben } from './quantenS';
import { schluesselAus } from './quantenSAusgeber';
import { vorlagenAufnehmen } from './quantenSEingang';
import { HuelleZuFrueh, Zusammensetzer, oeffnen, type Nachricht } from './quantenSHuelle';
import { holeJson, stand, type Speicher } from './quantenSInhaberin';
import type { WalletSchluessel } from './quantenSPraepAblauf';
import { bestellungenLesen } from './quantenSPraepAuftrag';
import { REGISTER_MAX, registerLesen } from './quantenSPraeparator';
import { annahmeWegBStand } from './quantenSStelleWegB';

/** Bis wohin welcher Kasten gelesen ist, solange nicht alles quittiert werden darf, und seit wann: {"an","nach","seit"}. */
export const BRIEFE_NACH = 'aequitas.quantenS.briefe.nach';
/** Hoechstens so viele Seiten Briefe je Aufruf. */
export const SEITEN_MAX = 8;
/** So lange (Sekunden) gilt BRIEFE_NACH. Danach liest es von vorn: Vielleicht arbeitet niemand mehr in Weg B, oder der Knoten zaehlt neu. */
export const VON_VORN = 86400;

export interface BriefUmgebung {
  fetchFn: typeof fetch;
  apiBasis: string;
  ablage: Speicher;
  /** Millisekunden */
  jetzt: () => number;
}

export interface BriefBericht {
  /** neu im Eingang */
  neu: { k: string; von: string }[];
  /**
   * Es liegen noch weitere Briefe im Kasten: bald noch einmal aufrufen, aber nie
   * ohne Pause. Ein Knoten, der das Quittieren bestaetigt und nichts loescht,
   * meldet es immer.
   */
  mehr: boolean;
  /** Gruende, aus denen ein Brief oder eine Vorlage nicht in den Eingang kam */
  abgelehnt: string[];
}

interface Zaehler {
  an: string;
  nach: number;
  /** Sekunden: Da begann es zuletzt bei 0. */
  seit: number;
}

/** Wo der Kasten von `an` weitergelesen wird. Ein beschaedigter oder abgelaufener Wert zaehlt wie keiner: Dann liest es von vorn. */
async function zaehlerLesen(ablage: Speicher, an: string, jetzt: number): Promise<Zaehler> {
  const roh = await ablage.lesen(BRIEFE_NACH);
  try {
    const o = JSON.parse(roh ?? 'null') as Partial<Zaehler> | null;
    if (o?.an === an && Number.isSafeInteger(o.nach) && o.nach! > 0 && Number.isSafeInteger(o.seit) && o.seit! <= jetzt && jetzt < o.seit! + VON_VORN) return { an, nach: o.nach!, seit: o.seit! };
  } catch {
    // unten: von vorn
  }
  return { an, nach: 0, seit: jetzt };
}

/**
 * Koennte jemand mit dieser Wallet oder auf diesem Geraet Briefe von Weg B
 * erwarten? Ausgeber und Praeparatorin stehen mit ihrer Wallet beim Knoten: der
 * eine, solange seine Bestellung gilt, die andere auch noch eine Weile nach dem
 * Abmelden. Eine Annahmestelle kennt nur ihr Geraet; sie wartet, solange ihr Token
 * auf der Kette lebt. Unklar heisst ja. Nicht bemerkt wird eine Annahmestelle,
 * die mit derselben Wallet auf einem anderen Geraet laeuft.
 */
async function wegBArbeit(u: BriefUmgebung, ich: string): Promise<boolean> {
  try {
    const annahme = await annahmeWegBStand(u);
    const token = annahme && (await stand(u, annahme.k));
    if (token && token.tot !== true) return true;
    const { json } = await holeJson(u, `${u.apiBasis}/quanten-w/praeparatoren`, REGISTER_MAX);
    const register = registerLesen(json);
    const bestellungen = bestellungenLesen(json);
    if (!register || !bestellungen) return true;
    return register.eintraege.some((e) => e.konto === ich) || bestellungen.some((b) => b.ausgeber === ich);
  } catch {
    return true;
  }
}

let reihe: Promise<unknown> = Promise.resolve();

/** Den Kasten der Wallet einmal leeren. Aufrufe laufen nacheinander. */
export function briefeHolen(u: BriefUmgebung, wallet: WalletSchluessel): Promise<BriefBericht> {
  const lauf = reihe.then(() => holen(u, wallet));
  reihe = lauf.catch(() => undefined);
  return lauf;
}

async function holen(u: BriefUmgebung, wallet: WalletSchluessel): Promise<BriefBericht> {
  const s = schluesselAus((await wallet.entsperren()).privateKey);
  const ich = adresseVon(s);
  const signer = { signMessage: async (n: string) => unterschreiben(s, n) };
  const jetzt = () => Math.floor(u.jetzt() / 1000);
  const zs = new Zusammensetzer();
  const start = await zaehlerLesen(u.ablage, ich, jetzt());
  const aus: BriefBericht = { neu: [], mehr: true, abgelehnt: [] };
  /** Weiter vorn liegt ein Brief, auf den Weg B wartet: nur noch merken, nichts mehr quittieren. */
  let belegt = start.nach > 0;
  /** Weiter vorn liegt ein Brief, der erst noch lesbar wird: auch nichts mehr merken. */
  let zuFrueh = false;
  let { nach } = start;
  for (let i = 0; i < SEITEN_MAX && aus.mehr; i++) {
    const r = await abholen(ich, nach, signer, jetzt(), u.fetchFn, u.apiBasis);
    const fertig: Nachricht[] = [];
    /** Diese Seite bis vor den ersten Brief, der erst noch lesbar wird. */
    const erledigt: { id: number; fremd: boolean }[] = [];
    for (const b of r.briefe) {
      nach = b.id;
      let fremd = false;
      try {
        const teil = oeffnen(s, b.inhalt, jetzt());
        fremd = teil.art !== 'vorlage';
        const m = fremd ? null : zs.hinzu(teil, jetzt());
        if (m) fertig.push(m);
      } catch (e) {
        if (e instanceof HuelleZuFrueh && e.zeit === b.zeit && e.zeit <= jetzt() + 2 * ZEIT_SPIEL) zuFrueh = true;
        aus.abgelehnt.push(fehlerMeldung(e).slice(0, 200));
      }
      if (!zuFrueh) erledigt.push({ id: b.id, fremd });
    }
    const ein = await vorlagenAufnehmen(u, ich, fertig);
    aus.neu.push(...ein.neu);
    aus.abgelehnt.push(...ein.abgelehnt);
    let weg = belegt ? [] : erledigt;
    const fremd = weg.findIndex((b) => b.fremd);
    // Je Seite neu gefragt: Eine Aufgabe in Weg B kann waehrend dieses Aufrufs beginnen.
    if (fremd >= 0 && (await wegBArbeit(u, ich))) {
      belegt = true;
      weg = erledigt.slice(0, fremd);
    }
    if (weg.length > 0) await quittieren(ich, weg[weg.length - 1].id, signer, jetzt(), u.fetchFn, u.apiBasis);
    if (erledigt.length > weg.length) await u.ablage.schreiben(BRIEFE_NACH, JSON.stringify({ ...start, nach: erledigt[erledigt.length - 1].id }), false);
    aus.mehr = r.mehr;
  }
  // Ab einem Brief, der erst noch lesbar wird, laese der naechste Aufruf nur dasselbe.
  return { ...aus, mehr: aus.mehr && !zuFrueh };
}
