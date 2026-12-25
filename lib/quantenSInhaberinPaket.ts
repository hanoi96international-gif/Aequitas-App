// Quantengeld Weg B (B4b-4c-2f): die Inhaberin holt das Paket des Ausgebers
// aus ihrem eigenen Briefkasten und nimmt den Token an.
//
// Eigenes Modul (nicht in quantenSInhaberin.ts): briefkasten.ts und
// quantenSHuelle.ts haengen ueber quantenSPraeparator -> quantenSPraeparieren
// -> quantenSStelle an quantenSInhaberin; ein Import von dort waere ein Ring,
// in dem ZEIT_SPIEL beim Laden noch fehlt (ALTER_MAX = NaN).

import { ethers } from 'ethers';
import { abholen as briefeAbholen, quittieren } from './briefkasten';
import { QuantenSFehler, adresseVon, annehmen, bitsZuHex, fehlerMeldung, unterschreiben, type PaketAbschnitt, type QuantenSArt } from './quantenS';
import { Zusammensetzer, oeffnen, type Nachricht } from './quantenSHuelle';
import { PAKET_GESEHEN, PAKET_NACH, bestellungAus, schluesselLesen, stand, zustandLesen, zustandNacheinander, zustandSchreiben, type Umgebung, type Zustand } from './quantenSInhaberin';

/** Jeder Fehler dieser Datei nennt seine Art (Nr. 140 Teil 2b, Arten in lib/quantenS.ts). */
function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

/**
 * Warum paketAbholen noch keinen Token angenommen hat (Nr. 140 Teil 2b; die
 * Token-Seite zeigt dazu den Text der Sprache): kette = der Token steht noch
 * nicht auf der Kette; ungueltig = im Briefkasten lag mindestens eine ganze
 * Nachricht, aber kein Paket darunter liess sich annehmen; keins = noch keine
 * ganze Nachricht im Briefkasten.
 */
export type PaketWarten = 'kette' | 'ungueltig' | 'keins';

/** Höchstens so viele Seiten Briefe je Abruf (je 32 Briefe). */
export const PAKET_SEITEN_MAX = 8;

/** Das Paket des Ausgebers aus der Nutzlast, streng (genau k, validatoren, abschnitte). */
function paketLesen(m: Nachricht, K: string, v: number): PaketAbschnitt[] {
  let o: unknown;
  try {
    o = JSON.parse(ethers.toUtf8String(m.nutzlast));
  } catch {
    return fehler('Paket: kein JSON', 'antwort');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).sort().join(',') !== 'abschnitte,k,validatoren') fehler('Paket: Felder', 'antwort');
  const p = o as { k: unknown; validatoren: unknown; abschnitte: unknown };
  if (p.k !== K) fehler('Paket: anderes K', 'antwort');
  if (!Array.isArray(p.abschnitte) || p.abschnitte.length !== v) fehler('Paket: Zahl der Abschnitte', 'antwort');
  const felder = 'basen_hash,bis,blaetter,buendel_hash,buendel_sig_hash,fuer_inhaberin,sig,teile,von,x,zaehlung';
  for (const ab of p.abschnitte) {
    if (!ab || typeof ab !== 'object' || Array.isArray(ab) || Object.keys(ab).sort().join(',') !== felder) fehler('Paket: Abschnitt, Felder', 'antwort');
  }
  return p.abschnitte as PaketAbschnitt[];
}

/**
 * f in der Reihe des Zustands, mit dem Stand von jetzt, und nur, wenn im Geraet
 * noch dieselbe Bestellung liegt: Waehrend der Anfragen kann die Person sie
 * vergessen und eine andere begonnen haben. Mit einem anderen Token im Geraet
 * wirft es wie paketAbholen am Anfang, bevor ein Brief als erledigt gilt.
 */
function solangeDa(u: Umgebung, z: Zustand, f: (da: Zustand) => Promise<void>): Promise<void> {
  return zustandNacheinander(async () => {
    const da = await zustandLesen(u);
    if (!da || da.wegB !== z.wegB || da.basenHash?.join(',') !== z.basenHash?.join(',')) fehler('die Bestellung liegt nicht mehr im Geraet', 'reihenfolge');
    if (da.k !== undefined && da.k !== z.wegB) fehler('es gibt schon einen anderen angenommenen Token', 'reihenfolge');
    await f(da);
  });
}

/**
 * Weg B: das Paket des Ausgebers aus dem eigenen Briefkasten holen (Adresse =
 * Schluessel der Inhaberin, nicht die Wallet) und annehmen. Geprueft wird ALLES
 * gegen die Kette und gegen die Gelosten, an die die Basen verschluesselt sind
 * (annehmen: Unterschrift jeder Gelosten, Hash ihres Chiffrats, Wurzel, Proben,
 * Zaehlungen, ehrliche Vorlage) -- wer das Paket schickt, zaehlt nicht. Erst
 * wenn der Token auf der Kette steht, wird der Kasten angefasst; ein falsches
 * Paket gilt als erledigt, ein echtes wird angenommen.
 */
