// Quantengeld Weg B (B4b-4c-2f-2b): die App als ANNAHMESTELLE eines Tokens aus
// Weg B. In Weg A fragt die Stelle die Validator-Dienste per HTTP
// (annehmenAlsStelle in lib/quantenSStelle.ts); in Weg B sind die Präparatorinnen
// Handys, erreichbar nur über den Briefkasten. Darum zweiphasig:
//
//   1. oeffnungenAnfordern: die Vorlage der Inhaberin (mit der Liste der
//      Gelosten, Vorlage.validatoren) gegen die Kette vorprüfen (Token mit
//      Stichprobe v2, gebunden und gewählt, keine offene Anmeldung, Stelle b =
//      dieses Konto, v = Zahl der Gelosten, Vorlage von der Inhaberin auf der
//      Kette unterschrieben), dann je Geloster die Hülle `oeffnung` {k, b} an ihren
//      Schlüssel aus dem Register (pubPasst). Die Präparatorin gibt erst nach
//      finaler Bindung und Wahl heraus (4c-1g) -- also später noch einmal sammeln.
//   2. oeffnungenSammeln: den eigenen Kasten (Adresse = Schlüssel der Stelle)
//      lesen; je Antwort {k, b, x, oeffnung, pakete, abschnitt}: Absender = die
//      Geloste x, ihr Abschnitt von ihr unterschrieben (abschnittPruefen), die
//      Öffnung mit dem eigenen Schlüssel lesbar und passend (oeffnungLesen). Nur
//      die erste gültige je x wird gesichert (vor dem Quittieren). Ist die Stelle
//      die Wallet der App, liegen im selben Kasten auch Vorlagen, mit denen die
//      Person bezahlt wird; sie kommen in den Eingang (lib/quantenSEingang.ts).
//   3. annehmenWegB: sind alle da, läuft GENAU annehmenAlsStelle -- mit einem
//      Adapter, der die gesicherten Antworten an Stelle der Validator-Dienste
//      liefert (eigene Adressen `https://geloste-<x>.weg-b.invalid`, nie im Netz).
//      Damit gelten dieselben Prüfungen wie in Weg A, unverändert: Blätter jeder
//      Gelosten von ihr unterschrieben und zusammen die Wurzel der Kette, jeder
//      Wert passt zu seinem Blatt und zu dieser Stelle, Stichprobe und Salze
//      ergeben die Bindung, Vorab-Rechnung, Anmelden, Urteil, BEFUND bei
//      Abweichung.
//   R9 (2f-2c): antwortet eine Geloste nicht, gilt der Ausweg aus Weg A: ihre
//      Blätter aus dem Paket des Ausgebers (er schickt es auch an beide Stellen;
//      beim Sammeln geprüft: jeder Abschnitt von seiner Gelosten unterschrieben,
//      alle Blätter die Wurzel der Kette; annehmenAlsStelle prüft sie noch einmal
//      an der Wurzel), ihre Werte aus mindestens t Paketen der anderen (`pakete`
//      in deren Antworten; jeder Wert gegen sein Blatt und sein Stellen-Bit).
//
// Die Liste der Gelosten kommt mit der Vorlage (Entscheidung 25.11.: die Kette
// speichert nur ihre Zahl). Falsche Namen bringen nichts: sie liefern keine
// Werte, die zu den Blättern der Wurzel auf der Kette passen -- die Stelle kann
// dann nur nicht einlösen, sie verliert nichts.
//
// Grenzen: v ≤ 16, eine Antwort ≤ ANTWORT_MAX, höchstens SEITEN_MAX Seiten Briefe je
// Sammeln, dazu die Grenzen von Hülle und Zusammensetzer.

