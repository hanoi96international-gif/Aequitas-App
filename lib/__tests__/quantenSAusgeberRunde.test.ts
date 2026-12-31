// Ausgeber in Weg B (B4b-4c-2c, lib/quantenSAusgeberRunde.ts): Aufträge an die
// Gelosten als Hüllen, Antworten aus dem eigenen Kasten prüfen und sammeln,
// Wurzel und Proben. Ende zu Ende gegen einen nachgebauten Knoten: die
// Inhaberin verschlüsselt (neuWegB), der Ausgeber beauftragt, vier
// Präparatorinnen antworten mit ihrem eigenen Ablauf (runde), der Ausgeber
// sammelt in seiner Runde. Dazu die Angriffe: fremde, vertauschte, veränderte
// und zweite Antworten, ein Knoten mit falschem Register, Reste einer alten Runde.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { ethers } from 'ethers';
import fs from 'fs';
import path from 'path';
import * as quantenS from '../quantenS';
import { QuantenSFehler, abschnitt, adresseVon, antwortNachricht, basenHash, fuerInhaberinOeffnen, hashListe, merkleWurzel, probeHashV2, pubVon, unterschreiben, type Bestellung } from '../quantenS';
import { ANTWORT, BESTAETIGUNG, RAHMEN, bestellPfand, losRunde, vergessen, zustandLesen, zustandSchreiben, type AusgeberZustand } from '../quantenSAusgeber';
import { ANTWORTEN_MAX, antwortenStand, rahmenPruefen, auftraegeSenden, auftragBauen, beauftragen, ausgeben, bestaetigenAnfrageBauen, paketSenden, bestaetigungenAnfordern, bestaetigungenStand, sAusgabeNachricht, type Rahmen } from '../quantenSAusgeberRunde';
import { EINGANG, eingangLesen } from '../quantenSEingang';
import { Zusammensetzer, einpacken, oeffnen, type Nachricht } from '../quantenSHuelle';
import { PAKET_GESEHEN, PAKET_NACH, einloesen, neu as neuInhaberin, neuWegB, vergessen as vergessenInhaberin, zustandLesen as inhaberinZustand, zustandNacheinander, zustandSchreiben as inhaberinSchreiben, type Speicher, type Umgebung } from '../quantenSInhaberin';
import { ANNAHME as STELLE_ANNAHME, ANTWORT as STELLE_ANTWORT, PAKET as STELLE_PAKET, annahmeWegBStand, annehmenWegB, oeffnungenAnfordern, oeffnungenSammeln } from '../quantenSStelleWegB';
import { paketAbholen } from '../quantenSInhaberinPaket';
import { runde, type Messer, type PraepUmgebung } from '../quantenSPraepAblauf';
import { AUFTRAG_ALT, auftragLesen, auftragNachricht } from '../quantenSPraepAuftrag';
import { drbg } from '../quantenSPraepTresor';
import { sBestaetigungNachricht } from '../quantenSPraeparieren';

const API = 'https://knoten.test/api';
const K = 'c2'.repeat(32);
const JETZT = 1_800_000_000;
const BESTELLT = JETZT - 900;
const N = 1200;
const V = 4;
const T = 1;
const TOL = 2;
const AUSGEBER = '99'.repeat(32);
const PRAEP = [0x61, 0x62, 0x63, 0x64].map((b) => b.toString(16).repeat(32));
const LOS = PRAEP.map(adresseVon);
const FREMD = '77'.repeat(32);
const INHABERIN_STELLEN: [{ adresse: string; schluessel: string }, { adresse: string; schluessel: string }] = [
  { adresse: adresseVon('31'.repeat(32)), schluessel: pubVon('31'.repeat(32)) },
  { adresse: adresseVon('32'.repeat(32)), schluessel: pubVon('32'.repeat(32)) },
];

function speicher(): Speicher & { daten: Map<string, string> } {
  const daten = new Map<string, string>();
  return { daten, lesen: async (k) => daten.get(k) ?? null, schreiben: async (k, v) => void daten.set(k, v), loeschen: async (k) => void daten.delete(k) };
}

interface Opt {
  register?: (eintraege: Record<string, unknown>[]) => void;
  bestellung?: (b: Record<string, unknown>) => void;
  /** Antwort des Knotens auf s_ausgeben (Vorgabe: annehmen und den Token zeigen). */
  ausgeben?: (koerper: Record<string, any>) => { status: number; zeigen: boolean };
}

/** Ein Knoten im Speicher: Register mit der Bestellung und Briefkasten (Unterschriften prüft briefkasten.test.ts). */
function knoten(opt: Opt = {}) {
  let id = 0;
  const kasten: { id: number; von: string; an: string; inhalt: string }[] = [];
  const kette: { token: Record<string, unknown> | null; eingereicht: Record<string, any>[]; hoehe: number; final: number; anmeldungen: Record<string, any>[] } = {
    token: null, eingereicht: [], hoehe: 100, final: 0, anmeldungen: [],
  };
  const f = (async (url: string, init?: RequestInit) => {
    const ok = (o: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) }) as unknown as Response;
    if (url === `${API}/quanten-w/note?k=${K}`) {
      return kette.token ? ok(kette.token) : ({ ok: false, status: 404, text: async () => '{"error":"unbekannt"}' } as unknown as Response);
    }
    if (url === `${API}/status`) return ok({ height: kette.hoehe });
    if (url === `${API}/health/combined`) return ok({ sync_diagnostics: { finalized_height: kette.final } });
    if (url === `${API}/quanten-w/s_binden` || url === `${API}/quanten-w/s_waehlen` || url === `${API}/quanten-w/s_anmelden`) {
      const q = JSON.parse(init!.body as string).quanten_w;
      if (url.endsWith('s_binden')) kette.token = { ...kette.token!, gebunden: true, d: q.d };
      if (url.endsWith('s_waehlen')) kette.token = { ...kette.token!, gewaehlt: true, c: Number(q.c) };
      if (url.endsWith('s_anmelden')) {
        kette.anmeldungen.push(q);
        kette.token = null; // eingelöst (die Rechnung der Kette prüft die Stelle vorab selbst)
      }
      return ok({ ok: true });
    }
    if (url === `${API}/quanten-w/s_ausgeben`) {
      const koerper = JSON.parse(init!.body as string);
      kette.eingereicht.push(koerper);
      const a = opt.ausgeben?.(koerper) ?? { status: 200, zeigen: true };
      if (a.zeigen) {
        const q = koerper.quanten_w;
        kette.token = { k: q.k, art: 's', n: q.n, t: q.t, v: q.validatoren.length, tol: q.tol, inhaber: q.inhaber, stellen: q.annahme, gebunden: false, gewaehlt: false, fehl: 0, wert_mikro: 1, probe_art: q.probe_art, wurzel: q.wurzel, proben: q.proben };
      }
      return { ok: a.status === 200, status: a.status, text: async () => (a.status === 200 ? '{"ok":true}' : '{"error":"quanten_w_bestaetigung: abgewiesen"}') } as unknown as Response;
    }
    if (url === `${API}/quanten-w/praeparatoren`) {
      const eintraege: Record<string, unknown>[] = [...PRAEP, FREMD].map((s) => ({ konto: adresseVon(s), pub: pubVon(s), gemeldet: 1, im_los_ab: 2 }));
      opt.register?.(eintraege);
      const b: Record<string, unknown> = {
        k: K, ausgeber: adresseVon(AUSGEBER), v: V, t: T, zeit: BESTELLT, frist: BESTELLT + 2 * 86400, runde: losRunde(BESTELLT),
        deckung: 1_000_000, pfand: bestellPfand(1_000_000), im_abbild: 5, los: LOS,
      };
      opt.bestellung?.(b);
      return ok({ aktiv: true, vorlauf: 86400, nachlauf: 1, hoechstens: 256, praeparatoren: eintraege, bestellungen: [b] });
    }
    const k = JSON.parse(init!.body as string);
    if (url.endsWith('/briefkasten/ablegen')) {
      kasten.push({ id: ++id, von: k.von, an: k.an, inhalt: k.inhalt });
      return ok({ ok: true, id });
    }
    if (url.endsWith('/briefkasten/abholen')) {
      const alle = kasten.filter((x) => x.an === k.an && x.id > k.nach);
      const b = alle.slice(0, 32);
      return ok({ briefe: b.map(({ id: i, von, inhalt }) => ({ id: i, von, inhalt, zeit: JETZT })), mehr: alle.length > b.length });
    }
    if (url.endsWith('/briefkasten/quittieren')) {
      const vor = kasten.length;
      for (let i = kasten.length - 1; i >= 0; i--) if (kasten[i].an === k.an && kasten[i].id <= k.bis) kasten.splice(i, 1);
      return ok({ ok: true, geloescht: vor - kasten.length });
    }
    throw new Error('unbekannt ' + url);
  }) as unknown as typeof fetch;
  const einwerfen = (von: string, an: string, inhalt: string) => void kasten.push({ id: ++id, von, an, inhalt });
  return { f, kasten, einwerfen, kette };
}

function umgebung(f: typeof fetch, saat: string, jetzt = JETZT): PraepUmgebung & { geheim: ReturnType<typeof speicher>; ablage: ReturnType<typeof speicher> } {
  return { fetchFn: f, apiBasis: API, geheim: speicher(), ablage: speicher(), zufall: drbg(saat.repeat(32)), jetzt: () => jetzt * 1000 };
}

const wallet = (s: string) => ({ entsperren: async () => ({ privateKey: '0x' + s }) });
const ideal: Messer = { messen: async (u, t, y) => u.map((ui, i) => (ui === y[i] ? t[i] : (i * 7) % 2)) };
/** Jede passende Stelle falsch: die ehrliche Vorlage bestünde nicht. */
const kaputt: Messer = { messen: async (u, t, y) => u.map((ui, i) => (ui === y[i] ? 1 - t[i] : 0)) };

const GELOST: AusgeberZustand = {
  k: K, ausgeber: adresseVon(AUSGEBER), v: V, t: T, deckung: 1_000_000, zeit: BESTELLT, stand: 'gelost', buchzeit: BESTELLT,
  runde: losRunde(BESTELLT), frist: BESTELLT + 2 * 86400, los: LOS,
};

