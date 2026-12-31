// Nachgebauter Dienst der Validatoren und nachgebaute Kette fuer Token fuer Zahlungen
// (probe_art 3), fuer die Tests des Vorrats (quantenSZahlBestand) und des Bezahlens. Der Dienst prueft wie der
// Knoten: Unterschriften, K aus der Wallet, Basen oeffnen, derselbe Auftrag bringt
// dieselben Werte, ein anderer zu demselben K wird abgewiesen.
import { ethers } from 'ethers';
import { abschnitt, adresseVon, antwortNachricht, basenHash, hashListe, merkleWurzel, pubVon, unterschreiben, unterschriftVon } from '../../quantenS';
import { WalletGesperrt } from '../../quantenSAutomatik';
import { sAusgabeNachricht } from '../../quantenSAusgeberRunde';
import { vormerkNachricht, type AusgabeWege } from '../../quantenSDienstAusgabe';
import type { Speicher, Umgebung } from '../../quantenSInhaberin';
import { auftragNachricht, basenOeffnen } from '../../quantenSPraepAuftrag';
import { drbg } from '../../quantenSPraepTresor';
import { fuerInhaberin, sAuftragNachricht, type Antwort } from '../../quantenSPraeparieren';
import { pruefsumme } from '../../quantenSStelle';
import { messungUrteil, vorlageBinden, vorlageNachricht, zahlungK } from '../../quantenSVorlage';
import { zahlBestaetigungNachricht, type ZahlRahmen } from '../../quantenSZahlAusgabe';
import type { TokenWunsch } from '../../quantenSZahlBestand';

export const API = 'https://knoten.test/api';
export const JETZT = 1_900_000_000;
export const WALLET = '99'.repeat(32);
export const VAL = ['61', '62', '63', '64'].map((b) => b.repeat(32));
export const DECKUNG = 3_000_000;
const LAUFZEIT = 90 * 86400;

export type Merkspeicher = Speicher & { daten: Map<string, string> };

export interface ZahlWelt {
  u: Umgebung & { speicher: Merkspeicher; ablage: Merkspeicher };
  w: AusgabeWege;
  f: TokenWunsch;
  zeit: number;
  /** ab hier gibt die Kette solche Token aus; null = kein Stichtag */
  zahlungAb: number | null;
  /** Validatoren, die schon gemessen haben */
  gemessen: (x: number) => boolean;
  /** so viele Prozent der Ergebnisse sind falsch */
  fehlerProzent: number;
  guthaben: number;
  mensch: boolean;
  frei: boolean;
  gesperrt: boolean;
  schluessel: string;
  knotenUhr: number;
  /** So viele Sekunden liegt der neueste Block des Knotens hinter seiner Uhr */
  rueckstand: number;
  kette: Map<string, Record<string, any>>;
  ausgaben: Record<string, any>[];
  messungen: number;
  anfragen: string[];
  /** faengt Anfrage nr ab: davor (Netz weg), danach (Antwort verloren) oder aendert die Antwort */
  stoeren: (nr: number, url: string) => 'davor' | 'danach' | ((o: any) => unknown) | null;
  /** So lange nach der Vorlage nennen die Validatoren sie endgueltig (Sekunden) */
  endgueltigNach: number;
  /** Validatoren, deren Dienst zu einer Zahlung nicht antwortet */
  weg: (x: number) => boolean;
  /** Umlaufabgabe: So viel weniger ist jeder Token wert */
  abgabe: number;
  /** Mikro-AEQ, die eine Zahlung je Adresse gebucht hat */
  gebucht: Record<string, number>;
  /** wer y und x wann bekommen hat (Nummer der Anfrage) */
  offengelegt: number[];
  vorlagen: Record<string, any>[];
  /** Antwort der Kette auf eine gueltige Ausgabe oder Vorlage; ab 300 ohne Wirkung */
  annahme: number;
  /** der wievielte Schreibvorgang (beide Speicher) wirft; danach: der Wert steht dann schon */
  schreibfehler: number;
  schreibenDanach: boolean;
  schreibzahl: number;
  loeschfehler: number;
  loeschzahl: number;
}