import { ethers } from 'ethers';
import { ablegen, abholen, quittieren } from './briefkasten';
import { QuantenSFehler, abschnitt, abschnittPruefen, adresseVon, fehlerMeldung, kanonisch, merkleWurzel, mitArt, unterschreiben, unterschriftVon, vorlageText, type PaketAbschnitt, type QuantenSArt } from './quantenS';
import { vorlagenAufnehmen } from './quantenSEingang';
import { Zusammensetzer, einpacken, oeffnen, type Nachricht } from './quantenSHuelle';
import { beendetAbweisen, holeJson, stand, type Umgebung } from './quantenSInhaberin';
import { REGISTER_MAX, registerLesen } from './quantenSPraeparator';
import { annehmenAlsStelle, oeffnungLesen, vorlageLesen, type AnnahmeErgebnis, type AnnahmeSchritt } from './quantenSStelle';

export const ANNAHME = 'aequitas.quantenS.stelle.wegb.annahme';
export const ANTWORT = 'aequitas.quantenS.stelle.wegb.antwort.';
/** Das Paket des Ausgebers (alle unterschriebenen Abschnitte), für den R9-Ausweg (2f-2c). */
export const PAKET = 'aequitas.quantenS.stelle.wegb.paket';
const NACH = 'aequitas.quantenS.stelle.wegb.nach';
const GESEHEN = 'aequitas.quantenS.stelle.wegb.gesehen';
/** Eine gesicherte Antwort (JSON). */
export const ANTWORT_MAX = 2 * 1024 * 1024;
export const SEITEN_MAX = 8;
const V_MAX = 16;
const HOST = /^https:\/\/geloste-(\d{1,2})\.weg-b\.invalid\/api\/quanten-w\/validator\/([a-z-]+)\?(.*)$/;
const ADRESSE = /^0x[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function fehler(text: string, art: QuantenSArt): never {
  throw new QuantenSFehler(text, art);
}

interface Annahme {
  k: string;
  b: 0 | 1;
  validatoren: string[];
  /** die Vorlage, wie sie kam (Text des QR-Codes) */
  vorlage: string;
}

async function annahmeLesen(u: Pick<Umgebung, 'ablage'>): Promise<Annahme> {
  if (!u.ablage) fehler('ohne Ablage kein Weg B', 'geraet');
  const roh = await u.ablage.lesen(ANNAHME);
  if (roh === null) fehler('erst die Öffnungen anfordern', 'reihenfolge');
  let a: Annahme;
  try {
    a = JSON.parse(roh) as Annahme;
  } catch {
    return fehler('Annahme im Gerät unlesbar', 'geraet');
  }
  // Ein Objekt mit Vorlage (Text) und Liste der Gelosten (Texte); sonst ist
  // die Annahme im Gerät unlesbar, auch bei null, einer Zahl oder einer Liste.
  if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.vorlage !== 'string' || !Array.isArray(a.validatoren) || !a.validatoren.every((x) => typeof x === 'string')) {
    fehler('Annahme im Gerät unlesbar', 'geraet');
  }
  let vl: ReturnType<typeof vorlageLesen>;
  try {
    vl = vorlageLesen(a.vorlage);
  } catch {
    return fehler('Annahme im Gerät unlesbar', 'geraet');
  }
  if (vl.k !== a.k || vl.b !== a.b || !vl.validatoren || vl.validatoren.join(',') !== a.validatoren.join(',')) fehler('Annahme im Gerät passt nicht zur Vorlage', 'geraet');
  return a;
}