/** Die Inhaberin verschlüsselt y an die Gelosten (neuWegB). */
async function inhaberinBestellt(f: typeof fetch) {
  const sp = speicher();
  const ab = speicher();
  const ui: Umgebung = { fetchFn: f, speicher: sp, ablage: ab, zufall: drbg('1a'.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => JETZT * 1000 };
  const best = await neuWegB(ui, N, K, INHABERIN_STELLEN);
  return { best, sp };
}

async function welt(opt: Opt = {}) {
  const k = knoten(opt);
  const ua = umgebung(k.f, 'a0');
  await zustandSchreiben(ua, GELOST);
  const { best, sp } = await inhaberinBestellt(knoten().f);
  return { k, ua, best, inhaberinSpeicher: sp };
}

/** Die Gelosten x (1-basiert) beantworten ihre Aufträge mit ihrem eigenen Ablauf. */
async function praepAntworten(k: ReturnType<typeof knoten>, xs: number[], messer = ideal, ups: Record<number, PraepUmgebung> = {}) {
  const out: Record<number, Awaited<ReturnType<typeof runde>>> = {};
  for (const x of xs) {
    ups[x] ??= umgebung(k.f, (0x10 + x).toString(16));
    out[x] = await runde(ups[x], wallet(PRAEP[x - 1]), messer);
  }
  return out;
}

/** Die Nachricht in einem Brief an den Ausgeber (zum Fälschen). */
function antwortenImKasten(k: ReturnType<typeof knoten>): Nachricht[] {
  const zs = new Zusammensetzer();
  const out: Nachricht[] = [];
  for (const b of k.kasten.filter((x) => x.an === adresseVon(AUSGEBER))) {
    const m = zs.hinzu(oeffnen(AUSGEBER, b.inhalt, JETZT), JETZT);
    if (m) out.push(m);
  }
  return out;
}

/** Eine Antwort als Hülle von `absender` an den Ausgeber einwerfen. */
function einwerfen(k: ReturnType<typeof knoten>, absender: string, antwort: unknown, saat = 'e1') {
  for (const brief of einpacken(absender, { adresse: adresseVon(AUSGEBER), pub: pubVon(AUSGEBER) }, 'antwort', ethers.toUtf8Bytes(JSON.stringify(antwort)), JETZT, drbg(saat.repeat(32)))) {
    k.einwerfen(adresseVon(absender), adresseVon(AUSGEBER), brief);
  }
}

/** Antwort neu unterschreiben (mit dem Schlüssel `schl`). */
function neuUnterschreiben(a: Record<string, any>, schl: string) {
  const m = antwortNachricht(a.k, a.x, a.von, a.bis, hashListe(a.blaetter), a.fuer_inhaberin, hashListe(a.buendel), hashListe(a.buendel_sig), a.teile, a.zaehlung, a.basen_hash);
  return { ...a, validator: adresseVon(schl), sig: unterschreiben(schl, m) };
}

describe('B4b-4c-2c: Ausgeber beauftragt und sammelt', () => {
  test('Gutfall Ende zu Ende: vier Aufträge, vier Antworten, Wurzel und Proben; die Inhaberin liest x', async () => {
    const w = await welt();
    const r = await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    expect(r.gesendet).toEqual([1, 2, 3, 4]);
    expect((await zustandLesen(w.ua))!.stand).toBe('beauftragt');
    // Jede Geloste bekommt genau einen Auftrag, und ihr eigener Ablauf nimmt ihn an.
    for (const a of LOS) expect(w.k.kasten.filter((b) => b.an === a).length).toBeGreaterThan(0);
    const p = await praepAntworten(w.k, [1, 2, 3, 4]);
    for (let x = 1; x <= V; x++) {
      expect(p[x].abgelehnt).toEqual([]);
      expect(p[x].beantwortet).toEqual([K]);
    }
    // Der Ausgeber sammelt in seiner Runde (derselbe Kasten wie als Präparatorin).
    const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
    expect(ra.abgelehnt).toEqual([]);
    expect(ra.antworten.map((a) => a.x).sort()).toEqual([1, 2, 3, 4]);
    expect(ra.antworten.filter((a) => a.fertig)).toHaveLength(1);
    expect(w.k.kasten.filter((b) => b.an === adresseVon(AUSGEBER))).toHaveLength(0);
    const z = (await zustandLesen(w.ua))!;
    expect(z.stand).toBe('beantwortet');
    // Wurzel und Proben unabhängig nachgerechnet.
    const antw = [1, 2, 3, 4].map((x) => JSON.parse(w.ua.ablage.daten.get(ANTWORT + x)!));
    expect(z.wurzel).toBe(merkleWurzel(antw.flatMap((a) => a.blaetter)));
    expect(z.proben).toEqual([probeHashV2(K, 0, antw.map((a) => a.teile[0])), probeHashV2(K, 1, antw.map((a) => a.teile[1]))]);
    expect(antw.map((a) => a.basen_hash)).toEqual(w.best.basen_verschluesselt!.map(basenHash));
    // Was die Inhaberin bekommt, kann nur sie öffnen: x passt zu ihrem Abschnitt.
    const ischl = w.inhaberinSpeicher.daten.get('aequitas.quantenS.inhaberin.schluessel')!;
    for (const a of antw) {
      const ab = abschnitt(N, V, a.x)!;
      expect(fuerInhaberinOeffnen(ischl, a.fuer_inhaberin, K, ab.von, ab.bis)).toHaveLength(ab.bis - ab.von);
    }
    expect(await antwortenStand(w.ua)).toEqual({ fehlen: [], wurzel: z.wurzel, proben: z.proben });
    // Danach wird nichts mehr gesendet.
    await expect(auftraegeSenden(w.ua, wallet(AUSGEBER))).rejects.toThrow('alle Antworten sind da');
  });

  test('Wiederholung: derselbe Auftrag Byte für Byte, nur an die Fehlenden; die Präparatorin antwortet dasselbe', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    const z = (await zustandLesen(w.ua))!;
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    expect(JSON.stringify(auftragBauen(AUSGEBER, z, r, 2))).toBe(JSON.stringify(auftragBauen(AUSGEBER, z, r, 2)));
    const ups: Record<number, PraepUmgebung> = {};
    await praepAntworten(w.k, [1, 2], ideal, ups);
    await runde(w.ua, wallet(AUSGEBER), ideal);
    expect((await antwortenStand(w.ua)).fehlen).toEqual([3, 4]);
    // Präparatorin 1 hat ihre Antwort, bekommt nichts; 3 und 4 bekommen den Auftrag noch einmal.
    expect((await auftraegeSenden(w.ua, wallet(AUSGEBER))).gesendet).toEqual([3, 4]);
    expect(w.k.kasten.filter((b) => b.an === LOS[0])).toHaveLength(0);
    // Präparatorin 2 antwortet (ein Auftrag kam doppelt an) noch einmal dasselbe: wiederholt, kein Fehler.
    const erste = w.ua.ablage.daten.get(ANTWORT + 2)!;
    const r2 = await praepAntworten(w.k, [3, 4]);
    // 3 und 4 haben den Auftrag zweimal im Kasten: einmal gemessen, einmal aus dem Tresor wiederholt.
    expect(r2[3].beantwortet).toEqual([K]);
    expect(r2[3].wiederholt).toEqual([K]);
    // Eine zweite, gleiche Antwort von 2 (Netz wiederholt) zählt als wiederholt.
    einwerfen(w.k, PRAEP[1], JSON.parse(erste));
    const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
    expect(ra.abgelehnt).toEqual([]);
    // Je eine doppelte Antwort von 2, 3 und 4: gleich, also nur wiederholt.
    expect(ra.wiederholt).toEqual([K, K, K]);
    expect(ra.antworten.map((a) => a.x).sort()).toEqual([3, 4]);
    expect((await zustandLesen(w.ua))!.stand).toBe('beantwortet');
  });

  test('Missbrauch: fremde, vertauschte, veränderte und zweite Antworten werden abgewiesen', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    await praepAntworten(w.k, [1, 2]);
    // Die echten Antworten lesen (ohne den Kasten zu leeren), dann leeren.
    const echt = antwortenImKasten(w.k).map((m) => JSON.parse(ethers.toUtf8String(m.nutzlast)));
    const a2 = echt.find((a) => a.x === 2)!;
    const a1 = echt.find((a) => a.x === 1)!;
    w.k.kasten.splice(0, w.k.kasten.length);
    const faelle: [string, string, Record<string, unknown>, string][] = [
      ['ein Fremder unterschreibt als 2', FREMD, neuUnterschreiben(a2, FREMD), 'nicht von der Gelosten 2'],
      ['Geloste 1 gibt sich als 2 aus', PRAEP[0], neuUnterschreiben(a2, PRAEP[0]), 'nicht von der Gelosten 2'],
      ['echte Antwort 2, Hülle von 1', PRAEP[0], a2, 'nicht von der Gelosten 2'],
      ['Blatt verändert', PRAEP[1], { ...a2, blaetter: [a2.blaetter[1], ...a2.blaetter.slice(1)] }, 'nicht von der Gelosten unterschrieben'],
      ['anderes K', PRAEP[1], neuUnterschreiben({ ...a2, k: 'd0'.repeat(32) }, PRAEP[1]), 'K oder Abschnitt'],
      ['anderer Abschnitt', PRAEP[1], neuUnterschreiben({ ...a2, von: a2.von + 1 }, PRAEP[1]), 'K oder Abschnitt'],
      ['andere Basen', PRAEP[1], neuUnterschreiben({ ...a2, basen_hash: basenHash(w.best.basen_verschluesselt![0]) }, PRAEP[1]), 'nicht mit den Basen'],
      ['ohne Basen-Hash', PRAEP[1], neuUnterschreiben({ ...a2, basen_hash: undefined }, PRAEP[1]), 'nicht mit den Basen'],
      ['Zählung unmöglich', PRAEP[1], neuUnterschreiben({ ...a2, zaehlung: [[3, 4], a2.zaehlung[1]] }, PRAEP[1]), 'unmöglich'],
      ['ohne Stichprobe v2', PRAEP[1], neuUnterschreiben({ ...a2, teile: undefined, zaehlung: undefined }, PRAEP[1]), 'Stichprobe v2 fehlt'],
      ['nur eine Zählung', PRAEP[1], neuUnterschreiben({ ...a2, zaehlung: a2.zaehlung.slice(0, 1) }, PRAEP[1]), 'Stichprobe v2 fehlt'],
      ['nur ein Teil-Hash', PRAEP[1], neuUnterschreiben({ ...a2, teile: a2.teile.slice(0, 1) }, PRAEP[1]), 'Stichprobe v2 fehlt'],
      ['Teil-Hash ohne Form', PRAEP[1], neuUnterschreiben({ ...a2, teile: [a2.teile[0], 'AB'.repeat(32)] }, PRAEP[1]), 'Stichprobe v2 fehlt'],
      ['eigenes Bündel nicht leer', PRAEP[1], neuUnterschreiben({ ...a2, buendel: a2.buendel.map((b: string, i: number) => (i === 1 ? a2.buendel[0] : b)) }, PRAEP[1]), 'Bündel'],
      ['Bündel fehlt', PRAEP[1], neuUnterschreiben({ ...a2, buendel: a2.buendel.slice(0, 3), buendel_sig: a2.buendel_sig.slice(0, 3) }, PRAEP[1]), 'Bündel'],
      ['fremdes Feld', PRAEP[1], { ...a2, mehr: 1 }, 'Antwort: unbekanntes Feld'],
    ];
    for (const [i, [, absender, antwort, grund]] of faelle.entries()) {
      // Jede Hülle mit eigener Kennung (sonst weist schon der Zusammensetzer die Wiederholung ab).
      einwerfen(w.k, absender, JSON.parse(JSON.stringify(antwort)), (0x20 + i).toString(16));
      const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
      expect(ra.antworten).toEqual([]);
      expect(ra.abgelehnt.map((a) => a.grund).join()).toContain(grund);
    }
    expect(w.ua.ablage.daten.has(ANTWORT + 2)).toBe(false);
    // Die echte Antwort 2 wird angenommen; eine zweite, andere (neu gemessen, neu unterschrieben) nicht.
    einwerfen(w.k, PRAEP[1], a2);
    expect((await runde(w.ua, wallet(AUSGEBER), ideal)).antworten).toEqual([{ k: K, x: 2, fertig: false }]);
    const anders = neuUnterschreiben({ ...a2, zaehlung: [a2.zaehlung[0], [a2.zaehlung[1][0], a2.zaehlung[1][1] + (a2.zaehlung[1][1] < a2.zaehlung[1][0] ? 1 : -1)]] }, PRAEP[1]);
    einwerfen(w.k, PRAEP[1], anders, 'f2');
    const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
    expect(ra.abgelehnt.map((a) => a.grund).join()).toContain('schon eine andere Antwort');
    expect(JSON.parse(w.ua.ablage.daten.get(ANTWORT + 2)!)).toEqual(a2);
    // Antwort 1 gilt weiter.
    einwerfen(w.k, PRAEP[0], a1, 'f3');
    expect((await runde(w.ua, wallet(AUSGEBER), ideal)).antworten).toEqual([{ k: K, x: 1, fertig: false }]);
  });

  test('Missbrauch: ohne eigene Bestellung nimmt die Runde keine Antwort an', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    await praepAntworten(w.k, [1]);
    const fremd = umgebung(w.k.f, 'b0'); // anderes Gerät mit derselben Wallet, ohne Bestellung
    const ra = await runde(fremd, wallet(AUSGEBER), ideal);
    expect(ra.antworten).toEqual([]);
    expect(ra.abgelehnt.map((a) => a.grund)).toEqual(['keine Bestellung']);
  });

  test('ehrliche Vorlage bestünde nicht: Abbruch vor der Kette, Stand bleibt beauftragt', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    await praepAntworten(w.k, [1, 2, 3, 4], kaputt);
    const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
    expect(ra.abgelehnt.map((a) => a.grund).join()).toContain('bestünde bei Toleranz 2 % nicht');
    expect((await zustandLesen(w.ua))!.stand).toBe('beauftragt');
  });

  test('Missbrauch: der Knoten setzt für eine Geloste einen fremden Schlüssel ein -- nichts gesendet', async () => {
    const w = await welt({ register: (e) => void (e[1].pub = pubVon(FREMD)) });
    await expect(beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL)).rejects.toThrow('Register: Form');
    expect(w.k.kasten).toHaveLength(0);
    expect(w.ua.ablage.daten.has(RAHMEN)).toBe(false);
    expect((await zustandLesen(w.ua))!.stand).toBe('gelost');
  });

  const faelle: [string, Opt, (b: Bestellung) => Bestellung, number, string][] = [
    ['Los im Register anders', { bestellung: (b) => void (b.los = [LOS[1], LOS[0], LOS[2], LOS[3]]) }, (b) => b, TOL, 'Los passt nicht'],
    ['Bestellung fehlt im Register', { bestellung: (b) => void (b.k = 'd0'.repeat(32)) }, (b) => b, TOL, 'nicht (mehr) im Register'],
    ['Geloste fehlt im Register', { register: (e) => void e.splice(2, 1) }, (b) => b, TOL, 'nicht (eindeutig) im Register'],
    ['Inhaberin ist der Ausgeber', {}, (b) => ({ ...b, inhaberin: adresseVon(AUSGEBER), inhaberin_schluessel: pubVon(AUSGEBER) }), TOL, 'Ausgeber selbst'],
    ['Schlüssel der Inhaberin fremd', {}, (b) => ({ ...b, inhaberin_schluessel: pubVon(FREMD) }), TOL, 'gehoert nicht zur Adresse'],
    ['Stelle ist die Inhaberin', {}, (b) => ({ ...b, stellen: [{ adresse: b.inhaberin, schluessel: b.inhaberin_schluessel }, b.stellen[1]] }), TOL, 'Annahmestelle 0'],
    ['zweimal dieselbe Stelle', {}, (b) => ({ ...b, stellen: [b.stellen[0], b.stellen[0]] }), TOL, 'Annahmestelle 1'],
    ['Basen im Klartext', {}, (b) => ({ ...b, basen: ['0'], basen_verschluesselt: undefined }), TOL, 'nur verschlüsselt'],
    ['Basen zusätzlich im Klartext', {}, (b) => ({ ...b, basen: ['0'] }), TOL, 'nur verschlüsselt'],
    ['ein Abschnitt zu wenig', {}, (b) => ({ ...b, basen_verschluesselt: b.basen_verschluesselt!.slice(0, 3) }), TOL, '4 Abschnitte verlangt'],
    ['Chiffrat kein Hex', {}, (b) => ({ ...b, basen_verschluesselt: ['zz', ...b.basen_verschluesselt!.slice(1)] }), TOL, 'Abschnitt 1: Form'],
    ['Toleranz unbekannt', {}, (b) => b, 7, 'Toleranz unbekannt'],
    ['n zu klein für k_note', {}, (b) => ({ ...b, n: 1100 }), TOL, 'Prüfgröße'],
    ['n größer, als die Kette ab dem Stichtag ausgibt', {}, (b) => ({ ...b, n: 4098 }), TOL, 'höchstens 4096 Stellen'],
    ['n kein Zahlwert', {}, (b) => ({ ...b, n: '2822' as unknown as number }), TOL, 'höchstens 4096 Stellen'],
  ];
  test.each(faelle)('abgewiesen vor dem Senden: %s', async (_, opt, aendern, tol, grund) => {
    const w = await welt(opt);
    await expect(beauftragen(w.ua, wallet(AUSGEBER), aendern(w.best), tol)).rejects.toThrow(grund);
    expect(w.k.kasten).toHaveLength(0);
    expect(w.ua.ablage.daten.has(RAHMEN)).toBe(false);
  });

  test('nur die Wallet des Ausgebers, nur gelost, nur einmal, nur im Zeitfenster', async () => {
    const w = await welt();
    await expect(beauftragen(w.ua, wallet(FREMD), w.best, TOL)).rejects.toThrow('nicht die des Ausgebers');
    await expect(auftraegeSenden(w.ua, wallet(AUSGEBER))).rejects.toThrow('noch nicht beauftragt');
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    await expect(beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL)).rejects.toThrow('schon beauftragt');
    await expect(auftraegeSenden(w.ua, wallet(FREMD))).rejects.toThrow('nicht die des Ausgebers');
    const spaet = { ...w.ua, jetzt: () => (JETZT + AUFTRAG_ALT) * 1000 };
    await expect(auftraegeSenden(spaet, wallet(AUSGEBER))).rejects.toThrow('zu alt');
    const verfallen = { ...w.ua, jetzt: () => (GELOST.frist! + 1) * 1000 };
    await expect(auftraegeSenden(verfallen, wallet(AUSGEBER))).rejects.toThrow('verfallen');
    // Ungelost: kein Auftrag.
    const u2 = umgebung(knoten().f, 'c0');
    await zustandSchreiben(u2, { ...GELOST, stand: 'bestellt', los: undefined });
    await expect(beauftragen(u2, wallet(AUSGEBER), w.best, TOL)).rejects.toThrow('noch nicht gelost');
  });

  test('der Auftrag ist genau der, den die Präparatorin prüft (Nachricht, Felder, Basen ihres Abschnitts)', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    const zs = new Zusammensetzer();
    let m: Nachricht | null = null;
    for (const b of w.k.kasten.filter((x) => x.an === LOS[2])) m = zs.hinzu(oeffnen(PRAEP[2], b.inhalt, JETZT), JETZT) ?? m;
    expect(m!.art).toBe('auftrag');
    expect(m!.von).toBe(adresseVon(AUSGEBER));
    const q = auftragLesen(m!.nutzlast);
    expect(q).toMatchObject({ k: K, n: N, t: T, tol: TOL, x: 3, validatoren: LOS, basen: '', probe_art: 2, zeit: JETZT, praeger: adresseVon(AUSGEBER) });
    expect(q.basen_verschluesselt).toBe(w.best.basen_verschluesselt![2]);
    expect(ethers.verifyMessage(auftragNachricht(q), q.praeger_sig).toLowerCase()).toBe(adresseVon(AUSGEBER));
  });

  test('Missbrauch: der Ausgeber im eigenen Los -- der Rahmen gilt nicht', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    expect(() => rahmenPruefen(r, { ...GELOST, los: [adresseVon(AUSGEBER), LOS[1], LOS[2], LOS[3]] })).toThrow('eigenen Los');
    expect(() => rahmenPruefen(r, GELOST)).not.toThrow();
  });

  test('Reste einer früheren Runde zählen nie: beauftragen und vergessen räumen auf', async () => {
    const w = await welt();
    w.ua.ablage.daten.set(ANTWORT + 3, '{"alt":1}');
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    expect(w.ua.ablage.daten.has(ANTWORT + 3)).toBe(false);
    expect((await antwortenStand(w.ua)).fehlen).toEqual([1, 2, 3, 4]);
    // Vergessen erst nach der Frist, dann alles weg.
    await expect(vergessen(w.ua)).rejects.toThrow('gilt noch');
    await praepAntworten(w.k, [1]);
    await runde(w.ua, wallet(AUSGEBER), ideal);
    const nach = { ...w.ua, jetzt: () => (GELOST.frist! + 1) * 1000 };
    await vergessen(nach);
    expect([...w.ua.ablage.daten.keys()].filter((k) => k.startsWith('aequitas.quantenS.ausgeber.'))).toEqual([]);
  });

  test('Grenze: Antworten über ANTWORTEN_MAX werden nicht gesichert', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    for (let x = 1; x <= 3; x++) w.ua.ablage.daten.set(ANTWORT + x, 'x'.repeat(Math.ceil(ANTWORTEN_MAX / 3)));
    await praepAntworten(w.k, [4]);
    const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
    expect(ra.abgelehnt.map((a) => a.grund).join()).toContain('zu groß');
    expect(w.ua.ablage.daten.has(ANTWORT + 4)).toBe(false);
  });
});

