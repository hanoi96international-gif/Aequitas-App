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
//   - Liegen nur Vorlagen und Unlesbares im Kasten, quittiert es bis zum letzten
//     erledigten Brief, und der naechste Aufruf beginnt wieder bei 0.
//   - Liegt ein Brief einer anderen Art darin, fragt es, ob dieses Geraet oder
//     diese Wallet in Weg B arbeitet (wegBArbeit). Wenn ja oder unklar, quittiert
//     es nur bis vor den ersten solchen Brief und merkt sich, bis wohin es gelesen
//     hat (BRIEFE_NACH). Dahinter quittiert es nichts mehr, bis es nach VON_VORN
//     Sekunden wieder bei 0 beginnt. Wenn nein, wartet niemand auf ihn, und er
//     geht mit weg.
//
// REIHENFOLGE: Eine Vorlage liegt im Eingang, bevor ihr Brief quittiert ist. Endet
// die App dazwischen, kommt der Brief noch einmal, und die zweite Aufnahme aendert
// nichts. War sie inzwischen eingeloest, raeumt empfangRunde sie weg.
//
// GRENZEN: hoechstens SEITEN_MAX Seiten je Aufruf (je Seite hoechstens 32 Briefe
// und 2 MB, lib/briefkasten.ts). Eine Vorlage passt immer in einen Brief
// (lib/quantenSHuelle.ts): Auf einen fehlenden Teil wartet es also nie.
import { abholen, quittieren } from './briefkasten';
import { adresseVon, fehlerMeldung, unterschreiben } from './quantenS';
import { ZUSTAND as AUSGEBER_ZUSTAND, schluesselAus } from './quantenSAusgeber';
import { vorlagenAufnehmen } from './quantenSEingang';
import { Zusammensetzer, oeffnen, type Nachricht } from './quantenSHuelle';
import type { Speicher } from './quantenSInhaberin';
import type { WalletSchluessel } from './quantenSPraepAblauf';
import { holeRegister } from './quantenSPraeparator';
import { ANNAHME as WEG_B_ANNAHME } from './quantenSStelleWegB';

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
  /** Es liegen noch weitere Briefe im Kasten: gleich noch einmal aufrufen. */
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
 * Koennte jemand auf diesem Geraet oder mit dieser Wallet Briefe von Weg B
 * erwarten? Als Ausgeber oder als Annahmestelle liegt der Vorgang im Geraet; als
 * Praeparatorin steht die Wallet im Register des Knotens, auch noch eine Weile nach
 * dem Abmelden. Ohne Antwort des Knotens: ja.
 */
async function wegBArbeit(u: BriefUmgebung, ich: string): Promise<boolean> {
  for (const wo of [AUSGEBER_ZUSTAND, WEG_B_ANNAHME]) if ((await u.ablage.lesen(wo)) !== null) return true;
  const r = await holeRegister(u.fetchFn, u.apiBasis);
  return r === null || r.eintraege.some((e) => e.konto === ich);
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
  let { nach } = start;
  let mehr = false;
  const abgelehnt: string[] = [];
  const fertig: Nachricht[] = [];
  const briefe: { id: number; fremd: boolean }[] = [];
  for (let i = 0; i < SEITEN_MAX; i++) {
    const r = await abholen(ich, nach, signer, jetzt(), u.fetchFn, u.apiBasis);
    for (const b of r.briefe) {
      nach = b.id;
      let fremd = false;
      try {
        const teil = oeffnen(s, b.inhalt, jetzt());
        fremd = teil.art !== 'vorlage';
        const m = fremd ? null : zs.hinzu(teil, jetzt());
        if (m) fertig.push(m);
      } catch (e) {
        // Ein Brief, der sich nicht lesen laesst, ist erledigt: Er wird nie lesbar.
        abgelehnt.push(fehlerMeldung(e).slice(0, 200));
      }
      briefe.push({ id: b.id, fremd });
    }
    mehr = r.mehr;
    if (!mehr) break;
  }
  const ein = await vorlagenAufnehmen(u, ich, fertig);
  const fremd = briefe.findIndex((b) => b.fremd);
  // Ab start > 0 liegt davor schon ein Brief, auf den Weg B wartet.
  const weg = start.nach > 0 ? [] : fremd >= 0 && (await wegBArbeit(u, ich)) ? briefe.slice(0, fremd) : briefe;
  if (weg.length > 0) await quittieren(ich, weg[weg.length - 1].id, signer, jetzt(), u.fetchFn, u.apiBasis);
  if (briefe.length > weg.length) await u.ablage.schreiben(BRIEFE_NACH, JSON.stringify({ ...start, nach }), false);
  return { neu: ein.neu, mehr, abgelehnt: [...abgelehnt, ...ein.abgelehnt] };
}