/** Vorprüfung gegen die Kette (wie der Anfang von annehmenAlsStelle). */
async function vorpruefen(u: Umgebung, schluessel: string, vorlageRoh: string) {
  const ich = adresseVon(schluessel);
  const vl = vorlageLesen(vorlageRoh);
  if (!vl.validatoren) fehler('die Vorlage nennt keine Gelosten -- ein Token aus Weg A (Validator-Dienste)', 'eingabe');
  const K = vl.k;
  const b = vl.b as 0 | 1;
  const st = await stand(u, K);
  if (!st) fehler('der Token steht nicht (mehr) auf der Kette -- eingelöst, tot oder nie ausgegeben', 'kette');
  if (st.art !== 's' || st.probe_art !== 2) fehler('auf der Kette kein Token mit Stichprobe v2', 'kette');
  if (st.gebunden !== true || st.gewaehlt !== true) fehler('erst nach Bindung und Wahl der Inhaberin', 'kette');
  if (st.anmeldung != null) fehler('es gibt schon eine offene Anmeldung', 'kette');
  const stellen = st.stellen;
  if (!Array.isArray(stellen) || stellen.length !== 2 || stellen[b] !== ich) fehler(`die Vorlage ist für Stelle ${b}, das ist nicht dieses Konto`, 'pruefung');
  if (st.v !== vl.validatoren.length) fehler(`die Kette nennt v = ${typeof st.v === 'number' ? st.v : '(keine Zahl)'}, die Vorlage ${vl.validatoren.length} Gelosten`, 'pruefung');
  const n = st.n;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 2 || vl.x.length !== n) fehler('Vorlage: x passt nicht zu n auf der Kette', 'pruefung');
  const inhaber = st.inhaber;
  if (typeof inhaber !== 'string' || !ADRESSE.test(inhaber)) fehler('Stand: Inhaberin', 'antwort');
  if (!kanonisch(vl.vorlage) || !unterschriftVon(mitArt('eingabe', () => vorlageText(K, b, vl.x)), vl.vorlage, inhaber)) fehler('die Vorlage ist nicht von der Inhaberin auf der Kette unterschrieben', 'pruefung');
  return { ich, vl, K, b, n, v: vl.validatoren.length, los: vl.validatoren };
}

/** Die laufende Annahme in Weg B (für die Seite), streng gelesen; ohne eine null. */
export async function annahmeWegBStand(u: Pick<Umgebung, 'ablage'>): Promise<{ k: string; b: 0 | 1; v: number } | null> {
  if (!u.ablage || (await u.ablage.lesen(ANNAHME)) === null) return null;
  const a = await annahmeLesen(u);
  return { k: a.k, b: a.b, v: a.validatoren.length };
}

/** Ist die Vorlage (Text des QR-Codes) eine aus Weg B (mit der Liste der Gelosten)? Wirft, wenn sie unlesbar ist. */
export function istWegBVorlage(text: string): boolean {
  return vorlageLesen(text).validatoren !== undefined;
}

/**
 * Phase 1: die Vorlage vorprüfen und jede Geloste um die Öffnung für diese
 * Stelle bitten. Noch einmal aufrufen ist erlaubt (dann nur an die, deren
 * Antwort fehlt).
 */