// ------------------------------------------------------------ Prüfvektor

const PFAD = path.join(__dirname, 'vektoren', 'quanten_s_ausgeber_auftrag_vektor.json');

/** Ende zu Ende mit festem Zufall; daraus der Vektor, den der Knoten mit eigenem Code prüft. */
async function vektorBauen() {
  const w = await welt();
  await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
  // Den Auftrag an die Geloste 2 aus dem Kasten lesen, bevor sie ihn abholt.
  const zs = new Zusammensetzer();
  let m: Nachricht | null = null;
  for (const b of w.k.kasten.filter((x) => x.an === LOS[1])) m = zs.hinzu(oeffnen(PRAEP[1], b.inhalt, JETZT), JETZT) ?? m;
  const auftrag = auftragLesen(m!.nutzlast);
  await praepAntworten(w.k, [1, 2, 3, 4]);
  await runde(w.ua, wallet(AUSGEBER), ideal);
  const z = (await zustandLesen(w.ua))!;
  const antw = [1, 2, 3, 4].map((x) => JSON.parse(w.ua.ablage.daten.get(ANTWORT + x)!));
  const treffer = [0, 1].map((s) => antw.reduce((a, x) => a + x.zaehlung[s][0], 0));
  const fehlerZ = [0, 1].map((s) => antw.reduce((a, x) => a + x.zaehlung[s][1], 0));
  return {
    hinweis: 'Aus der App (lib/__tests__/quantenSAusgeberRunde.test.ts, Ende zu Ende); der Knoten prüft ihn mit eigenem Code. Schlüssel NUR für Tests.',
    ausgeber_schluessel_nur_test: AUSGEBER,
    praeparatoren_schluessel_nur_test: PRAEP,
    k: K,
    n: N,
    t: T,
    tol: TOL,
    los: LOS,
    basen_hashes: w.best.basen_verschluesselt!.map(basenHash),
    auftrag,
    auftrag_nachricht: auftragNachricht(auftrag),
    // In der Form für Inhaberin und Annahmestelle (Bündel nur als Hashes, die Unterschrift bleibt prüfbar).
    abschnitte: antw.map((a) => ({
      x: a.x, von: a.von, bis: a.bis, blaetter: a.blaetter, fuer_inhaberin: a.fuer_inhaberin, buendel_hash: hashListe(a.buendel),
      buendel_sig_hash: hashListe(a.buendel_sig), teile: a.teile, zaehlung: a.zaehlung, sig: a.sig, basen_hash: a.basen_hash,
    })),
    wurzel: z.wurzel,
    proben: z.proben,
    treffer,
    fehler: fehlerZ,
  };
}

describe('B4b-4c-2c: Prüfvektor', () => {
  test('Byte für Byte wie im Vektor (der Knoten prüft genau ihn)', async () => {
    const neu = await vektorBauen();
    if (process.env.AEQUITAS_VEKTOR_SCHREIBEN === '1') fs.writeFileSync(PFAD, JSON.stringify(neu, null, 1) + '\n');
    const alt = JSON.parse(fs.readFileSync(PFAD, 'utf8'));
    expect(neu).toEqual(alt);
    expect(alt.abschnitte).toHaveLength(V);
  });
});

// ------------------------------------------------------------ B4b-4c-2d: Bestätigungen

/** Bis zum Stand `beantwortet`; die Präparatorinnen behalten ihre Geräte (Tresor) für die Bestätigung. */
async function bisBeantwortet(messer = ideal) {
  const w = await welt();
  await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
  const ups: Record<number, PraepUmgebung> = {};
  await praepAntworten(w.k, [1, 2, 3, 4], messer, ups);
  await runde(w.ua, wallet(AUSGEBER), ideal);
  expect((await zustandLesen(w.ua))!.stand).toBe('beantwortet');
  return { ...w, ups };
}

/** Eine Bestätigung {k, x, sig} als Hülle von `absender` an den Ausgeber. */
function bestaetigungEinwerfen(k: ReturnType<typeof knoten>, absender: string, inhalt: unknown, saat: string) {
  for (const brief of einpacken(absender, { adresse: adresseVon(AUSGEBER), pub: pubVon(AUSGEBER) }, 'bestaetigung', ethers.toUtf8Bytes(JSON.stringify(inhalt)), JETZT, drbg(saat.repeat(32)))) {
    k.einwerfen(adresseVon(absender), adresseVon(AUSGEBER), brief);
  }
}

describe('B4b-4c-2d: Ausgeber holt die Bestätigungen', () => {
  test('Gutfall Ende zu Ende: jede Geloste prüft die Bündel der anderen und bestätigt genau diese Ausgabe', async () => {
    const w = await bisBeantwortet();
    expect((await bestaetigungenAnfordern(w.ua, wallet(AUSGEBER))).gesendet).toEqual([1, 2, 3, 4]);
    const p = await praepAntworten(w.k, [1, 2, 3, 4], ideal, w.ups);
    for (let x = 1; x <= V; x++) {
      expect(p[x].abgelehnt).toEqual([]);
      expect(p[x].bestaetigt).toEqual([K]);
    }
    const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
    expect(ra.abgelehnt).toEqual([]);
    expect(ra.bestaetigungen.map((b) => b.x).sort()).toEqual([1, 2, 3, 4]);
    expect(ra.bestaetigungen.filter((b) => b.fertig)).toHaveLength(1);
    const z = (await zustandLesen(w.ua))!;
    expect(z.stand).toBe('bestaetigt');
    const st = await bestaetigungenStand(w.ua);
    expect(st.fehlen).toEqual([]);
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    st.bestaetigungen!.forEach((sig, i) => {
      expect(ethers.verifyMessage(sBestaetigungNachricht(K, z.wurzel!, N, T, LOS, i + 1, z.proben!, r.zeit, TOL), sig).toLowerCase()).toBe(LOS[i]);
    });
    await expect(bestaetigungenAnfordern(w.ua, wallet(AUSGEBER))).rejects.toThrow('alle Bestätigungen sind da');
    // Spätere Antworten oder Bestätigungen derselben Gelosten (Netz wiederholt) stören nicht.
    expect((await antwortenStand(w.ua)).wurzel).toBe(z.wurzel);
  });

  test('Wiederholung: nur an die Fehlenden, dieselbe Anfrage, dieselbe Bestätigung', async () => {
    const w = await bisBeantwortet();
    await bestaetigungenAnfordern(w.ua, wallet(AUSGEBER));
    const z = (await zustandLesen(w.ua))!;
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    const antw = [1, 2, 3, 4].map((x) => JSON.parse(w.ua.ablage.daten.get(ANTWORT + x)!));
    expect(JSON.stringify(bestaetigenAnfrageBauen(AUSGEBER, z, r, antw, 3))).toBe(JSON.stringify(bestaetigenAnfrageBauen(AUSGEBER, z, r, antw, 3)));
    await praepAntworten(w.k, [1, 2], ideal, w.ups);
    await runde(w.ua, wallet(AUSGEBER), ideal);
    expect((await bestaetigungenStand(w.ua)).fehlen).toEqual([3, 4]);
    expect((await bestaetigungenAnfordern(w.ua, wallet(AUSGEBER))).gesendet).toEqual([3, 4]);
    const p = await praepAntworten(w.k, [3, 4], ideal, w.ups);
    // 3 und 4 haben die Anfrage zweimal: einmal neu bestätigt, einmal wiederholt (dieselbe Unterschrift).
    expect(p[3].bestaetigt).toEqual([K]);
    expect(p[3].wiederholt).toEqual([K]);
    const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
    expect(ra.abgelehnt).toEqual([]);
    expect(ra.wiederholt).toEqual([K, K]);
    expect((await zustandLesen(w.ua))!.stand).toBe('bestaetigt');
  });

  test('Missbrauch: fremde, vertauschte, für eine andere Ausgabe unterschriebene und zweite Bestätigungen', async () => {
    const w = await bisBeantwortet();
    const z = (await zustandLesen(w.ua))!;
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    const echt = (schl: string, x: number, wurzel = z.wurzel!) => unterschreiben(schl, sBestaetigungNachricht(K, wurzel, N, T, LOS, x, z.proben!, r.zeit, TOL));
    const faelle: [string, string, Record<string, unknown>, string][] = [
      ['ein Fremder als 2', FREMD, { k: K, x: 2, sig: echt(FREMD, 2) }, 'nicht von der Gelosten 2'],
      ['Geloste 1 als 2', PRAEP[0], { k: K, x: 2, sig: echt(PRAEP[0], 2) }, 'nicht von der Gelosten 2'],
      ['echte 2 in Hülle von 1', PRAEP[0], { k: K, x: 2, sig: echt(PRAEP[1], 2) }, 'nicht von der Gelosten 2'],
      ['2 für Platz 3', PRAEP[1], { k: K, x: 2, sig: echt(PRAEP[1], 3) }, 'über diese Ausgabe'],
      ['andere Wurzel', PRAEP[1], { k: K, x: 2, sig: echt(PRAEP[1], 2, 'ee'.repeat(32)) }, 'über diese Ausgabe'],
      ['anderes K', PRAEP[1], { k: 'd0'.repeat(32), x: 2, sig: echt(PRAEP[1], 2) }, 'K oder Nummer'],
      ['Nummer außerhalb', PRAEP[1], { k: K, x: 5, sig: echt(PRAEP[1], 2) }, 'K oder Nummer'],
      ['Unterschrift kein Text', PRAEP[1], { k: K, x: 2, sig: 7 }, 'K oder Nummer'],
    ];
    for (const [i, [, absender, inhalt, grund]] of faelle.entries()) {
      bestaetigungEinwerfen(w.k, absender, inhalt, (0x40 + i).toString(16));
      const ra = await runde(w.ua, wallet(AUSGEBER), ideal);
      expect(ra.bestaetigungen).toEqual([]);
      expect(ra.abgelehnt.map((a) => a.grund).join()).toContain(grund);
    }
    expect(w.ua.ablage.daten.has(BESTAETIGUNG + 2)).toBe(false);
    // Eine andere, schon gesicherte Bestätigung wird nie überschrieben.
    w.ua.ablage.daten.set(BESTAETIGUNG + 2, '0x' + 'ab'.repeat(65));
    bestaetigungEinwerfen(w.k, PRAEP[1], { k: K, x: 2, sig: echt(PRAEP[1], 2) }, '5f');
    expect((await runde(w.ua, wallet(AUSGEBER), ideal)).abgelehnt.map((a) => a.grund).join()).toContain('schon eine andere');
  });

  test('Missbrauch: vor allen Antworten keine Bestätigung; veränderte Ablage hält die Anfragen auf', async () => {
    const w = await welt();
    await beauftragen(w.ua, wallet(AUSGEBER), w.best, TOL);
    await expect(bestaetigungenAnfordern(w.ua, wallet(AUSGEBER))).rejects.toThrow('noch nicht alle Antworten');
    bestaetigungEinwerfen(w.k, PRAEP[0], { k: K, x: 1, sig: '0x' + '11'.repeat(65) }, '61');
    expect((await runde(w.ua, wallet(AUSGEBER), ideal)).abgelehnt.map((a) => a.grund)).toEqual(['keine offenen Bestätigungen']);

    const b = await bisBeantwortet();
    // Eine gesicherte Antwort verändert (Blatt): die Unterschrift der Gelosten passt nicht mehr.
    const a2 = JSON.parse(b.ua.ablage.daten.get(ANTWORT + 2)!);
    b.ua.ablage.daten.set(ANTWORT + 2, JSON.stringify({ ...a2, blaetter: [a2.blaetter[1], ...a2.blaetter.slice(1)] }));
    await expect(bestaetigungenAnfordern(b.ua, wallet(AUSGEBER))).rejects.toThrow('nicht von der Gelosten unterschrieben');
    b.ua.ablage.daten.set(ANTWORT + 2, JSON.stringify(a2));
    // Wurzel im Zustand verändert: passt nicht zu den Antworten.
    const z = (await zustandLesen(b.ua))!;
    await zustandSchreiben(b.ua, { ...z, wurzel: 'ee'.repeat(32) });
    await expect(bestaetigungenAnfordern(b.ua, wallet(AUSGEBER))).rejects.toThrow('Wurzel oder Proben');
    await zustandSchreiben(b.ua, z);
    // Fremde Wallet, zu spät.
    await expect(bestaetigungenAnfordern(b.ua, wallet(FREMD))).rejects.toThrow('nicht die des Ausgebers');
    await expect(bestaetigungenAnfordern({ ...b.ua, jetzt: () => (JETZT + AUFTRAG_ALT) * 1000 }, wallet(AUSGEBER))).rejects.toThrow('zu alt');
    expect(b.k.kasten.filter((x) => LOS.includes(x.an))).toHaveLength(0);
  });

  test('Missbrauch: die Präparatorin lehnt eine Anfrage mit vertauschten Bündeln ab', async () => {
    const w = await bisBeantwortet();
    const z = (await zustandLesen(w.ua))!;
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    const antw = [1, 2, 3, 4].map((x) => JSON.parse(w.ua.ablage.daten.get(ANTWORT + x)!));
    // Der Ausgeber reicht Geloster 2 das Bündel, das 1 für 3 gemacht hat (neu unterschrieben -- der Auftrag selbst ist echt).
    const falsch = antw.map((a) => ({ ...a, buendel: [...a.buendel], buendel_sig: [...a.buendel_sig] }));
    falsch[0].buendel[1] = antw[0].buendel[2];
    falsch[0].buendel_sig[1] = antw[0].buendel_sig[2];
    const q = bestaetigenAnfrageBauen(AUSGEBER, z, r, falsch, 2);
    for (const brief of einpacken(AUSGEBER, { adresse: LOS[1], pub: pubVon(PRAEP[1]) }, 'bestaetigung', ethers.toUtf8Bytes(JSON.stringify(q)), JETZT, drbg('71'.repeat(32)))) {
      w.k.einwerfen(adresseVon(AUSGEBER), LOS[1], brief);
    }
    const p = await praepAntworten(w.k, [2], ideal, w.ups);
    expect(p[2].bestaetigt).toEqual([]);
    expect(p[2].abgelehnt).toHaveLength(1);
  });
});