export async function paketAbholen(u: Umgebung): Promise<{ stand: 'angenommen'; k: string; n: number } | { stand: 'warten'; warten: PaketWarten; abgewiesen: string[] }> {
  if (!u.ablage) fehler('ohne Ablage kein Weg B', 'geraet');
  const z = await zustandLesen(u);
  if (!z || !z.wegB || !z.verschluesseltAn) fehler('keine Bestellung in Weg B', 'reihenfolge');
  const K = z.wegB;
  if (z.k) {
    if (z.k !== K) fehler('es gibt schon einen anderen angenommenen Token', 'reihenfolge');
    return { stand: 'angenommen', k: K, n: z.n };
  }
  const st = await stand(u, K);
  if (!st) return { stand: 'warten', warten: 'kette', abgewiesen: [] };
  const schl = await schluesselLesen(u);
  const ich = adresseVon(schl);
  const best = await bestellungAus(u, z, schl);
  const signer = { signMessage: async (m: string) => unterschreiben(schl, m) };
  const jetzt = () => Math.floor(u.jetzt() / 1000);
  // Die Liste erledigter Huellen gilt nur, wenn der Zusammensetzer sie annimmt:
  // eine Liste mit hoechstens GESEHEN_MAX Eintraegen, jeder genau ein Paar aus
  // Schluessel und Zeit (prueft er selbst). Alles andere, auch kein JSON, null,
  // eine Zahl, ein Text oder ein Objekt, ist beschaedigt.
  const roh = await u.ablage.lesen(PAKET_GESEHEN);
  let zs: Zusammensetzer | null = null;
  try {
    zs = new Zusammensetzer(roh === null ? [] : JSON.parse(roh));
  } catch {
    zs = null;
  }
  if (!zs) fehler('Liste erledigter Huellen beschaedigt', 'geraet');
  zs.aufraeumen(jetzt());
  const nachRoh = await u.ablage.lesen(PAKET_NACH);
  if (nachRoh !== null && !/^\d{1,15}$/.test(nachRoh)) fehler('Zaehler beschaedigt', 'geraet');
  const nachStart = nachRoh === null ? 0 : Number(nachRoh);
  let nach = nachStart;
  const briefe: { id: number; schl: string | null }[] = [];
  const fertig: { m: Nachricht; schl: string }[] = [];
  const abgewiesen: string[] = [];
  for (let s = 0; s < PAKET_SEITEN_MAX; s++) {
    const r = await briefeAbholen(ich, nach, signer, jetzt(), u.fetchFn, u.apiBasis);
    for (const b of r.briefe) {
      nach = b.id;
      try {
        const t = oeffnen(schl, b.inhalt, jetzt());
        const key = `${t.von}|${t.id}`;
        const m = zs.hinzu(t, jetzt());
        briefe.push({ id: b.id, schl: key });
        if (m) fertig.push({ m, schl: key });
      } catch (e) {
        briefe.push({ id: b.id, schl: null });
        abgewiesen.push(fehlerMeldung(e).slice(0, 200));
      }
    }
    if (!r.mehr) break;
  }
  let angenommen = false;
  for (const { m } of fertig) {
    if (angenommen || m.art !== 'paket') continue;
    let x: string;
    try {
      const abschnitte = paketLesen(m, K, z.v);
      x = bitsZuHex(annehmen({ schluessel: schl, bestellung: best, validatoren: z.verschluesseltAn, K, stand: st, abschnitte }).x);
    } catch (e) {
      abgewiesen.push(fehlerMeldung(e).slice(0, 200));
      continue;
    }
    // Erst sichern, dann den Brief als erledigt merken und quittieren: Scheitert das Sichern, kommt er beim naechsten Mal wieder.
    await solangeDa(u, z, async (da) => {
      if (da.k === undefined) await zustandSchreiben(u, { ...da, k: K, x, validatoren: z.verschluesseltAn });
    });
    angenommen = true;
  }
  const { ablage } = u;
  await solangeDa(u, z, async (da) => {
    // Ein anderer Abruf kann den Token inzwischen angenommen und seinen Brief quittiert haben.
    if (da.k === K) angenommen = true;
    await ablage.schreiben(PAKET_GESEHEN, JSON.stringify(zs.gesehenListe()), false);
  });
  // Quittieren bis zum letzten Brief, vor dem alles erledigt ist (kaputt oder fertig).
  const fertigeSchl = new Set(fertig.map((f) => f.schl));
  let bis = nachStart;
  for (const b of briefe) {
    if (b.schl !== null && !fertigeSchl.has(b.schl)) break;
    bis = b.id;
  }
  if (bis > nachStart) {
    await quittieren(ich, bis, signer, jetzt(), u.fetchFn, u.apiBasis);
    await solangeDa(u, z, () => ablage.schreiben(PAKET_NACH, String(bis), false));
  }
  if (angenommen) return { stand: 'angenommen', k: K, n: z.n };
  return { stand: 'warten', warten: fertig.length ? 'ungueltig' : 'keins', abgewiesen };
}