export async function oeffnungenAnfordern(u: Umgebung, schluessel: string, vorlageRoh: string): Promise<{ gesendet: number[] }> {
  if (!u.ablage) fehler('ohne Ablage kein Weg B', 'geraet');
  const { ich, K, b, v, los } = await vorpruefen(u, schluessel, vorlageRoh);
  // Schlüssel der Gelosten aus dem Register, jeder genau zu seiner Adresse.
  // holeJson gibt 404 oder einen 2xx-Status mit lesbarem JSON zurück und wirft
  // sonst mit Art; alles außer 200 ist hier eine Antwort in falscher Form.
  const { status, json } = await holeJson(u, `${u.apiBasis}/quanten-w/praeparatoren`, REGISTER_MAX);
  if (status !== 200) fehler('Register: keine Antwort', 'antwort');
  const reg = registerLesen(json);
  if (!reg) fehler('Register: Form', 'antwort');
  const pubs = los.map((konto) => {
    const e = reg.eintraege.filter((x) => x.konto === konto);
    // Die Liste der Gelosten kommt aus der Vorlage, das Register vom Knoten:
    // passen sie nicht zusammen, ist das ein Befund der Prüfung.
    if (e.length !== 1) fehler(`Geloste ${konto} nicht (eindeutig) im Register`, 'pruefung');
    return e[0].pub;
  });
  // Eine andere Annahme vorher: deren Antworten zählen nie für diese.
  const alt = await u.ablage.lesen(ANNAHME);
  let altK = '';
  try {
    altK = alt ? String((JSON.parse(alt) as Annahme).k) : '';
  } catch {
    altK = '';
  }
  if (alt !== null && altK !== K) {
    for (let x = 1; x <= V_MAX; x++) await u.ablage.loeschen(ANTWORT + x);
    await u.ablage.loeschen(PAKET);
  }
  const annahme: Annahme = { k: K, b, validatoren: los, vorlage: vorlageRoh };
  await u.ablage.schreiben(ANNAHME, JSON.stringify(annahme), false);
  const jetzt = Math.floor(u.jetzt() / 1000);
  const signer = { signMessage: async (m: string) => unterschreiben(schluessel, m) };
  const gesendet: number[] = [];
  for (let x = 1; x <= v; x++) {
    if ((await u.ablage.lesen(ANTWORT + x)) !== null) continue;
    for (const brief of einpacken(schluessel, { adresse: los[x - 1], pub: pubs[x - 1] }, 'oeffnung', ethers.toUtf8Bytes(JSON.stringify({ k: K, b })), jetzt, u.zufall)) {
      await ablegen(ich, los[x - 1], brief, signer, jetzt, u.fetchFn, u.apiBasis);
    }
    gesendet.push(x);
  }
  return { gesendet };
}

interface Antwort {
  k: string;
  b: number;
  x: number;
  oeffnung: string;
  pakete: Record<string, string>;
  abschnitt: PaketAbschnitt;
}

/** Das Paket des Ausgebers streng lesen (genau k, validatoren, abschnitte; Abschnitte in Weg-B-Form). */
function paketLesen(m: Nachricht, K: string, v: number): PaketAbschnitt[] {
  if (m.nutzlast.length > ANTWORT_MAX * 2) fehler('Paket: zu groß', 'antwort');
  let o: unknown;
  try {
    o = JSON.parse(ethers.toUtf8String(m.nutzlast));
  } catch {
    return fehler('Paket: kein JSON', 'antwort');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).sort().join(',') !== 'abschnitte,k,validatoren') fehler('Paket: Felder', 'antwort');
  const p = o as { k: unknown; abschnitte: unknown };
  if (p.k !== K) fehler('Paket: anderes K', 'antwort');
  if (!Array.isArray(p.abschnitte) || p.abschnitte.length !== v) fehler('Paket: Zahl der Abschnitte', 'antwort');
  const felder = 'basen_hash,bis,blaetter,buendel_hash,buendel_sig_hash,fuer_inhaberin,sig,teile,von,x,zaehlung';
  for (const ab of p.abschnitte) {
    if (!ab || typeof ab !== 'object' || Array.isArray(ab) || Object.keys(ab).sort().join(',') !== felder) fehler('Paket: Abschnitt, Felder', 'antwort');
  }
  return p.abschnitte as PaketAbschnitt[];
}

/** Die Antwort einer Gelosten streng lesen (genau diese Felder, Typen). */
function antwortLesen(m: Nachricht): Antwort {
  if (m.nutzlast.length > ANTWORT_MAX) fehler('Öffnung: zu groß', 'antwort');
  let o: unknown;
  try {
    o = JSON.parse(ethers.toUtf8String(m.nutzlast));
  } catch {
    return fehler('Öffnung: kein JSON', 'antwort');
  }
  return antwortForm(o);
}

/**
 * Genau die Felder und Typen einer Antwort, sonst ein Fehler der Art antwort.
 * annehmenWegB prüft damit auch jede gesicherte Antwort.
 */