// ------------------------------------------------------------ Prüfvektor 2d

const PFAD_2D = path.join(__dirname, 'vektoren', 'quanten_s_ausgeber_bestaetigen_vektor.json');

describe('B4b-4c-2d: Prüfvektor', () => {
  test('Byte für Byte wie im Vektor (der Knoten prüft genau ihn)', async () => {
    const w = await bisBeantwortet();
    await bestaetigungenAnfordern(w.ua, wallet(AUSGEBER));
    // Die Anfrage an Geloste 2 aus dem Kasten, bevor sie abholt.
    const zs = new Zusammensetzer();
    let m: Nachricht | null = null;
    for (const b of w.k.kasten.filter((x) => x.an === LOS[1])) m = zs.hinzu(oeffnen(PRAEP[1], b.inhalt, JETZT), JETZT) ?? m;
    const q = JSON.parse(ethers.toUtf8String(m!.nutzlast));
    await praepAntworten(w.k, [1, 2, 3, 4], ideal, w.ups);
    await runde(w.ua, wallet(AUSGEBER), ideal);
    const z = (await zustandLesen(w.ua))!;
    expect(z.stand).toBe('bestaetigt');
    const neu = {
      hinweis: 'Aus der App (lib/__tests__/quantenSAusgeberRunde.test.ts, Ende zu Ende); der Knoten prüft ihn mit eigenem Code. Bündel und Blätter nur als Hash (Größe).',
      ausgeber_schluessel_nur_test: AUSGEBER,
      los: LOS,
      wurzel: z.wurzel,
      blaetter_hash: hashListe(q.blaetter),
      buendel_hash: hashListe(q.buendel),
      // Die Anfrage an Geloste 2 mit allen Feldern; Blätter und Bündel geleert (ihre Hashes oben).
      anfrage: { ...q, blaetter: [], buendel: [] },
      bestaetigungen: (await bestaetigungenStand(w.ua)).bestaetigungen,
    };
    if (process.env.AEQUITAS_VEKTOR_SCHREIBEN === '1') fs.writeFileSync(PFAD_2D, JSON.stringify(neu, null, 1) + '\n');
    expect(neu).toEqual(JSON.parse(fs.readFileSync(PFAD_2D, 'utf8')));
    expect(merkleWurzel(q.blaetter)).toBe(z.wurzel);
  });
});

// ------------------------------------------------------------ B4b-4c-2e: Ausgabe gegen das Los

async function bisBestaetigt(opt: Opt = {}) {
  const k = knoten(opt);
  const ua = umgebung(k.f, 'a0');
  await zustandSchreiben(ua, GELOST);
  const { best } = await inhaberinBestellt(knoten().f);
  await beauftragen(ua, wallet(AUSGEBER), best, TOL);
  const ups: Record<number, PraepUmgebung> = {};
  await praepAntworten(k, [1, 2, 3, 4], ideal, ups);
  await runde(ua, wallet(AUSGEBER), ideal);
  await bestaetigungenAnfordern(ua, wallet(AUSGEBER));
  await praepAntworten(k, [1, 2, 3, 4], ideal, ups);
  await runde(ua, wallet(AUSGEBER), ideal);
  expect((await zustandLesen(ua))!.stand).toBe('bestaetigt');
  return { k, ua, best };
}

describe('B4b-4c-2e: Ausgabe gegen das Los', () => {
  test('Gutfall: eingereicht wie die Kette es prüft; danach nie doppelt', async () => {
    const w = await bisBestaetigt();
    expect(await ausgeben(w.ua, wallet(AUSGEBER))).toEqual({ stand: 'ausgegeben' });
    expect(w.k.kette.eingereicht).toHaveLength(1);
    const koerper = w.k.kette.eingereicht[0];
    const z = (await zustandLesen(w.ua))!;
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    expect(z.stand).toBe('ausgegeben');
    expect(koerper.wallet).toBe(adresseVon(AUSGEBER));
    expect(koerper.zeit).toBe(r.zeit);
    const q = koerper.quanten_w;
    expect(Object.keys(q)).toEqual(['k', 'n', 't', 'wurzel', 'validatoren', 'bestaetigungen', 'deckung', 'tol', 'inhaber', 'annahme', 'proben', 'probe_art', 'wallet_sig']);
    expect(q).toMatchObject({ k: K, n: N, t: T, wurzel: z.wurzel, validatoren: LOS, deckung: 1_000_000, tol: TOL, inhaber: r.inhaberin, annahme: r.stellen, proben: z.proben, probe_art: 2 });
    expect(q.bestaetigungen).toEqual((await bestaetigungenStand(w.ua)).bestaetigungen);
    const m = sAusgabeNachricht(adresseVon(AUSGEBER), K, N, T, z.wurzel!, LOS, z.proben!, r.stellen, r.inhaberin, 1_000_000, r.zeit, TOL, 2);
    expect(ethers.verifyMessage(m, q.wallet_sig).toLowerCase()).toBe(adresseVon(AUSGEBER));
    // Noch einmal: nichts mehr eingereicht.
    expect(await ausgeben(w.ua, wallet(AUSGEBER))).toEqual({ stand: 'ausgegeben' });
    expect(w.k.kette.eingereicht).toHaveLength(1);
  });

  test('Netz bricht nach dem Einreichen ab: später nur nachsehen, nicht doppelt einreichen', async () => {
    const w = await bisBestaetigt({ ausgeben: () => ({ status: 200, zeigen: false }) });
    expect(await ausgeben(w.ua, wallet(AUSGEBER))).toEqual({ stand: 'eingereicht' });
    expect((await zustandLesen(w.ua))!.stand).toBe('bestaetigt');
    // Der Block kommt: der Knoten zeigt den Token.
    const q = w.k.kette.eingereicht[0].quanten_w;
    w.k.kette.token = { k: q.k, art: 's', n: q.n, t: q.t, v: 4, tol: q.tol, inhaber: q.inhaber, stellen: q.annahme, probe_art: 2, wurzel: q.wurzel, proben: q.proben };
    expect(await ausgeben(w.ua, wallet(AUSGEBER))).toEqual({ stand: 'ausgegeben' });
    expect(w.k.kette.eingereicht).toHaveLength(1);
  });

  test('Missbrauch: K steht mit einer anderen Ausgabe auf der Kette -- nichts eingereicht, kein Stand', async () => {
    const w = await bisBestaetigt();
    const z = (await zustandLesen(w.ua))!;
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    const echt = { k: K, art: 's', n: N, t: T, v: 4, tol: TOL, inhaber: r.inhaberin, stellen: r.stellen, probe_art: 2, wurzel: z.wurzel, proben: z.proben };
    for (const anders of [{ wurzel: 'ee'.repeat(32) }, { proben: [z.proben![1], z.proben![0]] }, { inhaber: LOS[0] }, { stellen: [r.stellen[1], r.stellen[0]] }, { probe_art: undefined }, { v: 3 }]) {
      w.k.kette.token = { ...echt, ...anders };
      await expect(ausgeben(w.ua, wallet(AUSGEBER))).rejects.toThrow('nicht mit dieser Ausgabe');
    }
    expect(w.k.kette.eingereicht).toHaveLength(0);
    expect((await zustandLesen(w.ua))!.stand).toBe('bestaetigt');
  });

  const faelle: [string, Opt, string][] = [
    ['Los im Register anders', { bestellung: (b) => void (b.los = [LOS[1], LOS[0], LOS[2], LOS[3]]) }, 'passt nicht zur Ausgabe'],
    ['Deckung im Register anders', { bestellung: (b) => void ((b.deckung = 2_000_000), (b.pfand = bestellPfand(2_000_000))) }, 'passt nicht zur Ausgabe'],
  ];
  test.each(faelle)('Missbrauch vor dem Einreichen: %s', async (_, opt, grund) => {
    // Erst ehrlich bis bestätigt, dann ändert der Knoten sein Register.
    const w = await bisBestaetigt();
    const k2 = knoten(opt);
    const u2 = { ...w.ua, fetchFn: k2.f };
    await expect(ausgeben(u2, wallet(AUSGEBER))).rejects.toThrow(grund);
    expect(k2.kette.eingereicht).toHaveLength(0);
  });

  test('Missbrauch: Bestätigung in der Ablage verändert, fremde Wallet, zu spät, Abweisung des Knotens', async () => {
    const w = await bisBestaetigt();
    const alt = w.ua.ablage.daten.get(BESTAETIGUNG + 2)!;
    w.ua.ablage.daten.set(BESTAETIGUNG + 2, w.ua.ablage.daten.get(BESTAETIGUNG + 1)!);
    await expect(ausgeben(w.ua, wallet(AUSGEBER))).rejects.toThrow('Bestätigung 2 fehlt oder passt nicht');
    w.ua.ablage.daten.set(BESTAETIGUNG + 2, alt);
    await expect(ausgeben(w.ua, wallet(FREMD))).rejects.toThrow('nicht die des Ausgebers');
    await expect(ausgeben({ ...w.ua, jetzt: () => (JETZT + AUFTRAG_ALT) * 1000 }, wallet(AUSGEBER))).rejects.toThrow('zu alt');
    expect(w.k.kette.eingereicht).toHaveLength(0);
    const k2 = knoten({ ausgeben: () => ({ status: 400, zeigen: false }) });
    await expect(ausgeben({ ...w.ua, fetchFn: k2.f }, wallet(AUSGEBER))).rejects.toThrow('HTTP 400');
    expect((await zustandLesen(w.ua))!.stand).toBe('bestaetigt');
  });

  test('vor allen Bestätigungen keine Ausgabe', async () => {
    const w = await bisBeantwortet();
    await expect(ausgeben(w.ua, wallet(AUSGEBER))).rejects.toThrow('noch nicht alle Bestätigungen');
    expect(w.k.kette.eingereicht).toHaveLength(0);
  });

  test('Prüfvektor: Körper der Ausgabe Byte für Byte (der Knoten prüft genau ihn)', async () => {
    const w = await bisBestaetigt();
    await ausgeben(w.ua, wallet(AUSGEBER));
    const neu = {
      hinweis: 'Aus der App (lib/__tests__/quantenSAusgeberRunde.test.ts, Ende zu Ende, dieselbe Ausgabe wie 2c/2d); der Knoten prüft ihn mit eigenem Code.',
      ausgeber_schluessel_nur_test: AUSGEBER,
      bestell_zeit: BESTELLT,
      koerper_ausgeben: JSON.stringify(w.k.kette.eingereicht[0]),
    };
    const pfad = path.join(__dirname, 'vektoren', 'quanten_s_ausgeber_ausgeben_vektor.json');
    if (process.env.AEQUITAS_VEKTOR_SCHREIBEN === '1') fs.writeFileSync(pfad, JSON.stringify(neu, null, 1) + '\n');
    expect(neu).toEqual(JSON.parse(fs.readFileSync(pfad, 'utf8')));
  });
});

// ------------------------------------------------------------ B4b-4c-2f: Paket an die Inhaberin