export function zahlWelt(v = 4): ZahlWelt {
  const w = {
    zeit: JETZT, zahlungAb: JETZT - 10, gemessen: () => true, fehlerProzent: 0, guthaben: 50_000_000, mensch: true, frei: true, gesperrt: false, schluessel: WALLET, knotenUhr: 0, rueckstand: 0,
    kette: new Map(), ausgaben: [], messungen: 0, anfragen: [], stoeren: () => null, annahme: 200, schreibfehler: 0, schreibenDanach: false, schreibzahl: 0, loeschfehler: 0, loeschzahl: 0,
    endgueltigNach: 0, weg: () => false, abgabe: 0, gebucht: {}, offengelegt: [], vorlagen: [],
  } as unknown as ZahlWelt;
  const speicher = (): Merkspeicher => {
    const daten = new Map<string, string>();
    return {
      daten,
      lesen: async (k) => daten.get(k) ?? null,
      schreiben: async (k, x) => {
        const ende = ++w.schreibzahl === w.schreibfehler;
        if (!ende || w.schreibenDanach) daten.set(k, x);
        if (ende) throw new Error('App beendet');
      },
      loeschen: async (k) => {
        if (++w.loeschzahl === w.loeschfehler) throw new Error('App beendet');
        daten.delete(k);
      },
    };
  };
  const eintraege = new Map<string, { auftrag: string; q: any; antwort: Antwort; werte: bigint[]; offen?: any }>();
  /** eingereichte Zahlungen: K und ob sie zu spaet kommen */
  const eingereicht = new Map<string, boolean>();
  const buchen = (K: string) => {
    const [zuSpaet, t] = [eingereicht.get(K), w.kette.get(K)];
    eingereicht.delete(K);
    if (zuSpaet === undefined || !t?.vorlage) return;
    const v = t.vorlage;
    const wert = t.deckung - w.abgabe;
    const an = (a: string, m: number) => { w.gebucht[a] = (w.gebucht[a] ?? 0) + m; };
    an(zuSpaet ? t.inhaber : v.an, zuSpaet ? wert : v.betrag);
    if (!zuSpaet && wert > v.betrag) an(v.wechsel, wert - v.betrag);
    w.kette.set(K, { k: K, tot: true, urteil: zuSpaet ? 'zurueck' : 'eingeloest' });
  };
  const nein = (error: string) => ({ status: 409, o: { error: `rejected: ${error}` } });

  const dienst = (i: number, weg: string, q: any): { status: number; o: unknown } => {
    const ich = VAL[i];
    if (weg === 'schluessel') return { status: 200, o: { validator: adresseVon(ich), schluessel: pubVon(ich) } };
    if (weg === 'vormerken') {
      if (q.basen !== '' || q.inhaberin !== q.praeger || q.x !== i + 1) return nein('Form');
      if (!unterschriftVon(vormerkNachricht(q.praeger, q.n, q.x, q.validatoren, q.basen_verschluesselt, q.inhaberin, q.zeit), q.praeger_sig, q.praeger)) return nein('Unterschrift');
      if (Math.abs(q.zeit - w.zeit) > 600) return nein('Zeit');
      basenOeffnen(ich, q.basen_verschluesselt, q.n, q.validatoren, q.x, q.inhaberin);
      return { status: 200, o: { validator: adresseVon(ich), x: q.x, status: w.gemessen(q.x) ? 'gemessen' : 'wartet' } };
    }
    const id = `${q.k}|${i}`;
    const e = eintraege.get(id);
    if (weg === 'abschnitt') {
      const m = auftragNachricht(q);
      if (!unterschriftVon(m, q.praeger_sig, q.praeger) || q.probe_art !== 3 || q.stellen.length !== 0 || q.stellen_schluessel.length !== 0 || q.inhaberin !== q.praeger || q.k !== zahlungK(q.praeger, q.k_zufall)) return nein('Auftrag');
      if (q.zeit < w.zeit - 3600) return nein('Zeit');
      if (e) return e.auftrag === m ? { status: 200, o: e.antwort } : nein('schon ein anderer Auftrag fuer dieses K');
      const y = [...basenOeffnen(ich, q.basen_verschluesselt, q.n, q.validatoren, q.x, q.inhaberin)].map(Number);
      w.messungen++;
      const z = drbg(ethers.sha256(ethers.toUtf8Bytes(id)).slice(2));
      const [uu, t] = [Array.from(z(y.length), (b) => b & 1), Array.from(z(y.length), (b) => b & 1)];
      const zaehlung: [number, number] = [0, 0];
      const x = y.map((b, j) => {
        if (uu[j] !== b) return (j * 7) % 2;
        const falsch = zaehlung[0]++ % 100 < w.fehlerProzent;
        if (falsch) zaehlung[1]++;
        return falsch ? 1 - t[j] : t[j];
      });
      const { von, bis } = abschnitt(q.n, q.validatoren.length, q.x)!;
      const werte = uu.map((b, j) => (BigInt(1000 + j) << 3n) | BigInt(b | (t[j] << 1)));
      const buendel = VAL.slice(0, v).map((_, j) => (j === i ? '' : `04${i}${j}`));
      const a: Omit<Antwort, 'validator' | 'sig'> = {
        k: q.k, x: q.x, von, bis, blaetter: werte.map((wert, j) => pruefsumme(q.k, von + j, wert)),
        fuer_inhaberin: fuerInhaberin({ adresse: q.inhaberin, pub: q.inhaberin_schluessel }, q.k, von, bis, x, z),
        buendel, buendel_sig: buendel.map((b) => (b === '' ? '' : unterschreiben(ich, b))), zaehlung: [zaehlung], basen_hash: basenHash(q.basen_verschluesselt),
      };
      const nachricht = antwortNachricht(a.k, a.x, von, bis, hashListe(a.blaetter), a.fuer_inhaberin, hashListe(a.buendel), hashListe(a.buendel_sig), null, a.zaehlung!, a.basen_hash);
      const antwort: Antwort = { ...a, validator: adresseVon(ich), sig: unterschreiben(ich, nachricht) };
      eintraege.set(id, { auftrag: m, q, antwort, werte });
      return { status: 200, o: antwort };
    }
    if (weg === 'bestaetigen') {
      if (!e) return nein('kein Abschnitt zu diesem K');
      if (!unterschriftVon(sAuftragNachricht(q.praeger, q.k, q.n, q.t, q.tol, q.x, q.wurzel, q.validatoren, q.proben, q.zeit, hashListe(q.buendel)), q.praeger_sig, q.praeger)) return nein('Unterschrift');
      if (q.proben.length !== 0 || q.zeit !== e.q.zeit || merkleWurzel(q.blaetter) !== q.wurzel || q.blaetter.slice(e.antwort.von, e.antwort.bis).join() !== e.antwort.blaetter.join()) return nein('Blaetter');
      return { status: 200, o: { validator: adresseVon(ich), anker: '', bestaetigung: unterschreiben(ich, zahlBestaetigungNachricht(rahmen(e.q), q.wurzel, q.x)) } };
    }
    throw new Error(`Dienst ${weg}`);
  };
  /** GET und POST /validator/zahlung: Stand der Vorlage. Mit der Offenlegung reicht der Dienst die Zahlung ein; gebucht ist sie, wenn das naechste Mal jemand die Kette fragt. */
  const zahlung = (i: number, K: string, o: any): { status: number; o: unknown } => {
    if (w.weg(i + 1)) throw new Error('Netz');
    const t = w.kette.get(K);
    const e = eintraege.get(`${K}|${i}`);
    if (!t?.vorlage || !e) return nein('keine Vorlage');
    const v = t.vorlage;
    const endgueltig = w.zeit >= v.zeit + w.endgueltigNach;
    if (o) {
      if (!endgueltig) return nein('die Vorlage ist noch nicht endgueltig');
      w.offengelegt.push(w.anfragen.length);
      if (vorlageBinden({ k: K, ...v }, o) !== v.bindung) return nein('Bindung');
      e.offen = o;
    }
    let durchgefallen = false;
    if (e.offen && endgueltig) {
      const werte = VAL.flatMap((_, j) => eintraege.get(`${K}|${j}`)?.werte ?? []).map((x) => x.toString(16).padStart(32, '0')).join('');
      const urteil = messungUrteil(K, t.wurzel, t.tol, e.offen, werte);
      if (urteil === 'wurzel') throw new Error('die Werte passen nicht zur Wurzel');
      durchgefallen = urteil === 'durchgefallen';
      if (!durchgefallen) eingereicht.set(K, w.zeit > v.zeit + 1800);
    }
    return { status: 200, o: { k: K, validator: adresseVon(VAL[i]), vorlage: v.bindung, endgueltig, offengelegt: e.offen !== undefined, durchgefallen } };
  };
  const rahmen = (q: any): ZahlRahmen => ({ ...q, kZufall: q.k_zufall, ausgeber: q.praeger, deckung: DECKUNG, basen: [] });

  const kette = (url: string, koerper: any): { status: number; o: unknown } => {
    if (url === `${API}/status`) return { status: 200, o: { quanten_w: w.zahlungAb === null ? {} : { zahlung_ab: w.zahlungAb } } };
    if (url === `${API}/health/combined`) return { status: 200, o: { chain: { neuester_block_zeit: w.zeit + w.knotenUhr - w.rueckstand } } };
    if (url === `${API}/quanten-w/stand`) return { status: 200, o: { token_s: w.frei ? w.kette.size : 2048, token_max: 2048, stand: w.zeit + w.knotenUhr } };
    const note = url.match(/\/note\?k=([0-9a-f]{64})$/);
    if (note) {
      buchen(note[1]);
      const t = w.kette.get(note[1]);
      return t ? { status: 200, o: t.tot ? t : { ...t, wert_mikro: t.deckung - w.abgabe } } : { status: 404, o: {} };
    }
    if (url === `${API}/quanten-w/s_vorlegen`) {
      const { k, an, betrag, wechsel, bindung, wallet_sig, ...mehr } = koerper.quanten_w;
      const t = w.kette.get(k);
      const v = { k, an, betrag, wechsel, beginn: koerper.zeit };
      if (koerper.wallet !== '' || Object.keys(mehr).length > 0 || !t || t.tot) return nein('quanten_w_unbekannt');
      if (t.vorlage) return nein('quanten_s_vorlage');
      if (!unterschriftVon(vorlageNachricht(v, bindung), wallet_sig, t.inhaber) || betrag > t.deckung - w.abgabe || v.beginn > w.zeit + 300 || w.zeit > v.beginn + 3600) return nein('Vorlage');
      if (w.annahme >= 300) return { status: w.annahme, o: { error: 'abgelehnt' } };
      w.vorlagen.push(koerper);
      w.kette.set(k, { ...t, vorlage: { an, betrag, wechsel, beginn: v.beginn, bindung, zeit: w.zeit } });
      return { status: 200, o: { ok: true } };
    }
    if (url === `${API}/quanten-w/s_ausgeben`) {
      const q = koerper.quanten_w;
      const m = sAusgabeNachricht(koerper.wallet, q.k, q.n, q.t, q.wurzel, q.validatoren, [], [], q.inhaber, q.deckung, koerper.zeit, q.tol, 3);
      if (!unterschriftVon(m, q.wallet_sig, koerper.wallet) || q.k !== zahlungK(koerper.wallet, q.k_zufall) || koerper.zeit < w.zeit - 3600) return nein('Ausgabe');
      const r = rahmen({ ...q, praeger: koerper.wallet, zeit: koerper.zeit });
      if (!q.bestaetigungen.every((s: string, i: number) => unterschriftVon(zahlBestaetigungNachricht(r, q.wurzel, i + 1), s, q.validatoren[i]))) return nein('Bestaetigung');
      if (w.annahme >= 300) return { status: w.annahme, o: { error: 'abgelehnt' } };
      if (w.kette.has(q.k)) return nein('quanten_w_doppelt');
      w.ausgaben.push(koerper);
      w.kette.set(q.k, { k: q.k, art: 's', n: q.n, t: q.t, v: q.validatoren.length, tol: q.tol, inhaber: q.inhaber, probe_art: 3, wurzel: q.wurzel, deckung: q.deckung, laeuft_ab: koerper.zeit + LAUFZEIT });
      return { status: 200, o: { ok: true } };
    }
    throw new Error(`Kette ${url}`);
  };

  const fetchFn = (async (url: string, init?: RequestInit) => {
    w.anfragen.push(url);
    const st = w.stoeren(w.anfragen.length, url);
    if (st === 'davor') throw new Error('Netz');
    const koerper = init?.body ? JSON.parse(init.body as string) : null;
    const val = url.match(/^https:\/\/v(\d)\.test\/api\/quanten-w\/validator\/([a-z]+)$/);
    const zahl = url.match(/^https:\/\/v(\d)\.test\/api\/quanten-w\/validator\/zahlung(?:\?k=([0-9a-f]{64}))?$/);
    const a = zahl ? zahlung(Number(zahl[1]) - 1, zahl[2] ?? koerper.k, koerper) : val ? dienst(Number(val[1]) - 1, val[2], koerper) : kette(url, koerper);
    if (st === 'danach') throw new Error('Netz');
    const o = typeof st === 'function' ? st(JSON.parse(JSON.stringify(a.o))) : a.o;
    return { ok: a.status === 200, status: a.status, text: async () => JSON.stringify(o) } as unknown as Response;
  }) as unknown as typeof fetch;
  w.u = { fetchFn, speicher: speicher(), ablage: speicher(), zufall: drbg('1b'.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => w.zeit * 1000 };
  w.w = {
    wallet: {
      entsperren: async () => {
        if (w.gesperrt) throw new WalletGesperrt();
        return { privateKey: '0x' + w.schluessel };
      },
    },
    kontostand: async () => w.guthaben,
    istMensch: async () => w.mensch,
  };
  w.f = { deckung: DECKUNG, validatoren: VAL.slice(0, v).map((s, i) => ({ adresse: adresseVon(s), api: `https://v${i + 1}.test/api` })) };
  return w;
}