function antwortForm(o: unknown): Antwort {
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).sort().join(',') !== 'abschnitt,b,k,oeffnung,pakete,x') fehler('Öffnung: Felder', 'antwort');
  const a = o as Record<string, unknown>;
  if (typeof a.k !== 'string' || (a.b !== 0 && a.b !== 1) || typeof a.x !== 'number' || !Number.isInteger(a.x)) fehler('Öffnung: k, b, x', 'antwort');
  if (typeof a.oeffnung !== 'string' || !/^[0-9a-f]+$/.test(a.oeffnung)) fehler('Öffnung: Chiffrat', 'antwort');
  const p = a.pakete;
  if (!p || typeof p !== 'object' || Array.isArray(p) || !Object.entries(p).every(([k, c]) => /^[1-9][0-9]?$/.test(k) && typeof c === 'string' && /^[0-9a-f]+$/.test(c))) fehler('Öffnung: Pakete', 'antwort');
  if (!a.abschnitt || typeof a.abschnitt !== 'object' || Array.isArray(a.abschnitt)) fehler('Öffnung: Abschnitt', 'antwort');
  return a as unknown as Antwort;
}

/**
 * Die Blätter aus dem gesicherten Paket: eine Liste mit einem Objekt je
 * Geloste, jedes mit einer Liste von Blättern (je 64 Hex-Zeichen). Kein Paket
 * und jede andere Form, auch kein JSON: null.
 */
function paketBlaetter(roh: string | null, v: number): string[] | null {
  if (roh === null) return null;
  let o: unknown;
  try {
    o = JSON.parse(roh);
  } catch {
    return null;
  }
  if (!Array.isArray(o) || o.length !== v) return null;
  if (!o.every((ab) => ab && typeof ab === 'object' && !Array.isArray(ab) && Array.isArray(ab.blaetter) && ab.blaetter.every((h: unknown) => typeof h === 'string' && HEX64.test(h)))) return null;
  return (o as PaketAbschnitt[]).flatMap((ab) => ab.blaetter);
}

/** Ergeben die Blätter aus paketBlaetter die Wurzel auf der Kette? */
function paketPasst(blaetter: string[] | null, wurzel: unknown): boolean {
  return blaetter !== null && blaetter.length > 0 && mitArt('geraet', () => merkleWurzel(blaetter)) === wurzel;
}

// Das zuletzt brauchbar gefundene Paket, wie es im Gerät liegt. Dieselben Bytes
// ergeben dieselbe Wurzel: Jedes weitere Sammeln vergleicht nur den Text, statt
// alle Blätter neu zu hashen.
let zuletztBrauchbar: { roh: string; v: number; wurzel: unknown } | null = null;

/** Ist der Text aus dem Gerät ein Paket, dessen Blätter die Wurzel auf der Kette ergeben? */
function paketBrauchbar(roh: string | null, v: number, wurzel: unknown): boolean {
  if (roh === null) return false;
  const z = zuletztBrauchbar;
  if (z && z.v === v && z.wurzel === wurzel && z.roh === roh) return true;
  if (!paketPasst(paketBlaetter(roh, v), wurzel)) return false;
  zuletztBrauchbar = { roh, v, wurzel };
  return true;
}

/**
 * Phase 2: die Antworten aus dem eigenen Kasten sichern. Gibt die Nummern der
 * Gelosten, deren Antwort noch fehlt, was abgewiesen wurde und ob ein
 * brauchbares Paket des Ausgebers im Gerät liegt.
 */