/** Ende zu Ende bis zur Ausgabe; die Inhaberin hat ihr Gerät (Umgebung) am selben Knoten. */
async function bisAusgegeben() {
  const k = knoten();
  const ua = umgebung(k.f, 'a0');
  await zustandSchreiben(ua, GELOST);
  const sp = speicher();
  const ab = speicher();
  const ui: Umgebung = { fetchFn: k.f, speicher: sp, ablage: ab, zufall: drbg('1a'.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => JETZT * 1000 };
  const best = await neuWegB(ui, N, K, INHABERIN_STELLEN);
  await beauftragen(ua, wallet(AUSGEBER), best, TOL);
  const ups: Record<number, PraepUmgebung> = {};
  await praepAntworten(k, [1, 2, 3, 4], ideal, ups);
  await runde(ua, wallet(AUSGEBER), ideal);
  await bestaetigungenAnfordern(ua, wallet(AUSGEBER));
  await praepAntworten(k, [1, 2, 3, 4], ideal, ups);
  await runde(ua, wallet(AUSGEBER), ideal);
  expect(await ausgeben(ua, wallet(AUSGEBER))).toEqual({ stand: 'ausgegeben' });
  const inhaberin = (await inhaberinZustand(ui))!;
  return { k, ua, ui, best, sp, ab, inhaberin, ups };
}

describe('B4b-4c-2f: Paket an die Inhaberin', () => {
  test('Gutfall: die Inhaberin holt das Paket aus ihrem Kasten und nimmt den Token an', async () => {
    const w = await bisAusgegeben();
    expect(await paketAbholen(w.ui)).toEqual({ stand: 'warten', warten: 'keins', abgewiesen: [] });
    expect((await paketSenden(w.ua, wallet(AUSGEBER))).briefe).toBeGreaterThan(0);
    expect(await paketAbholen(w.ui)).toEqual({ stand: 'angenommen', k: K, n: N });
    const z = (await inhaberinZustand(w.ui))!;
    expect(z.k).toBe(K);
    expect(z.validatoren).toEqual(LOS);
    expect(z.x).toMatch(/^[0-9a-f]+$/);
    // Kasten der Inhaberin quittiert; ein zweiter Abruf ändert nichts.
    expect(w.k.kasten.filter((b) => b.an === w.best.inhaberin)).toHaveLength(0);
    expect(await paketAbholen(w.ui)).toEqual({ stand: 'angenommen', k: K, n: N });
  });

  test('vor der Ausgabe wird der Kasten nicht angefasst', async () => {
    const w = await bisAusgegeben();
    await paketSenden(w.ua, wallet(AUSGEBER));
    const token = w.k.kette.token;
    w.k.kette.token = null;
    const r = await paketAbholen(w.ui);
    expect(r).toEqual({ stand: 'warten', warten: 'kette', abgewiesen: [] });
    expect(w.k.kasten.filter((b) => b.an === w.best.inhaberin).length).toBeGreaterThan(0);
    w.k.kette.token = token;
    expect((await paketAbholen(w.ui)).stand).toBe('angenommen');
  });

  test('Missbrauch: gefälschte Pakete (fremder Absender, verändertes Blatt, fremder Abschnitt, anderes K) -- abgewiesen, das echte danach angenommen', async () => {
    const w = await bisAusgegeben();
    const r: Rahmen = JSON.parse(w.ua.ablage.daten.get(RAHMEN)!);
    const antw = [1, 2, 3, 4].map((x) => JSON.parse(w.ua.ablage.daten.get(ANTWORT + x)!));
    const echt = antw.map((a) => ({
      x: a.x, von: a.von, bis: a.bis, blaetter: a.blaetter, fuer_inhaberin: a.fuer_inhaberin, buendel_hash: hashListe(a.buendel),
      buendel_sig_hash: hashListe(a.buendel_sig), teile: a.teile, zaehlung: a.zaehlung, sig: a.sig, basen_hash: a.basen_hash,
    }));
    const an = { adresse: r.inhaberin, pub: r.inhaberin_schluessel };
    const senden = (absender: string, inhalt: unknown, saat: string) => {
      for (const b of einpacken(absender, an, 'paket', ethers.toUtf8Bytes(JSON.stringify(inhalt)), JETZT, drbg(saat.repeat(32)))) w.k.einwerfen(adresseVon(absender), r.inhaberin, b);
    };
    const anders = (i: number, f: (a: Record<string, any>) => Record<string, any>) => echt.map((a, j) => (j === i ? f({ ...a }) : a));
    senden(FREMD, { k: K, validatoren: LOS, abschnitte: anders(1, (a) => ({ ...a, blaetter: [a.blaetter[1], ...a.blaetter.slice(1)] })) }, '81');
    senden(FREMD, { k: K, validatoren: LOS, abschnitte: anders(2, (a) => ({ ...a, basen_hash: echt[0].basen_hash })) }, '82');
    // Die Geloste 3 selbst unterschreibt einen Abschnitt mit dem Hash fremder Basen (sie hat in falschen Basen präpariert).
    senden(FREMD, {
      k: K, validatoren: LOS, abschnitte: anders(2, (a) => {
        const b: Record<string, any> = { ...a, basen_hash: echt[0].basen_hash };
        return { ...b, sig: unterschreiben(PRAEP[2], antwortNachricht(K, b.x, b.von, b.bis, hashListe(b.blaetter), b.fuer_inhaberin, b.buendel_hash, b.buendel_sig_hash, b.teile, b.zaehlung, b.basen_hash)) };
      }),
    }, '87');
    senden(FREMD, { k: K, validatoren: LOS, abschnitte: [echt[1], echt[0], echt[2], echt[3]] }, '83');
    senden(FREMD, { k: 'd0'.repeat(32), validatoren: LOS, abschnitte: echt }, '84');
    senden(FREMD, { k: K, validatoren: LOS, abschnitte: echt.slice(0, 3) }, '85');
    senden(FREMD, { k: K, validatoren: LOS, abschnitte: echt, mehr: 1 }, '86');
    // Echter Abschnitt 2, aber von einem Fremden unterschrieben, der sich in die Liste des Pakets setzt:
    // die Inhaberin prüft gegen IHRE Liste der Gelosten (an die sie verschlüsselt hat), nicht gegen die des Pakets.
    const fremd2 = { ...echt[1], sig: unterschreiben(FREMD, antwortNachricht(K, 2, echt[1].von, echt[1].bis, hashListe(echt[1].blaetter), echt[1].fuer_inhaberin, echt[1].buendel_hash, echt[1].buendel_sig_hash, echt[1].teile, echt[1].zaehlung, echt[1].basen_hash)) };
    senden(FREMD, { k: K, validatoren: [LOS[0], adresseVon(FREMD), LOS[2], LOS[3]], abschnitte: [echt[0], fremd2, echt[2], echt[3]] }, '88');
    const r1 = await paketAbholen(w.ui);
    expect(r1.stand).toBe('warten');
    // Ganze Nachrichten lagen im Kasten, aber keine liess sich annehmen (Nr. 140 Teil 2b).
    expect((r1 as { warten: string }).warten).toBe('ungueltig');
    const grund = (r1 as { abgewiesen: string[] }).abgewiesen.join(' | ');
    for (const g of ['nicht von Validator 2 unterschrieben', 'nicht von Validator 3 unterschrieben', 'Chiffrat getauscht', 'nicht die Form', 'anderes K', 'Zahl der Abschnitte', 'Felder']) expect(grund).toContain(g);
    expect((await inhaberinZustand(w.ui))!.k).toBeUndefined();
    // Die falschen sind erledigt (quittiert); das echte Paket wird angenommen -- auch von einem anderen Absender wäre es gültig.
    await paketSenden(w.ua, wallet(AUSGEBER));
    expect((await paketAbholen(w.ui)).stand).toBe('angenommen');
  });

  /** Vor der ersten Anfrage an den Briefkasten (an diese Adresse) laeuft erst f. */
  const dazwischen = (ui: Umgebung, f: () => Promise<unknown>, weg = '/briefkasten/'): Umgebung => {
    let einmal = true;
    return {
      ...ui,
      fetchFn: (async (url: string, init?: RequestInit) => {
        if (einmal && url.includes(weg)) {
          einmal = false;
          await f();
        }
        return ui.fetchFn(url, init);
      }) as typeof fetch,
    };
  };

  test.each<[string, (ui: Umgebung) => Promise<unknown>]>([
    ['mit offenen Basen', (ui) => neuInhaberin(ui, N, 1, INHABERIN_STELLEN)],
    ['zu demselben K', (ui) => neuWegB(ui, N, K, INHABERIN_STELLEN)],
  ])('Missbrauch: Waehrend des Abholens vergessen und neu bestellt (%s) -- die neue Bestellung bleibt unberuehrt', async (_, neuBestellen) => {
    const w = await bisAusgegeben();
    await paketSenden(w.ua, wallet(AUSGEBER));
    let neue: unknown;
    const u = dazwischen(w.ui, async () => {
      await vergessenInhaberin(w.ui);
      await neuBestellen(w.ui);
      neue = [...w.sp.daten, ...w.ab.daten];
    });
    await expect(paketAbholen(u)).rejects.toThrow('nicht mehr im Geraet');
    expect([...w.sp.daten, ...w.ab.daten]).toEqual(neue);
    // Quittiert ist nichts: Der Brief liegt noch da.
    expect(w.k.kasten.filter((b) => b.an === w.best.inhaberin).length).toBeGreaterThan(0);
  });

  test.each(['/briefkasten/abholen', '/briefkasten/quittieren'])('Ohne gueltiges Paket, vergessen und neu bestellt bei %s: Die neue Bestellung beginnt mit leerer Liste und leerem Zaehler', async (weg) => {
    const w = await bisAusgegeben();
    w.k.einwerfen(adresseVon(FREMD), w.best.inhaberin, 'ab'); // laesst sich nicht oeffnen, wird quittiert
    const u = dazwischen(w.ui, async () => {
      await vergessenInhaberin(w.ui);
      await neuInhaberin(w.ui, N, 1, INHABERIN_STELLEN);
    }, weg);
    await expect(paketAbholen(u)).rejects.toThrow('nicht mehr im Geraet');
    expect([w.ab.daten.has(PAKET_NACH), w.ab.daten.has(PAKET_GESEHEN)]).toEqual([false, false]);
  });

  test('Gesichert wird erst, wenn ein anderer Aufruf mit dem Zustand fertig ist (Reihe des Zustands)', async () => {
    const w = await bisAusgegeben();
    await paketSenden(w.ua, wallet(AUSGEBER));
    const vorher = [...w.sp.daten, ...w.ab.daten];
    let weiter!: () => void;
    let voriger: Promise<void> | undefined;
    const lauf = paketAbholen(dazwischen(w.ui, async () => {
      voriger = zustandNacheinander(() => new Promise<void>((r) => (weiter = r)));
    }));
    void lauf.catch(() => undefined);
    // Mit einer Grenze: Scheitert der Lauf schon vorher, endet der Test, statt zu haengen.
    for (let i = 0; !voriger && i < 5000; i++) await new Promise((r) => setTimeout(r, 1));
    expect(voriger).toBeDefined();
    for (let i = 0; i < 1000; i++) await Promise.resolve();
    const waehrend = [...w.sp.daten, ...w.ab.daten];
    weiter(); // vor der Pruefung: Sonst bliebe die Reihe bei einem Fehler fuer alle Tests danach stehen.
    await voriger;
    expect(waehrend).toEqual(vorher);
    expect((await lauf).stand).toBe('angenommen');
  });

  test('Zwei Abrufe zugleich: Der zweite ueberschreibt die Maske einer inzwischen gebundenen Annahme nicht', async () => {
    const w = await bisAusgegeben();
    await paketSenden(w.ua, wallet(AUSGEBER));
    const briefe = [...w.k.kasten];
    let maske: number | undefined;
    const u = dazwischen(w.ui, async () => {
      expect((await paketAbholen(w.ui)).stand).toBe('angenommen');
      await einloesen(w.ui, 0);
      maske = (await inhaberinZustand(w.ui))!.z;
      for (const b of briefe) if (!w.k.kasten.includes(b)) w.k.kasten.push(b); // der erste Abruf quittierte erst danach
      w.ab.daten.delete(PAKET_GESEHEN);
    });
    expect((await paketAbholen(u)).stand).toBe('angenommen');
    expect([typeof maske, (await inhaberinZustand(w.ui))!.z]).toEqual(['number', maske]);
  });

  test('Pruefung von #250, P2: Liegt inzwischen ein anderer Token im Geraet, meldet das Abholen keinen Erfolg, und der Brief bleibt', async () => {
    const w = await bisAusgegeben();
    await paketSenden(w.ua, wallet(AUSGEBER));
    const anderer = { ...(await inhaberinZustand(w.ui))!, k: 'd7'.repeat(32), x: '00' };
    const briefe = [...w.k.kasten];
    await expect(paketAbholen(dazwischen(w.ui, () => inhaberinSchreiben(w.ui, anderer)))).rejects.toThrow('schon einen anderen');
    expect((await inhaberinZustand(w.ui))!.k).toBe(anderer.k);
    expect([w.k.kasten, w.ab.daten.has(PAKET_GESEHEN), w.ab.daten.has(PAKET_NACH)]).toEqual([briefe, false, false]);
  });

  test('Pruefung von #250, P3: Hat ein anderer Abruf den Token angenommen und quittiert, meldet dieser ihn statt zu warten', async () => {
    const w = await bisAusgegeben();
    await paketSenden(w.ua, wallet(AUSGEBER));
    const u = dazwischen(w.ui, async () => {
      expect((await paketAbholen(w.ui)).stand).toBe('angenommen');
      expect(w.k.kasten.filter((b) => b.an === w.best.inhaberin)).toEqual([]);
    });
    expect(await paketAbholen(u)).toEqual({ stand: 'angenommen', k: K, n: N });
  });

  test('Scheitert das Sichern des Tokens, ist der Brief nicht erledigt: Beim naechsten Mal klappt es', async () => {
    const w = await bisAusgegeben();
    await paketSenden(w.ua, wallet(AUSGEBER));
    const { schreiben } = w.sp;
    w.sp.schreiben = async () => {
      throw new Error('Speicher voll');
    };
    await expect(paketAbholen(w.ui)).rejects.toThrow('Speicher voll');
    w.sp.schreiben = schreiben;
    expect(await paketAbholen(w.ui)).toEqual({ stand: 'angenommen', k: K, n: N });
  });

  test('Missbrauch: Paket vor der Ausgabe wird nicht gesendet; Token auf der Kette passt nicht -- nicht angenommen', async () => {
    const w = await bisAusgegeben();
    const z = (await zustandLesen(w.ua))!;
    await zustandSchreiben(w.ua, { ...z, stand: 'bestaetigt' });
    await expect(paketSenden(w.ua, wallet(AUSGEBER))).rejects.toThrow('erst ausgeben');
    await zustandSchreiben(w.ua, z);
    await expect(paketSenden(w.ua, wallet(FREMD))).rejects.toThrow('nicht die des Ausgebers');
    await paketSenden(w.ua, wallet(AUSGEBER));
    // Der Knoten zeigt einen anderen Token (andere Wurzel): annehmen weist ab.
    w.k.kette.token = { ...w.k.kette.token!, wurzel: 'ee'.repeat(32) };
    const r = await paketAbholen(w.ui);
    expect(r.stand).toBe('warten');
    expect((r as { abgewiesen: string[] }).abgewiesen.join()).toContain('Wurzel');
    expect((await inhaberinZustand(w.ui))!.k).toBeUndefined();
  });
});

describe('Nr. 140 Teil 2b: Arten der Fehler beim Abholen des Pakets', () => {
  async function artVon(p: Promise<unknown>): Promise<{ art: string | undefined; meldung: string }> {
    try {
      await p;
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return { art: `kein QuantenSFehler: ${String(e)}`, meldung: '' };
      return { art: e.art, meldung: e.message };
    }
    return { art: 'kein Fehler', meldung: '' };
  }

  test('Gerät, Reihenfolge: ohne Ablage, ohne Bestellung, beschädigte Listen im Gerät', async () => {
    const w = await bisAusgegeben();
    expect(await artVon(paketAbholen({ ...w.ui, ablage: undefined }))).toEqual({ art: 'geraet', meldung: 'ohne Ablage kein Weg B' });
    expect(await artVon(paketAbholen({ ...w.ui, speicher: speicher(), ablage: speicher() }))).toEqual({ art: 'reihenfolge', meldung: 'keine Bestellung in Weg B' });
    // Missbrauch: jede Liste, die keine ist oder deren Eintraege nicht die
    // Form haben, ist beschaedigt -- auch null, eine Zahl oder ein Objekt
    // (vorher ein TypeError ohne Art); abgeholt wird dann nichts.
    const abfragen: string[] = [];
    const f = w.ui.fetchFn;
    const ui = { ...w.ui, fetchFn: (async (url: string, init?: RequestInit) => (abfragen.push(String(url)), f(url, init))) as typeof fetch };
    // '""' ginge ohne die Prüfung auf eine Liste als leere Liste durch; ein
    // gültiger Schlüssel mit einem dritten Teil ohne die Prüfung der Länge
    // jedes Eintrags.
    const k = `${adresseVon(FREMD)}|${'00'.repeat(16)}`;
    for (const kaputt of ['kein json', 'null', '5', '"x"', '""', '{}', '{"length":1}', '[["fremd",1]]', '[[1,2,3]]', JSON.stringify([[k, 1, 2]]), JSON.stringify([[k]])]) {
      await w.ui.ablage!.schreiben(PAKET_GESEHEN, kaputt, false);
      expect(await artVon(paketAbholen(ui))).toEqual({ art: 'geraet', meldung: 'Liste erledigter Huellen beschaedigt' });
    }
    expect(abfragen.filter((a) => a.includes('briefkasten'))).toEqual([]);
    await w.ui.ablage!.loeschen(PAKET_GESEHEN);
    await w.ui.ablage!.schreiben(PAKET_NACH, '-1', false);
    expect(await artVon(paketAbholen(w.ui))).toEqual({ art: 'geraet', meldung: 'Zaehler beschaedigt' });
  });
});

// ------------------------------------------------------------ B4b-4c-2f-2b: Annahmestelle in Weg B

const STELLE_SCHL = ['31'.repeat(32), '32'.repeat(32)];

/** Bis die Inhaberin gebunden und gewählt hat; Bindung und Wahl final. Gibt die Vorlage für Stelle b. */
async function bisVorlage(b: 0 | 1) {
  const w = await bisAusgegeben();
  await paketSenden(w.ua, wallet(AUSGEBER));
  expect((await paketAbholen(w.ui)).stand).toBe('angenommen');
  const vorlage = await einloesen(w.ui, b);
  expect(vorlage.validatoren).toEqual(LOS);
  w.k.kette.hoehe = 150;
  return { ...w, vorlage, vorlageText: JSON.stringify(vorlage) };
}

function stelleUmgebung(k: ReturnType<typeof knoten>, saat: string): Umgebung {
  return { fetchFn: k.f, speicher: speicher(), ablage: speicher(), zufall: drbg(saat.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => JETZT * 1000 };
}

/** Die Präparatorinnen beantworten Öffnungs-Anfragen (erst sehen, dann nach der Finalität herausgeben). */
async function oeffnenLassen(w: Awaited<ReturnType<typeof bisVorlage>>, su: Umgebung, schl: string, wer = [1, 2, 3, 4]) {
  await oeffnungenAnfordern(su, schl, w.vorlageText);
  const r1 = await praepAntworten(w.k, wer, ideal, w.ups);
  for (const x of wer) expect(r1[x].abgelehnt.map((a) => a.grund).join()).toContain('gesehen');
  w.k.kette.final = w.k.kette.hoehe;
  expect((await oeffnungenAnfordern(su, schl, w.vorlageText)).gesendet).toEqual([1, 2, 3, 4]);
  const r2 = await praepAntworten(w.k, wer, ideal, w.ups);
  for (const x of wer) expect(r2[x].geoeffnet).toEqual([K]);
}

describe('B4b-4c-2f-2b: Annahmestelle in Weg B', () => {
  test('Gutfall Ende zu Ende: Öffnungen über den Briefkasten, dieselben Prüfungen wie Weg A, eingelöst', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '5b');
    const netz: string[] = [];
    const f = su.fetchFn;
    su.fetchFn = (async (url: string, init?: RequestInit) => (netz.push(String(url)), f(url, init))) as typeof fetch;
    await oeffnenLassen(w, su, STELLE_SCHL[1]);
    const s1 = await oeffnungenSammeln(su, STELLE_SCHL[1]);
    expect(s1.abgewiesen).toEqual([]);
    expect(s1.fehlen).toEqual([]);
    expect(s1.neu.sort()).toEqual([1, 2, 3, 4]);
    const schritte: string[] = [];
    const erg = await annehmenWegB(su, STELLE_SCHL[1], (s) => schritte.push(s));
    expect(erg).toMatchObject({ k: K, stelle_nummer: 1, stelle: adresseVon(STELLE_SCHL[1]), vorab: 'besteht', urteil: 'eingeloest' });
    expect(erg.stichprobe).toBeGreaterThan(0);
    expect(schritte).toEqual(['pruefen', 'blaetter', 'oeffnung', 'anmelden', 'urteil']);
    expect(w.k.kette.anmeldungen).toHaveLength(1);
    // Der Adapter bleibt im Gerät: keine Anfrage an *.weg-b.invalid ging ans Netz.
    expect(netz.filter((u) => u.includes('.invalid'))).toEqual([]);
  });

  // M3 der Prüfung von #247: Ist die Stelle die Wallet der App, liegt im selben Kasten auch, womit sie bezahlt wird.
  test('Eine Vorlage fürs Bezahlen im selben Kasten kommt in den Eingang, bevor sie quittiert wird', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '5f');
    await oeffnenLassen(w, su, STELLE_SCHL[1]);
    const ich = adresseVon(STELLE_SCHL[1]);
    const v = { k: 'e1'.repeat(32), b: 0, x: '0110', vorlage: '0x' + '5c'.repeat(64) + '1b' };
    const sende = (absender: string, inhalt: unknown, saat: string) => {
      for (const b of einpacken(absender, { adresse: ich, pub: pubVon(STELLE_SCHL[1]) }, 'vorlage', ethers.toUtf8Bytes(JSON.stringify(inhalt)), JETZT, drbg(saat.repeat(32)))) w.k.einwerfen(adresseVon(absender), ich, b);
    };
    sende(AUSGEBER, v, 'b1');
    sende(FREMD, { ...v, x: '2' }, 'b2');
    // Die App endet beim Sichern der Vorlage, dann beim Sichern der Liste erledigter Hüllen: Der Brief liegt noch da.
    const schreiben = su.ablage!.schreiben;
    for (const [ende, liegt] of [[EINGANG, 0], ['aequitas.quantenS.stelle.wegb.gesehen', 1]] as const) {
      su.ablage!.schreiben = async (k, wert, g) => {
        if (k === ende) throw new Error('App beendet');
        await schreiben(k, wert, g);
      };
      await expect(oeffnungenSammeln(su, STELLE_SCHL[1])).rejects.toThrow('App beendet');
      expect(await eingangLesen(su.ablage!)).toHaveLength(liegt);
      expect(w.k.kasten.filter((x) => x.an === ich).length).toBeGreaterThan(4);
    }
    su.ablage!.schreiben = schreiben;
    const s = await oeffnungenSammeln(su, STELLE_SCHL[1]);
    expect([s.fehlen, s.abgewiesen]).toEqual([[], ['Vorlage: Form']]);
    expect(await eingangLesen(su.ablage!)).toEqual([{ an: ich, von: adresseVon(AUSGEBER), zeit: JETZT, vorlage: JSON.stringify(v), k: v.k }]);
    expect(w.k.kasten.filter((x) => x.an === ich)).toEqual([]);
  });

  test('Missbrauch: fremde, vertauschte und falsche Öffnungen werden nicht gesichert', async () => {
    const w = await bisVorlage(0);
    const su = stelleUmgebung(w.k, '5c');
    await oeffnenLassen(w, su, STELLE_SCHL[0]);
    // Echte Antwort 2 lesen (vor dem Sammeln), dann den Kasten leeren und Fälschungen einwerfen.
    const ich = adresseVon(STELLE_SCHL[0]);
    const zs = new Zusammensetzer();
    const echt: Record<number, any> = {};
    for (const b of w.k.kasten.filter((x) => x.an === ich)) {
      const m = zs.hinzu(oeffnen(STELLE_SCHL[0], b.inhalt, JETZT), JETZT);
      if (m) echt[JSON.parse(ethers.toUtf8String(m.nutzlast)).x] = JSON.parse(ethers.toUtf8String(m.nutzlast));
    }
    w.k.kasten.splice(0, w.k.kasten.length);
    const an = { adresse: ich, pub: pubVon(STELLE_SCHL[0]) };
    const werfen = (absender: string, inhalt: unknown, saat: string) => {
      for (const b of einpacken(absender, an, 'oeffnung', ethers.toUtf8Bytes(JSON.stringify(inhalt)), JETZT, drbg(saat.repeat(32)))) w.k.einwerfen(adresseVon(absender), ich, b);
    };
    werfen(FREMD, echt[2], '91'); // echte Antwort 2, aber von einem Fremden
    werfen(PRAEP[1], { ...echt[2], abschnitt: echt[3].abschnitt }, '92'); // Abschnitt einer anderen
    werfen(PRAEP[1], { ...echt[2], oeffnung: echt[3].oeffnung }, '93'); // Öffnung einer anderen
    werfen(PRAEP[1], { ...echt[2], k: 'd0'.repeat(32) }, '94'); // anderer Token
    werfen(PRAEP[1], { ...echt[2], b: 1 }, '95'); // andere Stelle
    werfen(PRAEP[1], { ...echt[2], mehr: 1 }, '96'); // fremdes Feld
    const s = await oeffnungenSammeln(su, STELLE_SCHL[0]);
    expect(s.neu).toEqual([]);
    expect(s.fehlen).toEqual([1, 2, 3, 4]);
    const grund = s.abgewiesen.join(' | ');
    for (const g of ['nicht von der Gelosten 2', 'Abschnitt 2 hat nicht die Form', 'Oeffnung: passt nicht', 'anderen Token oder eine andere Stelle', 'Felder']) expect(grund).toContain(g);
    expect(s.abgewiesen).toHaveLength(6);
    await expect(annehmenWegB(su, STELLE_SCHL[0])).rejects.toThrow('fehlt noch');
    expect(w.k.kette.anmeldungen).toHaveLength(0);
    // Die echten werden angenommen.
    for (const x of [1, 2, 3, 4]) werfen(LOS.includes(adresseVon(PRAEP[x - 1])) ? PRAEP[x - 1] : FREMD, echt[x], (0xa0 + x).toString(16));
    expect((await oeffnungenSammeln(su, STELLE_SCHL[0])).fehlen).toEqual([]);
    expect((await annehmenWegB(su, STELLE_SCHL[0])).urteil).toBe('eingeloest');
  });

  test('Missbrauch: Vorlage ohne Gelosten, falsche Liste, fremdes Konto, vor Bindung und Wahl', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '5d');
    const { validatoren, ...ohne } = w.vorlage;
    expect(validatoren).toHaveLength(4);
    await expect(oeffnungenAnfordern(su, STELLE_SCHL[1], JSON.stringify(ohne))).rejects.toThrow('Weg A');
    await expect(oeffnungenAnfordern(su, STELLE_SCHL[0], w.vorlageText)).rejects.toThrow('nicht dieses Konto');
    for (const val of [[LOS[0], LOS[0], LOS[2], LOS[3]], [LOS[0].toUpperCase(), LOS[1], LOS[2], LOS[3]], [], Array(17).fill(LOS[0])]) {
      await expect(oeffnungenAnfordern(su, STELLE_SCHL[1], JSON.stringify({ ...w.vorlage, validatoren: val }))).rejects.toThrow('Vorlage: Gelosten');
    }
    await expect(oeffnungenAnfordern(su, STELLE_SCHL[1], JSON.stringify({ ...w.vorlage, validatoren: LOS.slice(0, 3) }))).rejects.toThrow('v = 4');
    await expect(oeffnungenAnfordern(su, STELLE_SCHL[1], JSON.stringify({ ...w.vorlage, x: '1' + w.vorlage.x.slice(1) === w.vorlage.x ? '0' + w.vorlage.x.slice(1) : '1' + w.vorlage.x.slice(1) }))).rejects.toThrow('nicht von der Inhaberin');
    // Falsche Reihenfolge: die Gelosten antworten, aber keine Antwort passt zu ihrem Platz -- nichts gesichert, kein Einlösen.
    const falsch = JSON.stringify({ ...w.vorlage, validatoren: [LOS[1], LOS[0], LOS[2], LOS[3]] });
    w.k.kette.final = w.k.kette.hoehe;
    await oeffnungenAnfordern(su, STELLE_SCHL[1], falsch);
    await praepAntworten(w.k, [1, 2, 3, 4], ideal, w.ups); // sehen
    await oeffnungenAnfordern(su, STELLE_SCHL[1], falsch);
    await praepAntworten(w.k, [1, 2, 3, 4], ideal, w.ups); // herausgeben
    const s = await oeffnungenSammeln(su, STELLE_SCHL[1]);
    expect(s.neu.sort()).toEqual([3, 4]);
    expect(s.fehlen).toEqual([1, 2]);
    expect(s.abgewiesen.join()).toContain('nicht von der Gelosten');
    // Vor Bindung und Wahl: ein Token, der noch nicht gewählt ist.
    w.k.kette.token = { ...w.k.kette.token!, gewaehlt: false };
    await expect(oeffnungenAnfordern(stelleUmgebung(w.k, '5e'), STELLE_SCHL[1], w.vorlageText)).rejects.toThrow('erst nach Bindung und Wahl');
  });
});

// ------------------------------------------------------------ B4b-4c-2f-2c: R9-Ausweg in Weg B

describe('B4b-4c-2f-2c: eine Geloste fehlt', () => {
  test('Gutfall: Geloste 3 antwortet nie -- Blätter aus dem Paket des Ausgebers, Werte aus den Paketen der anderen, eingelöst', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '6a');
    await oeffnenLassen(w, su, STELLE_SCHL[1], [1, 2, 4]);
    const s = await oeffnungenSammeln(su, STELLE_SCHL[1]);
    expect(s.abgewiesen).toEqual([]);
    expect(s.fehlen).toEqual([3]);
    expect(s.paket).toBe(true);
    const erg = await annehmenWegB(su, STELLE_SCHL[1]);
    expect(erg).toMatchObject({ k: K, stelle_nummer: 1, vorab: 'besteht', urteil: 'eingeloest' });
  });

  test('N1 der Prüfung von #225: fehlt eine Antwort und jedes Paket für sie, heißt es „erst sammeln“, nicht „falsche Adresse“, und ohne Warten', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '6d');
    await oeffnenLassen(w, su, STELLE_SCHL[1]);
    expect((await oeffnungenSammeln(su, STELLE_SCHL[1])).fehlen).toEqual([]);
    // Die gesicherten Antworten ändern sich beim Warten nicht: gewartet wird nie.
    let gewartet = 0;
    const lauf = async () => {
      const e: unknown = await annehmenWegB({ ...su, warten: async () => void gewartet++ }, STELLE_SCHL[1]).then(() => null, (x) => x);
      expect(e).toBeInstanceOf(QuantenSFehler);
      expect(gewartet).toBe(0);
      expect(w.k.kette.anmeldungen).toHaveLength(0);
      return { art: (e as QuantenSFehler).art, meldung: (e as QuantenSFehler).message };
    };
    const antwort = async (x: number) => JSON.parse((await su.ablage!.lesen(STELLE_ANTWORT + x))!);
    const sichern = (x: number, a: unknown) => su.ablage!.schreiben(STELLE_ANTWORT + x, JSON.stringify(a), false);
    // Beschädigter Stand im Gerät: alle Antworten da, aber ein Abschnitt ohne seine Felder.
    const zwei = await antwort(2);
    await sichern(2, { ...zwei, abschnitt: {} });
    expect(await lauf()).toEqual({ art: 'antwort', meldung: 'Validator 2: kein Abschnitt, und kein anderer nannte passende Blaetter (Validator 2: Abschnitt: Felder)' });
    await sichern(2, zwei);
    // Antwort 3 fehlt, und keine andere enthält ein Paket für sie.
    await su.ablage!.loeschen(STELLE_ANTWORT + 3);
    for (const x of [1, 2, 4]) {
      const a = await antwort(x);
      expect(a.pakete['3']).toBeDefined();
      delete a.pakete['3'];
      await sichern(x, a);
    }
    expect(await lauf()).toEqual({
      art: 'reihenfolge',
      meldung: 'Oeffnung: Validator 3 gibt sie nicht: ihre Antwort fehlt noch -- erst sammeln; aus Anteilen: 0 Pakete, verlangt 1 (Validator 1: ihre Antwort enthält kein Paket für die fehlende Geloste)',
    });
  });

  test('Missbrauch: gefälschtes Paket wird nicht gesichert; ohne Paket oder mit zu wenigen Antworten kein Einlösen', async () => {
    const w = await bisVorlage(0);
    const su = stelleUmgebung(w.k, '6b');
    const ich = adresseVon(STELLE_SCHL[0]);
    // Das echte Paket des Ausgebers aus dem Kasten der Stelle nehmen und durch Fälschungen ersetzen.
    const zs = new Zusammensetzer();
    let echt: any = null;
    for (const b of w.k.kasten.filter((x) => x.an === ich)) {
      const m = zs.hinzu(oeffnen(STELLE_SCHL[0], b.inhalt, JETZT), JETZT);
      if (m && m.art === 'paket') echt = JSON.parse(ethers.toUtf8String(m.nutzlast));
    }
    expect(echt).not.toBeNull();
    for (let i = w.k.kasten.length - 1; i >= 0; i--) if (w.k.kasten[i].an === ich) w.k.kasten.splice(i, 1);
    const an = { adresse: ich, pub: pubVon(STELLE_SCHL[0]) };
    const werfen = (inhalt: unknown, saat: string) => {
      for (const b of einpacken(FREMD, an, 'paket', ethers.toUtf8Bytes(JSON.stringify(inhalt)), JETZT, drbg(saat.repeat(32)))) w.k.einwerfen(adresseVon(FREMD), ich, b);
    };
    const ab2 = echt.abschnitte[1];
    werfen({ ...echt, abschnitte: echt.abschnitte.map((a: any, i: number) => (i === 1 ? { ...a, blaetter: [a.blaetter[1], ...a.blaetter.slice(1)] } : a)) }, 'c1');
    // Blätter von 3 durch eigene ersetzt und als 3 neu unterschrieben (ein Fremder) -- Unterschrift passt nicht.
    werfen({ ...echt, abschnitte: echt.abschnitte.map((a: any, i: number) => (i === 2 ? { ...ab2, x: 3, von: a.von, bis: a.bis } : a)) }, 'c2');
    werfen({ ...echt, k: 'd0'.repeat(32) }, 'c3');
    // H2 der zweiten Nachprüfung von #226: Geloste 1 unterschreibt selbst ein
    // falsches Blatt. Form und Unterschrift stimmen, nur die Wurzel nicht.
    const falschesBlatt = (ab: any) => {
      const blaetter = [ab.blaetter[1], ...ab.blaetter.slice(1)];
      const nachricht = antwortNachricht(echt.k, ab.x, ab.von, ab.bis, hashListe(blaetter), ab.fuer_inhaberin, ab.buendel_hash, ab.buendel_sig_hash, ab.teile, ab.zaehlung, ab.basen_hash ?? '');
      return { ...ab, blaetter, sig: unterschreiben(PRAEP[0], nachricht) };
    };
    const signiertFalsch = { ...echt, abschnitte: echt.abschnitte.map((a: any, i: number) => (i === 0 ? falschesBlatt(a) : a)) };
    expect(() => quantenS.abschnittPruefen(signiertFalsch.abschnitte[0], echt.k, w.k.kette.token!.n as number, V, 1, LOS[0])).not.toThrow();
    werfen(signiertFalsch, 'c5');
    await oeffnenLassen(w, su, STELLE_SCHL[0], [1, 2, 4]);
    const s = await oeffnungenSammeln(su, STELLE_SCHL[0]);
    expect(s.paket).toBe(false);
    expect(s.fehlen).toEqual([3]);
    expect(s.abgewiesen).toContain('Paket: die Blätter ergeben nicht die Wurzel auf der Kette');
    expect(s.abgewiesen).toHaveLength(4);
    expect(s.abgewiesen.join(' | ')).toContain('Abschnitt 2 ist nicht von Validator 2 unterschrieben');
    expect(s.abgewiesen.join(' | ')).toContain('Paket: anderes K');
    expect(su.ablage!.lesen(STELLE_PAKET)).resolves.toBeNull();
    await expect(annehmenWegB(su, STELLE_SCHL[0])).rejects.toThrow('kein Paket des Ausgebers');
    expect(w.k.kette.anmeldungen).toHaveLength(0);
    // Das echte Paket (von wem auch immer) wird angenommen; dann geht es.
    werfen(echt, 'c4');
    expect((await oeffnungenSammeln(su, STELLE_SCHL[0])).paket).toBe(true);
    // Über einem guten Paket ändert das falsche nichts.
    const gut = await su.ablage!.lesen(STELLE_PAKET);
    werfen(signiertFalsch, 'c6');
    expect(await oeffnungenSammeln(su, STELLE_SCHL[0])).toMatchObject({ abgewiesen: ['Paket: die Blätter ergeben nicht die Wurzel auf der Kette'], paket: true });
    expect(await su.ablage!.lesen(STELLE_PAKET)).toBe(gut);
    expect((await annehmenWegB(su, STELLE_SCHL[0])).urteil).toBe('eingeloest');
  });

  test('H6 der zweiten Nachprüfung von #226: dasselbe Paket im Gerät wird nur einmal gehasht, jede Änderung wieder', async () => {
    const w = await bisVorlage(0);
    const su = stelleUmgebung(w.k, '6d');
    const S = STELLE_SCHL[0];
    await oeffnungenAnfordern(su, S, w.vorlageText);
    expect((await oeffnungenSammeln(su, S)).paket).toBe(true);
    const paket = (await su.ablage!.lesen(STELLE_PAKET))!;
    const wurzeln = jest.spyOn(quantenS, 'merkleWurzel');
    const sammeln = async () => {
      wurzeln.mockClear();
      const r = await oeffnungenSammeln(su, S);
      return [r.paket, wurzeln.mock.calls.length];
    };
    try {
      expect(await sammeln()).toEqual([true, 0]);
      expect(await sammeln()).toEqual([true, 0]);
      // Ein verändertes Paket gilt nie wegen des vorigen Ergebnisses als gut, auch nicht mehrmals.
      const p = JSON.parse(paket);
      p[0].blaetter[0] = p[0].blaetter[1];
      await su.ablage!.schreiben(STELLE_PAKET, JSON.stringify(p), false);
      expect(await sammeln()).toEqual([false, 1]);
      expect(await sammeln()).toEqual([false, 1]);
      await su.ablage!.loeschen(STELLE_PAKET);
      expect(await sammeln()).toEqual([false, 0]);
      await su.ablage!.schreiben(STELLE_PAKET, paket, false);
      expect(await sammeln()).toEqual([true, 0]);
      // Derselbe Text gegen eine andere Wurzel auf der Kette: neu gerechnet, nicht brauchbar.
      const token = w.k.kette.token!;
      w.k.kette.token = { ...token, wurzel: 'd0'.repeat(32) };
      expect(await sammeln()).toEqual([false, 1]);
      w.k.kette.token = token;
      // Derselbe Text bei einer Annahme mit drei statt vier Gelosten: die Form passt nicht mehr.
      const annahme = (await su.ablage!.lesen(STELLE_ANNAHME))!;
      const a = JSON.parse(annahme);
      const drei = a.validatoren.slice(0, 3);
      await su.ablage!.schreiben(STELLE_ANNAHME, JSON.stringify({ ...a, validatoren: drei, vorlage: JSON.stringify({ ...JSON.parse(a.vorlage), validatoren: drei }) }), false);
      expect(await sammeln()).toEqual([false, 0]);
      await su.ablage!.schreiben(STELLE_ANNAHME, annahme, false);
      expect(await sammeln()).toEqual([true, 0]);
    } finally {
      wurzeln.mockRestore();
    }
  });

  test('zu wenige Antworten für den Ausweg: keine Anmeldung', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '6c');
    await oeffnungenAnfordern(su, STELLE_SCHL[1], w.vorlageText);
    const s = await oeffnungenSammeln(su, STELLE_SCHL[1]);
    expect(s.fehlen).toEqual([1, 2, 3, 4]);
    expect(s.paket).toBe(true);
    await expect(annehmenWegB(su, STELLE_SCHL[1])).rejects.toThrow('zu wenige Antworten');
    expect(w.k.kette.anmeldungen).toHaveLength(0);
  });
});