export async function oeffnungenSammeln(u: Umgebung, schluessel: string): Promise<{ fehlen: number[]; neu: number[]; abgewiesen: string[]; paket: boolean }> {
  const a = await annahmeLesen(u);
  const ablage = u.ablage!;
  const ich = adresseVon(schluessel);
  const st = await stand(u, a.k);
  if (!st) fehler('der Token steht nicht (mehr) auf der Kette', 'kette');
  const n = st.n as number;
  const v = a.validatoren.length;
  const signer = { signMessage: async (m: string) => unterschreiben(schluessel, m) };
  const jetzt = () => Math.floor(u.jetzt() / 1000);
  // Die Liste erledigter Hüllen gilt nur, wenn der Zusammensetzer sie annimmt:
  // eine Liste mit höchstens GESEHEN_MAX Einträgen, jeder genau ein Paar aus
  // Schlüssel und Zeit (prüft er selbst). Alles andere, auch kein JSON, null,
  // eine Zahl, ein Text oder ein Objekt, ist beschädigt.
  const g = await ablage.lesen(GESEHEN);
  let zs: Zusammensetzer | null = null;
  try {
    zs = new Zusammensetzer(g === null ? [] : JSON.parse(g));
  } catch {
    zs = null;
  }
  if (!zs) fehler('Liste erledigter Hüllen beschädigt', 'geraet');
  zs.aufraeumen(jetzt());
  const nachRoh = await ablage.lesen(NACH);
  if (nachRoh !== null && !/^\d{1,15}$/.test(nachRoh)) fehler('Zähler beschädigt', 'geraet');
  const nachStart = nachRoh === null ? 0 : Number(nachRoh);
  let nach = nachStart;
  const briefe: { id: number; schl: string | null }[] = [];
  const fertig: { m: Nachricht; schl: string }[] = [];
  const abgewiesen: string[] = [];
  for (let s = 0; s < SEITEN_MAX; s++) {
    const r = await abholen(ich, nach, signer, jetzt(), u.fetchFn, u.apiBasis);
    for (const b of r.briefe) {
      nach = b.id;
      try {
        const t = oeffnen(schluessel, b.inhalt, jetzt());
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
  // Wie in runde (lib/quantenSPraepAblauf.ts): erst in den Eingang, dann gilt die Hülle als erledigt.
  abgewiesen.push(...(await vorlagenAufnehmen({ ablage, jetzt: u.jetzt }, ich, fertig.map((f) => f.m))).abgelehnt);
  await ablage.schreiben(GESEHEN, JSON.stringify(zs.gesehenListe()), false);
  const neu: number[] = [];
  for (const { m } of fertig) {
    if (m.art === 'paket') {
      // R9 (2f-2c): das Paket des Ausgebers -- jeder Abschnitt von seiner Gelosten
      // unterschrieben, alle Blätter zusammen die Wurzel der Kette. Wer es schickt, zählt nicht.
      try {
        const abschnitte = paketLesen(m, a.k, v);
        const blaetter: string[] = [];
        abschnitte.forEach((ab, i) => {
          abschnittPruefen(ab, a.k, n, v, i + 1, a.validatoren[i]);
          blaetter.push(...ab.blaetter);
        });
        if (mitArt('antwort', () => merkleWurzel(blaetter)) !== st.wurzel) fehler('Paket: die Blätter ergeben nicht die Wurzel auf der Kette', 'pruefung');
        // Ein beschädigtes Paket im Gerät ersetzt das gute.
        if (!paketBrauchbar(await ablage.lesen(PAKET), v, st.wurzel)) {
          await ablage.schreiben(PAKET, JSON.stringify(abschnitte), false);
        }
      } catch (e) {
        abgewiesen.push(fehlerMeldung(e).slice(0, 200));
      }
      continue;
    }
    if (m.art !== 'oeffnung') continue;
    try {
      const ant = antwortLesen(m);
      if (ant.k !== a.k || ant.b !== a.b) fehler('Öffnung: für einen anderen Token oder eine andere Stelle', 'pruefung');
      const x = ant.x;
      if (x < 1 || x > v || m.von !== a.validatoren[x - 1]) fehler(`Öffnung ${x}: nicht von der Gelosten ${x}`, 'pruefung');
      const ab = abschnitt(n, v, x);
      if (!ab) fehler('Abschnitte', 'pruefung');
      // Ihr Abschnitt, von ihr unterschrieben; die Öffnung mit dem eigenen Schlüssel lesbar und passend.
      abschnittPruefen(ant.abschnitt, a.k, n, v, x, a.validatoren[x - 1]);
      oeffnungLesen(schluessel, ant.oeffnung, a.k, a.b, x, ab.von, ab.bis);
      if ((await ablage.lesen(ANTWORT + x)) !== null) continue; // die erste gültige zählt
      await ablage.schreiben(ANTWORT + x, JSON.stringify(ant), false);
      neu.push(x);
    } catch (e) {
      abgewiesen.push(fehlerMeldung(e).slice(0, 200));
    }
  }
  // Quittieren bis zum letzten Brief, vor dem alles erledigt ist.
  const fertigeSchl = new Set(fertig.map((f) => f.schl));
  let bis = nachStart;
  for (const b of briefe) {
    if (b.schl !== null && !fertigeSchl.has(b.schl)) break;
    bis = b.id;
  }
  if (bis > nachStart) {
    await quittieren(ich, bis, signer, jetzt(), u.fetchFn, u.apiBasis);
    await ablage.schreiben(NACH, String(bis), false);
  }
  const fehlen: number[] = [];
  for (let x = 1; x <= v; x++) if ((await ablage.lesen(ANTWORT + x)) === null) fehlen.push(x);
  return { fehlen, neu, abgewiesen, paket: paketBrauchbar(await ablage.lesen(PAKET), v, st.wurzel) };
}

/** Die Adresse, unter der der Adapter die Antwort der Gelosten x liefert (nie im Netz). */
export function gelosteApi(x: number): string {
  return `https://geloste-${x}.weg-b.invalid/api`;
}

/**
 * Ein fetch, das die gesicherten Antworten wie die Validator-Dienste liefert;
 * alles andere geht ans echte Netz. Was fehlt, wirft einen QuantenSFehler
 * (holeJson gibt ihn unverändert weiter), kein HTTP 404: Das hieße in Weg A,
 * die eingegebene Adresse sei falsch, und in Weg B gibt niemand eine ein.
 */
function adapter(echt: typeof fetch, antworten: (Antwort | null)[], alleBlaetter: string[] | null): typeof fetch {
  const antwort = (o: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) }) as unknown as Response;
  // Eine Anfrage, auf die keine gesicherte Antwort passt: nur bei einem beschädigten Stand im Gerät.
  const unpassend = () => fehler('gesicherte Antworten passen nicht zur Anfrage', 'geraet');
  return (async (eingabe: RequestInfo | URL, init?: RequestInit) => {
    const url = String(eingabe);
    const t = HOST.exec(url);
    if (!url.includes('.weg-b.invalid')) return echt(eingabe, init);
    if (!t) return unpassend();
    const a = antworten[Number(t[1]) - 1];
    if (!a) return fehler('ihre Antwort fehlt noch -- erst sammeln', 'reihenfolge');
    const q = new URLSearchParams(t[3]);
    if (q.get('k') !== a.k) return unpassend();
    switch (t[2]) {
      case 'fuer-inhaberin':
        return antwort(a.abschnitt);
      case 'oeffnung':
        return q.get('b') === String(a.b) ? antwort({ oeffnung: a.oeffnung }) : unpassend();
      case 'anteil-oeffnung': {
        if (q.get('b') !== String(a.b)) return unpassend();
        const p = a.pakete[q.get('x') ?? ''];
        return p ? antwort({ paket: p }) : fehler('ihre Antwort enthält kein Paket für die fehlende Geloste', 'antwort');
      }
      case 'blaetter':
        // R9: alle Blätter aus dem Paket des Ausgebers (annehmenAlsStelle prüft sie an der Wurzel).
        return alleBlaetter ? antwort({ blaetter: alleBlaetter }) : unpassend();
      default:
        return unpassend();
    }
  }) as typeof fetch;
}

/**
 * Phase 3: sind alle Antworten da, die Vorlage einlösen -- mit GENAU den
 * Prüfungen von annehmenAlsStelle (siehe oben).
 */
export async function annehmenWegB(u: Umgebung, schluessel: string, fortschritt: (s: AnnahmeSchritt) => void = () => {}): Promise<AnnahmeErgebnis> {
  const a = await annahmeLesen(u);
  const antworten: (Antwort | null)[] = [];
  const fehlend: number[] = [];
  for (let x = 1; x <= a.validatoren.length; x++) {
    const roh = await u.ablage!.lesen(ANTWORT + x);
    if (roh === null) {
      antworten.push(null);
      fehlend.push(x);
      continue;
    }
    // Gesichert hat oeffnungenSammeln nur Antworten, die antwortLesen annahm:
    // jede andere Form (auch null, eine Zahl, eine Liste, ein fehlendes,
    // zusätzliches oder falsches Feld) ist im Gerät unlesbar.
    let ant: Antwort;
    try {
      ant = antwortForm(JSON.parse(roh));
    } catch {
      return fehler(`Antwort ${x} im Gerät unlesbar`, 'geraet');
    }
    if (ant.x !== x || ant.k !== a.k || ant.b !== a.b) fehler(`Antwort ${x} im Gerät passt nicht`, 'geraet');
    antworten.push(ant);
  }
  // R9 (2f-2c): fehlen Gelosten, nur mit dem Paket des Ausgebers (ihre Blätter) und
  // genug anderen Antworten (ihre Pakete für die Werte, mindestens t).
  let alle: string[] | null = null;
  if (fehlend.length > 0) {
    const roh = await u.ablage!.lesen(PAKET);
    if (roh === null) fehler(`die Öffnung der Gelosten ${fehlend.join(', ')} fehlt noch, und es gibt kein Paket des Ausgebers -- erst sammeln`, 'reihenfolge');
    const st = await stand(u, a.k);
    if (!st) fehler('der Token steht nicht (mehr) auf der Kette', 'kette');
    beendetAbweisen(st);
    // Die Schwelle t ist eine ganze Zahl von 1 bis v, wie die Kette sie beim
    // Ausgeben verlangt; jeder andere Wert ist ein Stand in falscher Form.
    const t = st.t;
    if (typeof t !== 'number' || !Number.isInteger(t) || t < 1 || t > a.validatoren.length) fehler('Stand: t', 'antwort');
    if (a.validatoren.length - fehlend.length < t) fehler(`zu wenige Antworten für den Ausweg: ${a.validatoren.length - fehlend.length}, verlangt ${String(t)}`, 'reihenfolge');
    const blaetter = paketBlaetter(roh, a.validatoren.length);
    if (blaetter === null) return fehler('Paket im Gerät unlesbar', 'geraet');
    alle = blaetter;
    // Beim Sammeln ergaben die Blätter die Wurzel auf der Kette. Tun sie es hier
    // nicht mehr, ist das Paket im Gerät beschädigt: das sofort melden, sonst
    // nennt annehmenAlsStelle nur die fehlende Antwort. Mit der Antwort
    // selbst geht es ohne das Paket weiter.
    if (typeof st.wurzel !== 'string' || !HEX64.test(st.wurzel)) fehler('Stand: Wurzel', 'antwort');
    if (!paketPasst(blaetter, st.wurzel)) {
      fehler(`Paket im Gerät beschädigt: die Blätter ergeben nicht die Wurzel auf der Kette -- die Öffnung der Gelosten ${fehlend.join(', ')} sammeln`, 'geraet');
    }
  }
  const validatoren = a.validatoren.map((adresse, i) => ({ adresse, api: gelosteApi(i + 1) }));
  return annehmenAlsStelle({ ...u, fetchFn: adapter(u.fetchFn, antworten, alle) }, schluessel, a.vorlage, validatoren, fortschritt);
}