// ------------------------------------------------------------ Nr. 140 Teil 2c: Arten der Fehler der Stelle in Weg B

describe('Nr. 140 Teil 2c: Arten der Fehler der Stelle in Weg B', () => {
  async function artVon(p: Promise<unknown>): Promise<{ art: string | undefined; meldung: string }> {
    try {
      await p;
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return { art: `kein QuantenSFehler: ${String(e)}`, meldung: '' };
      return { art: e.art, meldung: e.message };
    }
    return { art: 'kein Fehler', meldung: '' };
  }
  // Die Plätze der Liste erledigter Hüllen und des Zählers (in der Bibliothek nicht ausgeführt).
  const GESEHEN = 'aequitas.quantenS.stelle.wegb.gesehen';
  const NACH = 'aequitas.quantenS.stelle.wegb.nach';

  test('Gerät und Reihenfolge: ohne Ablage, vor dem Anfordern, beschädigte Annahme, Liste und Zähler', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '7a');
    const S = STELLE_SCHL[1];
    expect(await artVon(oeffnungenAnfordern({ ...su, ablage: undefined }, S, w.vorlageText))).toEqual({ art: 'geraet', meldung: 'ohne Ablage kein Weg B' });
    expect(await artVon(annehmenWegB({ ...su, ablage: undefined }, S))).toEqual({ art: 'geraet', meldung: 'ohne Ablage kein Weg B' });
    expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'reihenfolge', meldung: 'erst die Öffnungen anfordern' });
    expect(await artVon(oeffnungenSammeln(su, S))).toEqual({ art: 'reihenfolge', meldung: 'erst die Öffnungen anfordern' });
    await oeffnungenAnfordern(su, S, w.vorlageText);
    const echt = (await su.ablage!.lesen(STELLE_ANNAHME))!;
    // Missbrauch: jede Annahme, die kein Objekt mit Vorlage und Liste ist oder
    // deren Vorlage sich nicht lesen lässt, ist unlesbar -- vorher ein TypeError
    // oder ein Fehler der Vorlage ohne Art.
    const a = JSON.parse(echt);
    for (const kaputt of ['kein json', 'null', '5', '[]', '{}', JSON.stringify({ ...a, vorlage: 1 }), JSON.stringify({ ...a, validatoren: 'x' }), JSON.stringify({ ...a, validatoren: [1] }), JSON.stringify({ ...a, vorlage: 'x' })]) {
      await su.ablage!.schreiben(STELLE_ANNAHME, kaputt, false);
      // Nacheinander gestartet: ein Fehlschlag lässt keine Abweisung unbehandelt.
      for (const f of [() => annehmenWegB(su, S), () => oeffnungenSammeln(su, S), () => annahmeWegBStand(su)]) {
        expect(await artVon(f())).toEqual({ art: 'geraet', meldung: 'Annahme im Gerät unlesbar' });
      }
    }
    await su.ablage!.schreiben(STELLE_ANNAHME, JSON.stringify({ ...a, b: 0 }), false);
    expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'geraet', meldung: 'Annahme im Gerät passt nicht zur Vorlage' });
    await su.ablage!.schreiben(STELLE_ANNAHME, echt, false);
    // Beschädigte Liste erledigter Hüllen und beschädigter Zähler: abgeholt wird nichts.
    const abfragen: string[] = [];
    const f = su.fetchFn;
    const sz = { ...su, fetchFn: (async (url: string, init?: RequestInit) => (abfragen.push(String(url)), f(url, init))) as typeof fetch };
    // '""' ginge ohne die Prüfung auf eine Liste als leere Liste durch; ein
    // gültiger Schlüssel mit einem dritten Teil ohne die Prüfung der Länge
    // jedes Eintrags.
    const k = `${adresseVon(S)}|${'00'.repeat(16)}`;
    for (const kaputt of ['kein json', 'null', '5', '"x"', '""', '{}', '{"length":1}', '[["fremd",1]]', '[[1,2,3]]', JSON.stringify([[k, 1, 2]]), JSON.stringify([[k]])]) {
      await su.ablage!.schreiben(GESEHEN, kaputt, false);
      expect(await artVon(oeffnungenSammeln(sz, S))).toEqual({ art: 'geraet', meldung: 'Liste erledigter Hüllen beschädigt' });
    }
    await su.ablage!.loeschen(GESEHEN);
    await su.ablage!.schreiben(NACH, '-1', false);
    expect(await artVon(oeffnungenSammeln(sz, S))).toEqual({ art: 'geraet', meldung: 'Zähler beschädigt' });
    expect(abfragen.filter((u) => u.includes('briefkasten'))).toEqual([]);
    await su.ablage!.loeschen(NACH);
    // Ein Token, der nicht mehr auf der Kette steht: kette.
    const token = w.k.kette.token;
    w.k.kette.token = null;
    expect(await artVon(oeffnungenSammeln(su, S))).toEqual({ art: 'kette', meldung: 'der Token steht nicht (mehr) auf der Kette' });
    w.k.kette.token = token;
  });

  test('Eingabe, Kette, Prüfung und Antwort bei der Vorprüfung und beim Register', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '7b');
    const S = STELLE_SCHL[1];
    const { validatoren, ...ohne } = w.vorlage;
    expect(validatoren).toHaveLength(4);
    expect(await artVon(oeffnungenAnfordern(su, S, JSON.stringify(ohne)))).toEqual({ art: 'eingabe', meldung: 'die Vorlage nennt keine Gelosten -- ein Token aus Weg A (Validator-Dienste)' });
    expect(await artVon(oeffnungenAnfordern(su, STELLE_SCHL[0], w.vorlageText))).toEqual({ art: 'pruefung', meldung: 'die Vorlage ist für Stelle 1, das ist nicht dieses Konto' });
    expect(await artVon(oeffnungenAnfordern(su, S, JSON.stringify({ ...w.vorlage, validatoren: LOS.slice(0, 3) })))).toEqual({ art: 'pruefung', meldung: 'die Kette nennt v = 4, die Vorlage 3 Gelosten' });
    const x = '1' + w.vorlage.x.slice(1) === w.vorlage.x ? '0' + w.vorlage.x.slice(1) : '1' + w.vorlage.x.slice(1);
    expect(await artVon(oeffnungenAnfordern(su, S, JSON.stringify({ ...w.vorlage, x })))).toEqual({ art: 'pruefung', meldung: 'die Vorlage ist nicht von der Inhaberin auf der Kette unterschrieben' });
    const token = w.k.kette.token!;
    const mit = async (t: Record<string, unknown> | null) => {
      w.k.kette.token = t;
      const r = await artVon(oeffnungenAnfordern(su, S, w.vorlageText));
      w.k.kette.token = token;
      return r;
    };
    expect(await mit(null)).toEqual({ art: 'kette', meldung: 'der Token steht nicht (mehr) auf der Kette -- eingelöst, tot oder nie ausgegeben' });
    expect(await mit({ ...token, probe_art: 1 })).toEqual({ art: 'kette', meldung: 'auf der Kette kein Token mit Stichprobe v2' });
    expect(await mit({ ...token, gewaehlt: false })).toEqual({ art: 'kette', meldung: 'erst nach Bindung und Wahl der Inhaberin' });
    expect(await mit({ ...token, anmeldung: { b: 0 } })).toEqual({ art: 'kette', meldung: 'es gibt schon eine offene Anmeldung' });
    expect(await mit({ ...token, n: 1 })).toEqual({ art: 'pruefung', meldung: 'Vorlage: x passt nicht zu n auf der Kette' });
    expect(await mit({ ...token, inhaber: 'niemand' })).toEqual({ art: 'antwort', meldung: 'Stand: Inhaberin' });
    // Das Register: 404, falsche Form, eine Geloste der Vorlage fehlt darin.
    const f = su.fetchFn;
    const register = async (antwort: (echt: Response) => Promise<Response>) => {
      const sr = { ...su, fetchFn: (async (url: string, init?: RequestInit) => {
        const r = await f(url, init);
        return String(url).endsWith('/quanten-w/praeparatoren') ? antwort(r) : r;
      }) as typeof fetch };
      return artVon(oeffnungenAnfordern(sr, S, w.vorlageText));
    };
    const antwort = (status: number, o: unknown) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(o) }) as unknown as Response;
    expect(await register(async () => antwort(404, { error: 'unbekannt' }))).toEqual({ art: 'antwort', meldung: 'Register: keine Antwort' });
    // holeJson gibt auch einen anderen 2xx-Status zurück; hier gilt nur 200,
    // selbst wenn der Inhalt das echte Register ist.
    expect(await register(async (r) => antwort(201, JSON.parse(await r.text())))).toEqual({ art: 'antwort', meldung: 'Register: keine Antwort' });
    expect(await register(async () => antwort(200, { aktiv: true }))).toEqual({ art: 'antwort', meldung: 'Register: Form' });
    expect(await register(async (r) => {
      const o = JSON.parse(await r.text());
      return antwort(200, { ...o, praeparatoren: o.praeparatoren.filter((e: { konto: string }) => e.konto !== LOS[2]) });
    })).toEqual({ art: 'pruefung', meldung: `Geloste ${LOS[2]} nicht (eindeutig) im Register` });
    // Ein 503 des Registers wirft holeJson mit seiner Art (netz).
    expect((await register(async () => antwort(503, {}))).art).toBe('netz');
    // Keine dieser Prüfungen ließ eine Bitte um die Öffnung an eine Geloste durch.
    expect(w.k.kasten.filter((b) => LOS.includes(b.an))).toEqual([]);
  });

  test('beim Einlösen: gespeicherte Antworten und Paket, Ausweg ohne Paket, ohne Token, mit falschem t und mit zu wenigen Antworten', async () => {
    const w = await bisVorlage(1);
    const su = stelleUmgebung(w.k, '7c');
    const S = STELLE_SCHL[1];
    await oeffnenLassen(w, su, S, [1, 2, 4]);
    const s = await oeffnungenSammeln(su, S);
    expect(s.fehlen).toEqual([3]);
    expect(s.paket).toBe(true);
    const ohne = (o: Record<string, unknown>, feld: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== feld));
    const antwort1 = (await su.ablage!.lesen(STELLE_ANTWORT + 1))!;
    const a1 = JSON.parse(antwort1);
    // Missbrauch: jede gesicherte Antwort in anderer Form als beim Empfang ist
    // unlesbar -- vorher ging ein Objekt mit passenden x, k und b an den
    // Adapter (ohne pakete ein TypeError, sonst ein Fehler ohne Art).
    for (const kaputt of [
      'kein json', 'null', '5', '[]', '{}',
      JSON.stringify(ohne(a1, 'pakete')), JSON.stringify(ohne(a1, 'abschnitt')), JSON.stringify({ ...a1, zusatz: 1 }),
      JSON.stringify({ ...a1, pakete: null }), JSON.stringify({ ...a1, pakete: { 2: 5 } }), JSON.stringify({ ...a1, oeffnung: 5 }),
      JSON.stringify({ ...a1, abschnitt: [] }), JSON.stringify({ ...a1, b: 2 }), JSON.stringify({ ...a1, x: '1' }),
    ]) {
      await su.ablage!.schreiben(STELLE_ANTWORT + 1, kaputt, false);
      expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'geraet', meldung: 'Antwort 1 im Gerät unlesbar' });
    }
    await su.ablage!.schreiben(STELLE_ANTWORT + 1, JSON.stringify({ ...a1, x: 2 }), false);
    expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'geraet', meldung: 'Antwort 1 im Gerät passt nicht' });
    await su.ablage!.schreiben(STELLE_ANTWORT + 1, antwort1, false);
    const paket = (await su.ablage!.lesen(STELLE_PAKET))!;
    const p = JSON.parse(paket) as Record<string, unknown>[];
    expect(p).toHaveLength(4);
    const ersterAnders = (ab: unknown) => JSON.stringify(p.map((x, i) => (i === 0 ? ab : x)));
    // Missbrauch: jedes gesicherte Paket, das keine Liste mit einem Abschnitt je
    // Geloste ist, jeder mit einer Liste von Blättern (64 Hex-Zeichen), ist unlesbar.
    for (const kaputt of [
      'kein json', 'null', '5', '"x"', '{}', '[]', '[null]',
      JSON.stringify(p.slice(1)), JSON.stringify([...p, p[0]]),
      ersterAnders(null), ersterAnders([p[0]]), ersterAnders(ohne(p[0], 'blaetter')), ersterAnders({ ...p[0], blaetter: 5 }), ersterAnders({ ...p[0], blaetter: [1] }), ersterAnders({ ...p[0], blaetter: ['zz'] }),
    ]) {
      await su.ablage!.schreiben(STELLE_PAKET, kaputt, false);
      expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'geraet', meldung: 'Paket im Gerät unlesbar' });
    }
    // H2 der Prüfung von #226: ein Paket mit richtiger Form, dessen Blätter
    // nicht mehr die Wurzel ergeben -- vorher hieß es nur „erst sammeln“.
    const bl = p[0].blaetter as string[];
    for (const blaetter of [[bl[1], bl[0], ...bl.slice(2)], bl.slice(1)]) {
      await su.ablage!.schreiben(STELLE_PAKET, ersterAnders({ ...p[0], blaetter }), false);
      expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'geraet', meldung: 'Paket im Gerät beschädigt: die Blätter ergeben nicht die Wurzel auf der Kette -- die Öffnung der Gelosten 3 sammeln' });
    }
    // H1 der Nachprüfung von #226: ein neues Paket des Ausgebers ersetzt ein
    // beschädigtes oder unlesbares im Gerät -- vorher blieb das alte liegen --,
    // aber nie eines, das passt.
    for (const da of ['kein json', ersterAnders({ ...p[0], blaetter: bl.slice(1) }), JSON.stringify(p.map((x) => ({ ...x, blaetter: [] })))]) {
      await su.ablage!.schreiben(STELLE_PAKET, da, false);
      expect((await oeffnungenSammeln(su, S)).paket).toBe(false);
      await paketSenden(w.ua, wallet(AUSGEBER));
      expect(await oeffnungenSammeln(su, S)).toMatchObject({ fehlen: [3], abgewiesen: [], paket: true });
      expect(await su.ablage!.lesen(STELLE_PAKET)).toBe(paket);
    }
    const passt = JSON.stringify(p, null, 1);
    await su.ablage!.schreiben(STELLE_PAKET, passt, false);
    await paketSenden(w.ua, wallet(AUSGEBER));
    expect(await oeffnungenSammeln(su, S)).toMatchObject({ abgewiesen: [], paket: true });
    expect(await su.ablage!.lesen(STELLE_PAKET)).toBe(passt);
    await su.ablage!.loeschen(STELLE_PAKET);
    expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'reihenfolge', meldung: 'die Öffnung der Gelosten 3 fehlt noch, und es gibt kein Paket des Ausgebers -- erst sammeln' });
    await su.ablage!.schreiben(STELLE_PAKET, paket, false);
    const token = w.k.kette.token!;
    w.k.kette.token = null;
    expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'kette', meldung: 'der Token steht nicht (mehr) auf der Kette' });
    // Missbrauch: eine Schwelle, die keine ganze Zahl von 1 bis v ist (v = 4).
    // Vorher ging 0, -1 oder 2.5 an annehmenAlsStelle (Fehler ohne Art), und 5
    // hieß „zu wenige Antworten“: warten auf eine Antwort, die nie reicht.
    for (const t of ['2', null, 0, -1, 2.5, 5]) {
      w.k.kette.token = { ...token, t };
      expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'antwort', meldung: 'Stand: t' });
    }
    // Ein beendeter Token steht nur noch als {k, tot, urteil} auf der Kette.
    w.k.kette.token = { k: token.k, tot: true, urteil: 'eingeloest' } as unknown as typeof token;
    expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'kette', meldung: 'der Token ist bereits eingeloest -- diese Vorlage gilt nicht mehr' });
    for (const wurzel of [undefined, 'zz', 5]) {
      w.k.kette.token = { ...token, wurzel } as unknown as typeof token;
      expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'antwort', meldung: 'Stand: Wurzel' });
    }
    w.k.kette.token = { ...token, t: 4 };
    expect(await artVon(annehmenWegB(su, S))).toEqual({ art: 'reihenfolge', meldung: 'zu wenige Antworten für den Ausweg: 3, verlangt 4' });
    expect(w.k.kette.anmeldungen).toHaveLength(0);
    // Mit dem echten Stand geht es weiter wie bisher.
    w.k.kette.token = token;
    expect((await annehmenWegB(su, S)).urteil).toBe('eingeloest');
  });
});
