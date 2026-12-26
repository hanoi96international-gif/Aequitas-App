/**
 * lib/quantenSEmpfang.ts: Was im Eingang liegt, wird von allein eingeloest. Zwei
 * Geraete an derselben nachgebauten Kette (hilfe/zahlungsWelt.ts): Das eine
 * bezahlt, das andere empfaengt. Unterschriften, Blaetter, Oeffnungen und die
 * Rechnung sind echt.
 */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
import { ethers } from 'ethers';
import { QuantenSFehler, adresseVon, unterschreiben, vorlageText } from '../quantenS';
import { WalletGesperrt } from '../quantenSAutomatik';
import { EINGANG, eingangLesen, vorlageAufnehmen } from '../quantenSEingang';
import {
  ANNAHMEN_JE_RUNDE, EMPFANG, EMPFANG_MAX, EMPFANG_REIHE, FREMD_BIS, NOCHMAL_AB, UNBEKANNT_BIS, VERFOLGT_JE_RUNDE, empfangLesen, empfangRunde, type Empfang, type EmpfangErgebnis, type EmpfangWege,
} from '../quantenSEmpfang';
import { oeffnen, type Nachricht } from '../quantenSHuelle';
import type { Umgebung } from '../quantenSInhaberin';
import { drbg } from '../quantenSPraepTresor';
import { annehmenAlsStelle, nachweiseGesichert } from '../quantenSStelle';
import { ENDE_PRUEFEN } from '../quantenSZahlung';
import { API, AUSGEBER, DECKUNG, JETZT, VAL, stelle, type Merkspeicher } from './hilfe/dienstWelt';
import { AN, EMPFAENGERIN, bisZugestellt, token, urteilen, zahlungsWelt, type ZWelt } from './hilfe/zahlungsWelt';

const ICH = AN.adresse;
const ZAHLT = adresseVon(AUSGEBER);
const FREMD = stelle('77').adresse;
/** offene Anmeldung der anderen Stelle */
const FREMDE = { b: 1, stelle: ZAHLT, x: '0' };

interface Geraet {
  u: Umgebung & { ablage: Merkspeicher };
  wege: EmpfangWege;
  zeit: number;
  gesperrt: boolean;
  schluessel: string;
  entsperrt: number;
  anfragen: string[];
  /** wirft bei der Anfrage Nr. n davor oder danach */
  netz: (nr: number, url: string) => 'davor' | 'danach' | null;
  schreibfehler: number;
  schreibenDanach: boolean;
  schreibzahl: number;
}

/** Das Geraet der empfangenden Person an der Kette der zahlenden; die Uhr geht mit der Kette. */
function geraet(w: ZWelt, fetchFn: typeof fetch = w.u.fetchFn): Geraet {
  const daten = new Map<string, string>();
  const g = { zeit: 0, gesperrt: false, schluessel: EMPFAENGERIN, entsperrt: 0, anfragen: [], netz: () => null, schreibfehler: 0, schreibenDanach: false, schreibzahl: 0 } as unknown as Geraet;
  const ablage: Merkspeicher = {
    daten,
    lesen: async (k) => daten.get(k) ?? null,
    schreiben: async (k, x) => {
      const ende = ++g.schreibzahl === g.schreibfehler;
      if (!ende || g.schreibenDanach) daten.set(k, x);
      if (ende) throw new Error('App beendet');
    },
    loeschen: async (k) => void daten.delete(k),
  };
  const f = (async (url: string, init?: RequestInit) => {
    g.anfragen.push(url);
    const st = g.netz(g.anfragen.length, url);
    if (st === 'davor') throw new Error('Netz');
    const a = await fetchFn(url, init);
    if (st === 'danach') throw new Error('Netz');
    return a;
  }) as unknown as typeof fetch;
  g.u = { fetchFn: f, speicher: { ...ablage }, ablage, zufall: drbg('2b'.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => (w.zeit + g.zeit) * 1000 };
  g.wege = {
    wallet: { entsperren: async () => {
      g.entsperrt++;
      if (g.gesperrt) throw new WalletGesperrt();
      return { privateKey: '0x' + g.schluessel };
    } },
    validatoren: async () => w.f.validatoren,
  };
  return g;
}

const brief = (text: string, von = ZAHLT): Nachricht => ({ art: 'vorlage', von, nutzlast: ethers.toUtf8Bytes(text) }) as unknown as Nachricht;
const legen = (g: Geraet, text: string, von = ZAHLT, an = ICH) => vorlageAufnehmen(g.u, an, brief(text, von));
/** Die Vorlage aus dem letzten Brief der zahlenden Person. */
const zugestellt = (w: ZWelt): string => ethers.toUtf8String(oeffnen(EMPFAENGERIN, w.briefe.at(-1)!.inhalt, w.zeit).stueck);
const runde = (g: Geraet) => empfangRunde(g.u, g.wege);
const eingang = async (g: Geraet) => (await eingangLesen(g.u.ablage)).length;
const liste = async (g: Geraet) => (await empfangLesen(g.u.ablage)).map((e) => e.stand);
const erster = async (g: Geraet) => (await empfangLesen(g.u.ablage))[0];
/** Das Ergebnis steht erst vorlaeufig da und gilt erst, wenn eine Runde es nach `frist` Sekunden noch einmal sieht. */
async function gilt(g: Geraet, wie: EmpfangErgebnis, frist = ENDE_PRUEFEN): Promise<void> {
  const lag = await eingang(g);
  for (const pause of [0, frist - 1]) {
    g.zeit += pause;
    expect((await runde(g)).fertig).toEqual([]);
    expect(await erster(g)).toMatchObject({ stand: 'laeuft', vorlaeufig: { stand: wie } });
    expect(await eingang(g)).toBe(lag);
  }
  g.zeit += 1;
  expect((await runde(g)).fertig.map((e) => e.stand)).toEqual([wie]);
  expect([(await erster(g)).vorlaeufig, await eingang(g)]).toEqual([undefined, 0]);
}

/** bezahlt und zugestellt; die Vorlage liegt im Eingang der empfangenden Person */
async function bezahlt(vorher: (w: ZWelt) => void = () => {}): Promise<{ w: ZWelt; g: Geraet; text: string; k: string }> {
  const w = zahlungsWelt();
  vorher(w);
  await bisZugestellt(w);
  const g = geraet(w);
  const text = zugestellt(w);
  await legen(g, text);
  return { w, g, text, k: token(w).k };
}

describe('Ablauf', () => {
  test('Vorlage im Eingang: pruefen, anmelden, Urteil abwarten, erhalten; dann ist der Eingang leer', async () => {
    const { w, g, k } = await bezahlt();
    expect(await runde(g)).toEqual({ fertig: [], offen: [{ k, von: ZAHLT }] });
    expect(w.angemeldet).toHaveLength(1);
    expect(await empfangLesen(g.u.ablage)).toEqual([{ k, an: ICH, b: 0, von: ZAHLT, deckung: DECKUNG, stand: 'laeuft', versuche: 1, fehl: 0, gesendet: true, gesehen: false, zeit: JETZT }]);
    expect(await nachweiseGesichert(g.u)).toEqual([k]);
    // Das Urteil steht aus: nichts Neues, keine zweite Anmeldung.
    expect((await runde(g)).fertig).toEqual([]);
    expect([w.angemeldet.length, await eingang(g)]).toEqual([1, 1]);
    urteilen(w);
    g.zeit = 60;
    expect(await runde(g)).toEqual({ fertig: [], offen: [{ k, von: ZAHLT }] });
    expect(await erster(g)).toMatchObject({ stand: 'laeuft', vorlaeufig: { stand: 'erhalten', seit: JETZT + 60 } });
    expect(await nachweiseGesichert(g.u)).toEqual([k]);
    g.zeit += ENDE_PRUEFEN;
    const r = await runde(g);
    expect(r).toEqual({ fertig: [{ k, an: ICH, b: 0, von: ZAHLT, deckung: DECKUNG, stand: 'erhalten', versuche: 1, fehl: 0, gesendet: true, gesehen: true, zeit: JETZT + 60 + ENDE_PRUEFEN }], offen: [] });
    expect([await eingang(g), await liste(g), await nachweiseGesichert(g.u)]).toEqual([0, ['erhalten'], []]);
    const vorher = g.anfragen.length;
    expect([await runde(g), g.anfragen.length]).toEqual([{ fertig: [], offen: [] }, vorher]);
  });

  test('Nichts im Eingang: weder Netz noch Wallet', async () => {
    const g = geraet(zahlungsWelt());
    g.gesperrt = true;
    expect(await runde(g)).toEqual({ fertig: [], offen: [] });
    expect([g.entsperrt, g.anfragen.length]).toEqual([0, 0]);
  });

  test('Die Wallet ist gesperrt: Es passiert nichts, die Vorlage bleibt', async () => {
    const { w, g } = await bezahlt();
    g.gesperrt = true;
    await expect(runde(g)).rejects.toThrow(WalletGesperrt);
    expect([g.anfragen.length, w.angemeldet.length, await eingang(g)]).toEqual([0, 0, 1]);
  });

  test('Die Oeffnung darf noch nicht heraus: warten, kein Grund, naechste Runde weiter', async () => {
    const { w, g, k } = await bezahlt();
    token(w).gewaehlt = false;
    const vorher = g.u.fetchFn;
    // Die Kette nennt die Wahl schon, der Validator sieht sie noch nicht als endgueltig.
    g.u.fetchFn = (async (url: string, init?: RequestInit) => {
      const a = await vorher(url, init);
      return url.includes('/note?k=') ? ({ ok: true, status: 200, text: async () => JSON.stringify({ ...JSON.parse(await a.text()), gewaehlt: true }) } as Response) : a;
    }) as typeof fetch;
    expect(await runde(g)).toEqual({ fertig: [], offen: [{ k, von: ZAHLT }] });
    expect([w.angemeldet.length, await liste(g)]).toEqual([0, []]);
    token(w).gewaehlt = true;
    await runde(g);
    expect(w.angemeldet).toHaveLength(1);
  });

  test('Zwei Runden zugleich melden einmal an', async () => {
    const { w, g } = await bezahlt();
    const beide = await Promise.all([runde(g), runde(g)]);
    expect([w.angemeldet.length, beide.map((r) => r.offen[0].grund)]).toEqual([1, [undefined, undefined]]);
  });

  test('Von Hand angemeldet: Die Runde sieht die Anmeldung und nennt am Ende das Ergebnis', async () => {
    const { w, g, text } = await bezahlt();
    let fertig = false;
    const u = { ...g.u, warten: async () => { if (!fertig) throw new Error('Seite verlassen'); fertig = true; } };
    await expect(annehmenAlsStelle(u, EMPFAENGERIN, text, w.f.validatoren)).rejects.toThrow('Seite verlassen');
    expect(w.angemeldet).toHaveLength(1);
    await runde(g);
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ stand: 'laeuft', versuche: 1, gesendet: false, gesehen: true, deckung: DECKUNG });
    urteilen(w);
    await gilt(g, 'erhalten');
  });
});

describe('Nichts anmelden, was nicht besteht', () => {
  test('Besteht der Token nicht: nie anmelden, einmal melden, die naechste gleiche Vorlage geht erst einmal ohne Pruefung weg', async () => {
    const { w, g, text, k } = await bezahlt((x) => { x.kaputt = true; x.verschwiegen = true; });
    await gilt(g, 'abgewiesen');
    expect([w.angemeldet.length, await erster(g)]).toEqual([0, expect.objectContaining({ k, stand: 'abgewiesen', versuche: 0 })]);
    await legen(g, text);
    const vorher = g.anfragen.length;
    g.zeit += NOCHMAL_AB;
    expect(await runde(g)).toEqual({ fertig: [], offen: [] });
    expect([g.anfragen.length - vorher, w.angemeldet.length, await eingang(g), await liste(g)]).toEqual([0, 0, 0, ['abgewiesen']]);
  });

  test('Die Kette weist die eigene Anmeldung ab: kein zweiter Versuch', async () => {
    const { w, g, text } = await bezahlt();
    await runde(g);
    await runde(g); // sieht sie auf der Kette
    w.besteht = () => false;
    urteilen(w);
    await gilt(g, 'abgewiesen');
    expect([w.angemeldet.length, token(w).fehl]).toEqual([1, 1]);
    // Auch wenn dieselbe Vorlage spaeter noch einmal kommt: Der Fehlversuch steht auf der Kette.
    g.zeit += NOCHMAL_AB + 1;
    await legen(g, text);
    expect(await runde(g)).toEqual({ fertig: [], offen: [] });
    expect([w.angemeldet.length, await eingang(g), await liste(g)]).toEqual([1, 0, ['abgewiesen']]);
  });

  test('N1: Faellt das Urteil jedes Mal zwischen zwei Runden, meldet es nach einem Fehlversuch hoechstens einmal neu an', async () => {
    const { w, g } = await bezahlt();
    w.besteht = () => false;
    for (const n of [1, 2]) {
      await runde(g);
      expect([w.angemeldet.length, await erster(g)]).toEqual([n, expect.objectContaining({ versuche: n, fehl: n - 1, gesehen: false })]);
      urteilen(w);
    }
    await gilt(g, 'abgewiesen');
    expect([w.angemeldet.length, token(w).fehl, token(w).tot]).toEqual([2, 2, undefined]);
  });

  test('Ein Fehlversuch der anderen Stelle davor oder dazwischen haelt nicht auf', async () => {
    const { w, g } = await bezahlt();
    token(w).fehl = 1;
    // Anmelden scheitert: Ein anderer war schneller.
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'davor' : null);
    expect((await runde(g)).offen[0].grund).toBeDefined();
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ stand: 'laeuft', versuche: 1, fehl: 1, gesendet: false });
    token(w).fehl = 2;
    g.netz = () => null;
    await runde(g);
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ versuche: 2, fehl: 2, gesendet: true });
    expect((await erster(g)).ueberholt).toBeUndefined(); // Das galt der ersten Anmeldung.
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  test('Eine fremde offene Anmeldung gilt nicht als eigene', async () => {
    const { w, g } = await bezahlt();
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'davor' : null);
    await runde(g);
    token(w).anmeldung = { b: 1, stelle: ZAHLT, x: '0' };
    g.netz = () => null;
    await runde(g);
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ gesendet: false, gesehen: false });
    delete token(w).anmeldung;
    token(w).fehl = 1;
    await runde(g);
    expect([w.angemeldet.length, await liste(g)]).toEqual([1, ['laeuft']]);
  });

  test('Tot nach der eigenen Anmeldung: abgewiesen, nicht erhalten; der Stoff fuer den Nachweis bleibt', async () => {
    const { w, g, k } = await bezahlt();
    await runde(g);
    w.kette.set(k, { k, tot: true, urteil: 'tot', ende: w.zeit });
    await gilt(g, 'abgewiesen');
    expect(await nachweiseGesichert(g.u)).toEqual([k]);
  });
});

describe('Erhalten heisst es nur, wenn es sicher ist', () => {
  test('Eingeloest, aber die eigene Anmeldung nie bestaetigt: unklar', async () => {
    const { w, g, k } = await bezahlt();
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'davor' : null);
    await runde(g);
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    await gilt(g, 'unklar');
  });

  test('Angenommen, aber ein Fehlversuch spaeter noch einmal ohne Antwort: Die alte Annahme zaehlt nicht mehr', async () => {
    const { w, g, k } = await bezahlt();
    await runde(g);
    delete token(w).anmeldung;
    token(w).fehl = 1;
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'davor' : null);
    await runde(g);
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ fehl: 1, gesendet: false });
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    await gilt(g, 'unklar');
  });

  test.each<[string, 'davor' | 'danach' | null, boolean, Partial<Empfang>]>([
    ['bestaetigt, aber nie auf der Kette gesehen', null, false, { gesendet: true, gesehen: false }],
    ['auf der Kette gesehen, aber nie bestaetigt', 'danach', true, { gesendet: false, gesehen: true }],
  ])('Die Frist fuer die Oeffnungen lief ab, ohne Fehlversuch, und die zweite Anmeldung bleibt ohne Antwort: Die erste (%s) zaehlt weiter', async (_, erste, sehen, gemerkt) => {
    const { w, g } = await bezahlt();
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? erste : null);
    await runde(g);
    if (sehen) await runde(g);
    delete token(w).anmeldung;
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'danach' : null);
    expect((await runde(g)).offen[0].grund).toBeDefined();
    expect(w.angemeldet).toHaveLength(2);
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ stand: 'laeuft', versuche: 1, fehl: 0, ...gemerkt });
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  test('Ohne Urteil der Kette oder nach dem Wegraeumen des Eintrags: unklar', async () => {
    const ohneUrteil = await bezahlt();
    await runde(ohneUrteil.g);
    await runde(ohneUrteil.g);
    ohneUrteil.w.kette.set(ohneUrteil.k, { k: ohneUrteil.k, tot: true });
    await gilt(ohneUrteil.g, 'unklar');
    expect([(await erster(ohneUrteil.g)).gesehen, await nachweiseGesichert(ohneUrteil.g.u)]).toEqual([true, [ohneUrteil.k]]);
    const weg = await bezahlt();
    await runde(weg.g);
    weg.w.kette.delete(weg.k);
    weg.g.zeit = 5 * 86400; // Wie lange der Brief schon da liegt, zaehlt nicht.
    await gilt(weg.g, 'unklar', UNBEKANNT_BIS);
  });

  test('Eingeloest gesehen, dann raeumt die Kette den Eintrag weg, bevor das Ergebnis gilt: erhalten', async () => {
    const { w, g, k } = await bezahlt();
    await runde(g);
    urteilen(w);
    await runde(g);
    w.kette.delete(k);
    await gilt(g, 'erhalten', UNBEKANNT_BIS);
  });

  test('M2: Stand beim selben Fehlversuch danach eine fremde Anmeldung auf der Kette, zaehlt die eigene nicht mehr; der Nachweis bleibt', async () => {
    for (const gesehen of [false, true]) {
      const { w, g, k } = await bezahlt();
      await runde(g);
      if (gesehen) await runde(g);
      expect(await erster(g)).toMatchObject({ gesendet: true, gesehen });
      token(w).anmeldung = FREMDE; // die Frist der eigenen lief ab
      g.zeit += 60;
      await runde(g);
      expect(await erster(g)).toMatchObject({ gesendet: false, gesehen: false, zeit: JETZT + 60 });
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
      await gilt(g, 'unklar');
      expect(await nachweiseGesichert(g.u)).toEqual([k]);
    }
  });

  // Angriff: Der Token wird nach dem eigenen Fehlversuch von anderer Seite eingeloest.
  test.each<[string, boolean, object | undefined, boolean]>([
    ['auf der Kette gesehen', true, undefined, false],
    ['auf der Kette gesehen, danach die fremde', true, FREMDE, false],
    ['nur angenommen, die neue Pruefung scheitert am Netz', false, undefined, true],
    ['nur angenommen, danach die fremde', false, FREMDE, false],
  ])('M2: Lebt der Token mit mehr Fehlversuchen weiter und wird dann eingeloest, war es nicht die eigene Anmeldung (%s); der Nachweis bleibt', async (_, sehen, offen, ohneNetz) => {
    const { w, g, k } = await bezahlt();
    await runde(g);
    if (sehen) await runde(g);
    expect(await erster(g)).toMatchObject({ gesendet: true, gesehen: sehen });
    token(w).anmeldung = offen;
    token(w).fehl = 1;
    if (ohneNetz) g.netz = (_n, url) => (url.endsWith(`/note?k=${k}`) ? null : 'davor');
    for (let i = 0; i < 2; i++) {
      await runde(g);
      expect(await erster(g)).toMatchObject({ stand: 'laeuft', fehl: 0, gesendet: true, gesehen: sehen, ueberholt: true });
    }
    expect(w.angemeldet).toHaveLength(1);
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    await gilt(g, 'unklar');
    expect(await nachweiseGesichert(g.u)).toEqual([k]);
  });

  test('M2: Hiess es faelschlich „mehr Fehlversuche“ und steht die eigene Anmeldung wieder offen da, zaehlt sie', async () => {
    const { w, g, k } = await bezahlt();
    await runde(g);
    await runde(g);
    const heil = structuredClone(token(w));
    Object.assign(token(w), { anmeldung: undefined, fehl: 1 });
    await runde(g);
    expect((await erster(g)).ueberholt).toBe(true);
    w.kette.set(k, heil);
    await runde(g);
    expect(await erster(g)).toEqual(expect.objectContaining({ gesehen: true }));
    expect((await erster(g)).ueberholt).toBeUndefined();
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    await gilt(g, 'erhalten');
  });

  test('M2: „Mehr Fehlversuche“ bleibt gemerkt, auch wenn der Knoten danach erst weniger und dann wieder den alten Stand nennt', async () => {
    const { w, g, k } = await bezahlt();
    token(w).fehl = 1;
    await runde(g);
    delete token(w).anmeldung;
    g.netz = (_n, url) => (url.endsWith(`/note?k=${k}`) ? null : 'davor');
    for (const [fehl, rueckstand] of [[2, undefined], [0, JETZT], [1, undefined]]) {
      token(w).fehl = fehl;
      await runde(g);
      const e = await erster(g);
      expect([e.fehl, e.ueberholt, e.rueckstand]).toEqual([1, true, rueckstand]);
    }
  });

  test('M2: Ohne eigene Anmeldung ist auch keine ueberholt', async () => {
    const { w, g, k } = await bezahlt();
    token(w).d = [...(token(w).d as string)].map((c) => (c === '0' ? '1' : '0')).join('');
    await runde(g);
    expect(await erster(g)).toMatchObject({ versuche: 0, fehl: 0, vorlaeufig: { grund: 'rechnung' } });
    token(w).fehl = 1;
    g.netz = (_n, url) => (url.endsWith(`/note?k=${k}`) ? null : 'davor');
    await runde(g);
    expect((await erster(g)).ueberholt).toBeUndefined();
  });

  test('M2: Nach „mehr Fehlversuche“ zaehlt eine neue eigene Anmeldung beim alten Stand erst, wenn der Knoten sie annimmt', async () => {
    for (const [netz, wie, ueberholt] of [['davor', 'unklar', true], [null, 'erhalten', undefined]] as const) {
      const { w, g, k } = await bezahlt();
      await runde(g);
      const heil = { ...structuredClone(token(w)), anmeldung: undefined };
      Object.assign(token(w), { anmeldung: undefined, fehl: 1 });
      g.netz = (_n, url) => (url.endsWith(`/note?k=${k}`) ? null : 'davor');
      await runde(g);
      expect(await erster(g)).toMatchObject({ fehl: 0, ueberholt: true });
      w.kette.set(k, heil);
      g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? netz : null);
      await runde(g);
      expect(await erster(g)).toMatchObject({ fehl: 0, versuche: 1, gesendet: true, gesehen: false });
      expect((await erster(g)).ueberholt).toBe(ueberholt);
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
      await gilt(g, wie);
      expect(await nachweiseGesichert(g.u)).toEqual([k]);
    }
  });

  test('Eine fremde Anmeldung nach dem eigenen Fehlversuch nimmt der eigenen nichts: abgewiesen, kein zweiter Versuch', async () => {
    const { w, g } = await bezahlt();
    await runde(g);
    await runde(g); // sieht die eigene auf der Kette
    w.besteht = () => false;
    urteilen(w);
    token(w).anmeldung = { b: 1, stelle: ZAHLT, x: '0' };
    await runde(g);
    delete token(w).anmeldung;
    await gilt(g, 'abgewiesen');
    expect(w.angemeldet).toHaveLength(1);
  });

  test('M2: Eine unlesbare offene Anmeldung ist keine fremde', async () => {
    const { w, g } = await bezahlt();
    await runde(g);
    const { anmeldung } = token(w);
    for (const x of [{}, { stelle: 5 }, { stelle: 'x' }, 'x']) {
      token(w).anmeldung = x;
      await runde(g);
      expect(await erster(g)).toMatchObject({ gesendet: true, gesehen: false });
    }
    token(w).anmeldung = anmeldung;
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  // Ohne Pfand der Inhaberin und nach der Frist fuer einen Nachweis nennt die Kette keine Stelle.
  test.each([undefined, null, 2, '1', [1]])('Nennt die Kette keine Stelle (%j), zaehlt, was das Geraet gesehen hat; der Nachweis bleibt', async (nachweis_stelle) => {
    for (const [gesendet, gesehen] of [[true, false], [false, true], [true, true]]) {
      const { w, g, k } = await bezahlt();
      g.netz = (_n, url) => (url.endsWith('/s_anmelden') && !gesendet ? 'danach' : null);
      await runde(g);
      if (gesehen) await runde(g);
      expect(await erster(g)).toMatchObject({ gesendet, gesehen });
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit, nachweis_stelle });
      await gilt(g, 'erhalten');
      expect(await nachweiseGesichert(g.u)).toEqual([k]);
    }
  });

  // Angriff: Waehrend die App zu ist, scheitert die eigene Anmeldung, und die andere Stelle loest ein.
  test('N8: Nennt die Kette die eigene Stelle als die, die nicht eingeloest hat, heisst es nie erhalten; der Nachweis bleibt', async () => {
    const { w, g, k } = await bezahlt();
    await runde(g);
    await runde(g);
    expect(await erster(g)).toMatchObject({ gesendet: true, gesehen: true });
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit, nachweis_stelle: 0 });
    await gilt(g, 'unklar');
    expect(await nachweiseGesichert(g.u)).toEqual([k]);
  });

  test('N8: Nennt sie die andere, ist es die eigene, auch wenn das Geraet nichts davon gesehen hat; ist der Token tot, trotzdem nicht', async () => {
    for (const [urteil, wie] of [['eingeloest', 'erhalten'], ['tot', 'abgewiesen'], [undefined, 'unklar']] as const) {
      const { w, g, k } = await bezahlt();
      g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'danach' : null);
      await runde(g);
      expect(await erster(g)).toMatchObject({ gesendet: false, gesehen: false });
      w.kette.set(k, { k, tot: true, urteil, ende: w.zeit, nachweis_stelle: 1 });
      await gilt(g, wie);
      expect(await nachweiseGesichert(g.u)).toEqual(wie === 'erhalten' ? [] : [k]);
    }
  });

  test('N8: Ohne Vorlage zaehlt die gemerkte eigene Stelle', async () => {
    for (const [andere, wie] of [[0, 'erhalten'], [1, 'unklar']] as const) {
      const { w, g, k } = await bezahlt();
      await runde(g);
      g.u.ablage.daten.delete(EINGANG);
      g.u.ablage.daten.set(EMPFANG, JSON.stringify([{ ...(await erster(g)), b: 1 }]));
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit, nachweis_stelle: andere });
      await gilt(g, wie);
    }
  });

  // Angriff: Nach dem Ende schickt jemand eine Vorlage, die die andere Stelle nennt. Pruefen laesst sie sich nicht mehr.
  test.each([
    ['die andere Stelle loeste ein, sie ersetzt die echte', 0, 'unklar', ZAHLT, true],
    ['die andere Stelle loeste ein, nur die gefaelschte ist da', 0, 'unklar', FREMD, false],
    ['die andere Stelle loeste ein, beide sind da', 0, 'unklar', FREMD, true],
    ['diese Wallet loeste ein, sie ersetzt die echte', 1, 'erhalten', ZAHLT, true],
    ['diese Wallet loeste ein, nur die gefaelschte ist da', 1, 'erhalten', FREMD, false],
    ['diese Wallet loeste ein, beide sind da', 1, 'erhalten', FREMD, true],
  ] as const)('M3: Eine gefaelschte Vorlage bestimmt nicht, welche Stelle die eigene ist: %s', async (_name, andere, wie, von, echte) => {
    const { w, g, text, k } = await bezahlt();
    await runde(g);
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit, nachweis_stelle: andere });
    if (!echte) g.u.ablage.daten.delete(EINGANG);
    await legen(g, JSON.stringify({ ...JSON.parse(text), b: 1 }), von);
    const lag = await eingang(g);
    expect(lag).toBe(von === FREMD && echte ? 2 : 1);
    await runde(g);
    g.zeit += ENDE_PRUEFEN;
    expect((await runde(g)).fertig.map((e) => [e.stand, e.b, e.von])).toEqual([[wie, 0, ZAHLT]]);
    expect([await liste(g), await eingang(g)]).toEqual([[wie], 0]);
    expect(await nachweiseGesichert(g.u)).toEqual(wie === 'erhalten' ? [] : [k]);
  });

  // Solange der Knoten Stellen oder Inhaberin nicht lesbar nennt, ist auch die eigene Stelle nicht geprueft.
  test('M3: Eine Vorlage, die sich nicht pruefen laesst, legt keinen Eintrag an, auch wenn die eigene Anmeldung schon auf der Kette steht', async () => {
    for (const kaputt of [{ stellen: undefined }, { inhaber: undefined }]) {
      const { w, g, text } = await bezahlt();
      g.u.ablage.daten.delete(EINGANG);
      await legen(g, JSON.stringify({ ...JSON.parse(text), b: 1 }), FREMD);
      const heil = { ...token(w) };
      Object.assign(token(w), kaputt, { anmeldung: { b: 0, stelle: ICH, x: '0' } });
      expect((await runde(g)).offen).toEqual([{ k: heil.k, von: FREMD, grund: 'Stand: Stellen oder Inhaberin' }]);
      expect([await liste(g), await eingang(g)]).toEqual([[], 1]);
      Object.assign(token(w), heil);
      expect(await runde(g)).toEqual({ fertig: [], offen: [] });
      expect([await liste(g), await eingang(g), w.angemeldet.length]).toEqual([[], 0, 0]);
    }
  });

  test('Schon beendet, ohne dass dieses Geraet angemeldet hat: weg ohne Ergebnis', async () => {
    const { w, g, k } = await bezahlt();
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    expect([await runde(g), await eingang(g), await liste(g)]).toEqual([{ fertig: [], offen: [] }, 0, []]);
  });
});

describe('M1: Eine einzelne falsche oder veraltete Antwort beendet nichts', () => {
  const weg = (w: ZWelt) => void w.kette.clear();
  const ersetzt = (o: object) => (w: ZWelt) => void w.kette.set(token(w).k, { k: token(w).k, ...o });
  const geaendert = (o: object) => (w: ZWelt) => void Object.assign(token(w), o);
  const falschesD = (w: ZWelt) => void (token(w).d = [...(token(w).d as string)].map((c) => (c === '0' ? '1' : '0')).join(''));
  type Luege = (w: ZWelt) => void;
  /** luege: einmal so; danach nennt der Knoten wieder den wahren Stand. */
  async function einmal(w: ZWelt, g: Geraet, luege: Luege): Promise<void> {
    const k = token(w).k;
    const heil = structuredClone(token(w));
    luege(w);
    await runde(g);
    w.kette.set(k, heil);
  }

  test.each<[string, Luege]>([
    ['kennt ihn nicht', weg],
    ['beendet ohne Urteil', ersetzt({ tot: true })],
    ['tot', ersetzt({ tot: true, urteil: 'tot' })],
    ['eingeloest', ersetzt({ tot: true, urteil: 'eingeloest' })],
    ['ein Fehlversuch mehr', geaendert({ anmeldung: undefined, fehl: 1 })],
    ['Fehlversuche fehlen', geaendert({ anmeldung: undefined, fehl: undefined })],
    ['Fehlversuche unlesbar', geaendert({ anmeldung: undefined, fehl: '1' })],
  ])('Nach der eigenen Anmeldung, auch Tage spaeter: %s', async (_, luege) => {
    const { w, g } = await bezahlt();
    await runde(g);
    await runde(g);
    // Zweimal, mit einer richtigen Antwort dazwischen: Die Frist beginnt neu.
    for (let i = 0; i < 2; i++) {
      g.zeit += 5 * 86400;
      await einmal(w, g, luege);
      expect([await eingang(g), await liste(g), w.angemeldet.length]).toEqual([1, ['laeuft'], 1]);
      await runde(g);
      expect((await erster(g)).vorlaeufig).toBeUndefined();
    }
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  test('Lief die eigene Anmeldung ab, nachdem der Knoten einmal faelschlich einen Fehlversuch nannte, meldet es sofort neu an', async () => {
    const { w, g } = await bezahlt();
    await runde(g);
    await runde(g);
    await einmal(w, g, geaendert({ anmeldung: undefined, fehl: 1 }));
    expect(await erster(g)).toMatchObject({ stand: 'laeuft', vorlaeufig: { stand: 'abgewiesen', grund: 'fehl' } });
    delete token(w).anmeldung;
    await runde(g);
    expect(w.angemeldet).toHaveLength(2);
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  describe('N7: Weniger Fehlversuche als bei der eigenen Anmeldung', () => {
    const alterStand = geaendert({ anmeldung: undefined, fehl: 0 });
    /** Der Token hatte schon einen Fehlversuch, die eigene Anmeldung steht auf der Kette. */
    async function angemeldetBeiEins() {
      const b = await bezahlt();
      token(b.w).fehl = 1;
      await runde(b.g);
      await runde(b.g);
      expect(await erster(b.g)).toMatchObject({ versuche: 1, fehl: 1, gesendet: true, gesehen: true });
      return b;
    }

    test.each<[string, (w: ZWelt, g: Geraet) => Promise<void>]>([
      ['das Urteil faellt vor der naechsten Runde', async (w) => urteilen(w)],
      ['die eigene Anmeldung ist noch offen', async (w, g) => {
        await runde(g);
        expect((await erster(g)).rueckstand).toBeUndefined();
        urteilen(w);
      }],
      ['ihre Frist laeuft ab, die naechste kommt an', async (w, g) => {
        delete token(w).anmeldung;
        await runde(g);
        expect([w.angemeldet.length, await erster(g)]).toEqual([2, expect.objectContaining({ stand: 'laeuft', versuche: 1, fehl: 1, gesehen: true })]);
        urteilen(w);
      }],
    ])('Der Knoten hinkt eine Weile hinterher: Es meldet nichts an und vergisst nichts, auch wenn dort die alte Anmeldung steht (%s)', async (_, dann) => {
      const { w, g } = await angemeldetBeiEins();
      for (const luege of [alterStand, geaendert({ anmeldung: { b: 0, stelle: ICH, x: '0' }, fehl: 0 }), geaendert({ anmeldung: FREMDE, fehl: 0 })]) {
        await einmal(w, g, luege);
        expect([w.angemeldet.length, await erster(g)]).toEqual([1, expect.objectContaining({ stand: 'laeuft', versuche: 1, fehl: 1, gesendet: true, gesehen: true, rueckstand: JETZT })]);
        g.zeit = ENDE_PRUEFEN - 1;
      }
      await dann(w, g);
      await gilt(g, 'erhalten');
    });

    test('Bleibt der Knoten nach der Frist dabei, stimmte die hoehere Zahl nicht: neu anmelden', async () => {
      const { w, g } = await angemeldetBeiEins();
      alterStand(w);
      g.zeit = 5 * 86400; // Eine zurueckgestellte Uhr haelt nicht auf.
      await runde(g);
      g.zeit = 0;
      await runde(g);
      expect((await erster(g)).rueckstand).toBe(JETZT);
      g.zeit = ENDE_PRUEFEN - 1;
      await runde(g);
      expect(w.angemeldet).toHaveLength(1);
      g.zeit = ENDE_PRUEFEN;
      await runde(g);
      expect([w.angemeldet.length, await erster(g)]).toEqual([2, expect.objectContaining({ fehl: 0, gesendet: true, gesehen: false })]);
      expect((await erster(g)).rueckstand).toBeUndefined();
      urteilen(w);
      await gilt(g, 'erhalten');
    });

    test('Ohne eigene Anmeldung gibt es nichts zu schuetzen: Es meldet an, sobald es wieder darf', async () => {
      const { w, g } = await bezahlt();
      token(w).fehl = 1;
      await einmal(w, g, falschesD);
      expect(await erster(g)).toMatchObject({ versuche: 0, fehl: 1, vorlaeufig: { grund: 'rechnung' } });
      token(w).fehl = 0;
      g.zeit = ENDE_PRUEFEN;
      await runde(g);
      expect([w.angemeldet.length, await erster(g)]).toEqual([1, expect.objectContaining({ versuche: 1, fehl: 0, gesendet: true })]);
    });

    test('N9: Nennt der Knoten mitten in der Runde einen aelteren Stand, meldet es nichts an und vergisst nichts', async () => {
      const { w, g, k } = await angemeldetBeiEins();
      delete token(w).anmeldung; // ihre Frist lief ab
      const vorher = await erster(g);
      let mal = 0;
      g.netz = (_n, url) => {
        if (url.endsWith(`/note?k=${k}`) && ++mal === 2) token(w).fehl = 0;
        return url.endsWith('/s_anmelden') ? 'davor' : null;
      };
      expect(await runde(g)).toEqual({ fertig: [], offen: [{ k, von: ZAHLT }] });
      expect([mal, w.angemeldet.length, await erster(g)]).toEqual([2, 1, vorher]);
      token(w).fehl = 1;
      g.netz = () => null;
      await runde(g);
      expect([w.angemeldet.length, await erster(g)]).toEqual([2, expect.objectContaining({ stand: 'laeuft', versuche: 1, fehl: 1 })]);
      urteilen(w);
      await gilt(g, 'erhalten');
    });

    test('N10: Bestand die eigene Rechnung und wies der Knoten die Anmeldung ab, zaehlt ihr frueheres Nein nicht mehr', async () => {
      for (const schonAngemeldet of [false, true]) {
        const { w, g } = await bezahlt();
        if (schonAngemeldet) {
          await runde(g);
          delete token(w).anmeldung; // ihre Frist lief ab
        }
        await einmal(w, g, falschesD);
        expect(await erster(g)).toMatchObject({ vorlaeufig: { grund: 'rechnung', seit: JETZT } });
        g.zeit = ENDE_PRUEFEN;
        const vorher = g.u.fetchFn;
        g.u.fetchFn = (async (url: string, init?: RequestInit) => (url.endsWith('/s_anmelden') ? ({ ok: false, status: 409, text: async () => '' } as Response) : vorher(url, init))) as typeof fetch;
        await runde(g);
        g.u.fetchFn = vorher;
        expect((await empfangLesen(g.u.ablage)).map((e) => [e.versuche, e.vorlaeufig])).toEqual(schonAngemeldet ? [[1, undefined]] : []);
        await einmal(w, g, falschesD);
        expect(await erster(g)).toMatchObject({ stand: 'laeuft', vorlaeufig: { grund: 'rechnung', seit: JETZT + ENDE_PRUEFEN } });
      }
    });

    test('Zwei kurze Rueckstaende zaehlen nicht zusammen', async () => {
      const { w, g } = await angemeldetBeiEins();
      await einmal(w, g, alterStand);
      await runde(g);
      g.zeit = ENDE_PRUEFEN;
      await einmal(w, g, alterStand);
      expect([w.angemeldet.length, (await erster(g)).rueckstand]).toEqual([1, JETZT + ENDE_PRUEFEN]);
    });

    test('Weist der Knoten die Anmeldung ab, war es kein Versuch; ohne Antwort ist es offen und zaehlt', async () => {
      const antwortet = (g: Geraet, status: number) => {
        const vorher = g.u.fetchFn;
        g.u.fetchFn = (async (url: string, init?: RequestInit) => (url.endsWith('/s_anmelden') ? ({ ok: false, status, text: async () => '' } as Response) : vorher(url, init))) as typeof fetch;
      };
      for (const [status, zaehlt] of [[409, false], [400, false], [503, true]] as const) {
        const ohne = await bezahlt();
        antwortet(ohne.g, status);
        expect((await runde(ohne.g)).offen[0].grund).toContain(`HTTP ${status}`);
        expect((await empfangLesen(ohne.g.u.ablage)).map((e) => e.versuche)).toEqual(zaehlt ? [1] : []);

        const { w, g } = await bezahlt();
        await runde(g);
        await runde(g);
        w.besteht = () => false;
        token(w).fehl = 1;
        delete token(w).anmeldung;
        const vorher = { ...(await erster(g)), gesehen: false };
        g.u.ablage.daten.set(EMPFANG, JSON.stringify([vorher]));
        antwortet(g, status);
        await runde(g);
        expect(await erster(g)).toMatchObject(zaehlt ? { versuche: 2, fehl: 1, gesendet: false } : { ...vorher, ueberholt: true });
      }
    });
  });

  test('Kommt zwischen den zwei Abfragen einer Runde ein Fehlversuch dazu, gilt die Anmeldung fuer den neuen Stand', async () => {
    const { w, g, k } = await bezahlt();
    let mal = 0;
    g.netz = (_n, url) => {
      if (url.endsWith(`/note?k=${k}`) && ++mal === 2) token(w).fehl = 1;
      return null;
    };
    await runde(g);
    expect([w.angemeldet.length, await erster(g)]).toEqual([1, expect.objectContaining({ versuche: 1, fehl: 1, gesendet: true })]);
    await runde(g);
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  test('Eine falsche Bindung (d): Die eigene Rechnung lehnt ab, wiederholt es nach der Frist und meldet dann an', async () => {
    const { w, g } = await bezahlt();
    await einmal(w, g, falschesD);
    expect(await erster(g)).toMatchObject({ stand: 'laeuft', versuche: 0, vorlaeufig: { stand: 'abgewiesen', grund: 'rechnung' } });
    const vorher = g.anfragen.length;
    g.zeit = ENDE_PRUEFEN - 1;
    await runde(g);
    expect([g.anfragen.length - vorher, w.angemeldet.length]).toEqual([1, 0]); // nur der Stand, keine Blaetter
    g.zeit = ENDE_PRUEFEN;
    await runde(g);
    expect([w.angemeldet.length, await erster(g)]).toEqual([1, expect.objectContaining({ versuche: 1, gesendet: true })]);
    expect((await erster(g)).vorlaeufig).toBeUndefined();
  });

  test('Lehnte die eigene Rechnung ab, als die Uhr vorging, wartet es danach nicht auf jene Zeit', async () => {
    const { w, g } = await bezahlt();
    g.zeit = 5 * 86400;
    await einmal(w, g, falschesD);
    expect(w.angemeldet).toHaveLength(0);
    g.zeit = 0;
    await runde(g);
    expect(w.angemeldet).toHaveLength(1);
  });

  test.each<[string, Luege, Luege, EmpfangErgebnis]>([
    ['erst tot, dann eingeloest', ersetzt({ tot: true, urteil: 'tot' }), ersetzt({ tot: true, urteil: 'eingeloest' }), 'erhalten'],
    ['erst ein Fehlversuch mehr, dann tot', geaendert({ anmeldung: undefined, fehl: 1 }), ersetzt({ tot: true, urteil: 'tot' }), 'abgewiesen'],
  ])('Sagt der Knoten nach der Frist etwas anderes (%s), beginnt sie neu', async (_, eins, zwei, wie) => {
    const { w, g } = await bezahlt();
    await runde(g);
    await runde(g);
    eins(w);
    await runde(g);
    expect(await erster(g)).toMatchObject({ stand: 'laeuft', vorlaeufig: { stand: 'abgewiesen' } });
    g.zeit += ENDE_PRUEFEN;
    zwei(w);
    await gilt(g, wie);
  });

  test('Eine zurueckgestellte Uhr verkuerzt und verlaengert die Frist nicht', async () => {
    const { w, g } = await bezahlt();
    await runde(g);
    urteilen(w);
    g.zeit = 5 * 86400;
    await runde(g);
    g.zeit = 0;
    await gilt(g, 'erhalten');
  });

  test.each<[string, Luege, boolean, number]>([
    ['kennt ihn nicht', weg, true, UNBEKANNT_BIS],
    ['tot', ersetzt({ tot: true, urteil: 'tot' }), true, ENDE_PRUEFEN],
    ['eingeloest', ersetzt({ tot: true, urteil: 'eingeloest' }), true, ENDE_PRUEFEN],
    ['ein Fehlversuch mehr', geaendert({ anmeldung: undefined, fehl: 1 }), true, ENDE_PRUEFEN],
    ['falsche Bindung', falschesD, false, ENDE_PRUEFEN],
  ])('Log der Knoten auch noch nach der Frist (%s), kommt die Zahlung mit der naechsten Sendung der Vorlage doch an', async (_, luege, vorher, frist) => {
    const { w, g, text, k } = await bezahlt();
    if (vorher) {
      await runde(g);
      await runde(g);
    }
    const heil = structuredClone(token(w));
    luege(w);
    for (const pause of [0, frist]) {
      g.zeit += pause;
      await runde(g);
    }
    expect([await eingang(g), (await erster(g)).stand === 'laeuft']).toEqual([0, false]);
    delete heil.anmeldung; // die Frist der Anmeldung lief ab
    w.kette.set(k, heil);
    g.zeit += NOCHMAL_AB + 1;
    await legen(g, text);
    await runde(g);
    if (!w.angemeldet.length) await runde(g);
    expect([w.angemeldet.length, await liste(g)]).toEqual([vorher ? 2 : 1, ['laeuft']]);
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  test('Dasselbe nach einer zurueckgestellten Uhr sofort', async () => {
    const { w, g, text, k } = await bezahlt();
    const heil = structuredClone(token(w));
    await runde(g);
    ersetzt({ tot: true, urteil: 'tot' })(w);
    await gilt(g, 'abgewiesen');
    w.kette.set(k, { ...heil, gewaehlt: false });
    g.zeit = 0;
    await legen(g, text);
    await runde(g);
    expect([w.angemeldet.length, await liste(g)]).toEqual([1, ['laeuft']]); // laeuft wieder, auch wenn gerade nichts zu tun ist
    w.kette.set(k, heil);
    await runde(g);
    expect([w.angemeldet.length, await liste(g)]).toEqual([2, ['laeuft']]);
  });

  test.each<[string, Luege]>([
    ['ist weiter beendet', () => {}],
    ['ist weggeraeumt', weg],
    ['ist nun angeblich tot', ersetzt({ tot: true, urteil: 'tot' })],
  ])('Ein Ergebnis bleibt, wenn die Vorlage spaeter noch einmal kommt: Der Token %s', async (_, dann) => {
    const { w, g, text } = await bezahlt();
    await runde(g);
    urteilen(w);
    await gilt(g, 'erhalten');
    const vorher = await empfangLesen(g.u.ablage);
    g.zeit += NOCHMAL_AB + 1;
    dann(w);
    await legen(g, text);
    expect(await runde(g)).toEqual({ fertig: [], offen: [] });
    expect([await eingang(g), await empfangLesen(g.u.ablage), w.angemeldet.length]).toEqual([0, vorher, 1]);
  });
});

describe('N2: Eine Anmeldung ohne Vorlage laeuft weiter', () => {
  const ohneVorlage = async () => {
    const b = await bezahlt();
    await runde(b.g);
    await runde(b.g);
    b.g.u.ablage.daten.delete(EINGANG);
    return b;
  };

  test('Ging die Vorlage verloren, nennt die Liste trotzdem das Ergebnis', async () => {
    const { w, g, k } = await ohneVorlage();
    expect(await runde(g)).toEqual({ fertig: [], offen: [{ k, von: ZAHLT }] });
    urteilen(w);
    await gilt(g, 'erhalten');
  });

  test('Ohne Vorlage meldet es nichts an, auch wenn die Frist der Anmeldung ablief; kommt sie wieder, geht es weiter', async () => {
    const { w, g, text } = await ohneVorlage();
    delete token(w).anmeldung;
    await runde(g);
    expect(w.angemeldet).toHaveLength(1);
    await legen(g, text);
    await runde(g);
    expect(w.angemeldet).toHaveLength(2);
  });

  test('Aendert sich lange nichts, endet es als unklar, statt ewig zu fragen; eine verstellte Uhr macht es nicht ewig', async () => {
    for (const [richtung, offen] of [[1, true], [1, false], [-1, false]] as const) {
      const { w, g } = await ohneVorlage();
      if (!offen) delete token(w).anmeldung; // ihre Frist lief ab
      g.zeit = richtung * FREMD_BIS;
      expect((await runde(g)).fertig).toEqual([]);
      g.zeit = richtung * (FREMD_BIS + 1);
      expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['unklar']);
    }
  });

  test('Die einer anderen eigenen Wallet bleibt FREMD_BIS lang, ohne Nachfrage beim Knoten', async () => {
    const { g } = await ohneVorlage();
    g.schluessel = '34'.repeat(32);
    const vorher = g.anfragen.length;
    g.zeit = FREMD_BIS;
    await runde(g);
    expect(await liste(g)).toEqual(['laeuft']);
    g.zeit = FREMD_BIS + 1;
    await runde(g);
    expect([await liste(g), g.anfragen.length]).toEqual([['unklar'], vorher]);
    g.gesperrt = true;
    expect(await runde(g)).toEqual({ fertig: [], offen: [] }); // fragt nicht mehr nach der Wallet
  });

  test('Derselbe Token an eine andere eigene Wallet: Deren Eintrag bleibt unveraendert neben dem eigenen', async () => {
    const { g, k } = await bezahlt();
    const andere: Empfang = { k, an: `0x${'9'.repeat(40)}`, b: 1, von: ZAHLT, deckung: 7, stand: 'abgewiesen', versuche: 1, fehl: 1, gesendet: true, gesehen: true, zeit: JETZT };
    g.u.ablage.daten.set(EMPFANG, JSON.stringify([andere]));
    await runde(g);
    const danach = await empfangLesen(g.u.ablage);
    expect(danach.map((e) => e.an).sort()).toEqual([andere.an, ICH].sort());
    expect(danach.find((e) => e.an === andere.an)).toEqual(andere);
    expect(danach.find((e) => e.an === ICH)).toMatchObject({ k, stand: 'laeuft', versuche: 1 });
  });

  test.each([false, true])('Viele: je Runde hoechstens VERFOLGT_JE_RUNDE Nachfragen, reihum, auch nach einem Neustart (die Token leben: %s)', async (leben) => {
    const { w, k } = await bezahlt();
    const g = geraet(w);
    const viele = Array.from({ length: 3 * VERFOLGT_JE_RUNDE }, (_x, i): Empfang => ({
      k: i.toString(16).padStart(64, '0'), an: ICH, b: 0, von: ZAHLT, deckung: 1, stand: 'laeuft', versuche: 1, fehl: 0, gesendet: true, gesehen: true, zeit: JETZT,
    }));
    if (leben) for (const m of viele) w.kette.set(m.k, { ...w.kette.get(k)!, k: m.k, anmeldung: { b: 0, stelle: ICH, x: '0' } });
    g.u.ablage.daten.set(EMPFANG, JSON.stringify(viele));
    for (let i = 1; i <= 6; i++) {
      await runde(g);
      expect(g.anfragen).toHaveLength(i * VERFOLGT_JE_RUNDE);
    }
    expect(new Set(g.anfragen.slice(0, viele.length)).size).toBe(viele.length);
    expect(g.anfragen.slice(viele.length)).toEqual(g.anfragen.slice(0, viele.length));
  });
});

describe('Abbrueche', () => {
  /** Runden mit Urteil der Kette, bis der Eingang leer ist; ein Fehler zaehlt wie ein Neustart. */
  async function zuEnde(w: ZWelt, g: Geraet): Promise<void> {
    for (let i = 0; i < 8 && (await eingang(g)) > 0; i++) {
      await runde(g).catch((e) => { if (e instanceof QuantenSFehler) throw e; });
      g.zeit += ENDE_PRUEFEN;
      if (token(w).anmeldung) {
        await runde(g).catch(() => undefined);
        urteilen(w);
      }
    }
  }

  test.each([[false], [true]])('Die App endet an jeder Stelle, an der sie schreibt (danach: %s): genau einmal eingeloest', async (danach) => {
    let stellen = 1;
    for (let n = 1; n <= stellen; n++) {
      const { w, g, k } = await bezahlt();
      const vorher = g.schreibzahl;
      if (n === 1) {
        const p = await bezahlt();
        const start = p.g.schreibzahl;
        await zuEnde(p.w, p.g);
        stellen = p.g.schreibzahl - start;
        expect(stellen).toBeGreaterThan(5);
      }
      g.schreibfehler = vorher + n;
      g.schreibenDanach = danach;
      await zuEnde(w, g);
      expect([n, w.angemeldet.length, token(w).urteil, await eingang(g), await liste(g)]).toEqual([n, 1, 'eingeloest', 0, ['erhalten']]);
      expect(token(w).k).toBe(k);
    }
  });

  test.each(['davor', 'danach'] as const)('Das Netz bricht %s ab, an jeder Anfrage: genau einmal eingeloest', async (wann) => {
    const p = await bezahlt();
    await zuEnde(p.w, p.g);
    const zahl = p.g.anfragen.length;
    expect(zahl).toBeGreaterThan(5);
    for (let n = 1; n <= zahl; n++) {
      const { w, g } = await bezahlt();
      g.netz = (nr) => (nr === n ? wann : null);
      await zuEnde(w, g);
      expect([n, w.angemeldet.length, token(w).urteil, await eingang(g), await liste(g)]).toEqual([n, 1, 'eingeloest', 0, ['erhalten']]);
    }
  });
});

describe('Angriffe', () => {
  test('Eine Vorlage zu einem echten Token, die nicht von seiner Inhaberin stammt, geht weg und stoert die echte nicht', async () => {
    const { w, g, text, k } = await bezahlt();
    const v = JSON.parse(text);
    await legen(g, JSON.stringify({ ...v, vorlage: unterschreiben('77'.repeat(32), vorlageText(k, 0, v.x)) }), FREMD);
    // auch mit anderen Bits zur echten Unterschrift
    await legen(g, JSON.stringify({ ...v, x: (v.x[0] === '0' ? '1' : '0') + v.x.slice(1) }), stelle('78').adresse);
    expect(await eingang(g)).toBe(3);
    expect((await runde(g)).offen).toEqual([{ k, von: ZAHLT }]);
    expect([await eingang(g), w.angemeldet.length]).toEqual([1, 1]);
  });

  test('Eine echte Vorlage fuer eine andere Wallet geht weg, ohne Anmeldung', async () => {
    const { w, g, k } = await bezahlt();
    token(w).stellen = [FREMD, ZAHLT];
    expect(await runde(g)).toEqual({ fertig: [], offen: [] });
    expect([await eingang(g), w.angemeldet.length, g.anfragen.filter((x) => !x.endsWith(`/note?k=${k}`)).length]).toEqual([0, 0, 0]);
  });

  test('Eine unlesbare Antwort des Knotens beweist nichts: Die Vorlage bleibt', async () => {
    for (const kaputt of [{ stellen: 'x' }, { stellen: undefined }, { stellen: [] as string[] }, { stellen: [ZAHLT] }, { stellen: [5, ZAHLT] }, { inhaber: 5 }, { inhaber: 'x' }, { stellen: [] as string[], inhaber: undefined }, { deckung: undefined }, { deckung: -1 }, { fehl: null }]) {
      const { w, g } = await bezahlt();
      const heil = { ...token(w) };
      Object.assign(token(w), kaputt);
      const r = await runde(g);
      expect([r.fertig, r.offen[0].grund !== undefined, await eingang(g), w.angemeldet.length]).toEqual([[], true, 1, 0]);
      Object.assign(token(w), heil);
      await runde(g);
      expect(w.angemeldet).toHaveLength(1);
    }
  });

  test('Bleiben die Fehlversuche ueber die Frist hinaus unlesbar, ist das kein Ergebnis, sondern ein Grund', async () => {
    for (const fehl of ['1', undefined, 1.5]) {
      const { w, g } = await bezahlt();
      await runde(g);
      await runde(g);
      Object.assign(token(w), { anmeldung: undefined, fehl });
      for (const pause of [0, ENDE_PRUEFEN, ENDE_PRUEFEN]) {
        g.zeit += pause;
        const r = await runde(g);
        expect([r.fertig, r.offen[0].grund !== undefined, (await erster(g)).vorlaeufig, w.angemeldet.length]).toEqual([[], true, undefined, 1]);
      }
    }
  });

  test('Ein K, das der Knoten nicht kennt: erst warten, dann weg; eine verstellte Uhr macht es nicht ewig', async () => {
    for (const sprung of [UNBEKANNT_BIS + 1, -UNBEKANNT_BIS - 1]) {
      const { w, g, k } = await bezahlt();
      w.kette.delete(k);
      g.zeit = Math.sign(sprung) * UNBEKANNT_BIS;
      expect(await runde(g)).toEqual({ fertig: [], offen: [{ k, von: ZAHLT }] });
      g.zeit = sprung;
      expect(await runde(g)).toEqual({ fertig: [], offen: [] });
      expect([await eingang(g), await liste(g)]).toEqual([0, []]);
    }
  });

  test('Die Validatoren nennt die App, nie die Vorlage; mit fremden Validatoren meldet sie nichts an', async () => {
    const { w, g, text } = await bezahlt();
    // Weg B nennt Geloste: bleibt liegen, kein Dienst wird gefragt.
    await legen(g, JSON.stringify({ ...JSON.parse(text), validatoren: [adresseVon(VAL[0])] }));
    expect((await runde(g)).offen).toHaveLength(1);
    expect([w.angemeldet.length, g.anfragen.filter((x) => x.includes('/validator/')).length, await eingang(g)]).toEqual([0, 0, 1]);
    await legen(g, text);
    g.wege.validatoren = async () => [{ adresse: adresseVon(VAL[1]), api: w.f.validatoren[0].api }];
    const r = await runde(g);
    expect([r.offen[0].grund !== undefined, w.angemeldet.length, await eingang(g)]).toEqual([true, 0, 1]);
  });

  test('Viele Vorlagen: je Runde hoechstens ANNAHMEN_JE_RUNDE Pruefungen, jede kommt dran, eine kaputte haelt keine auf', async () => {
    const welten: ZWelt[] = [];
    for (let i = 0; i < ANNAHMEN_JE_RUNDE + 2; i++) {
      const w = zahlungsWelt();
      w.u.zufall = drbg((0x40 + i).toString(16).repeat(32));
      await bisZugestellt(w);
      welten.push(w);
    }
    expect(new Set(welten.map((w) => token(w).k)).size).toBe(welten.length);
    const zuK = (url: string, init?: RequestInit) => url.match(/[?&]k=([0-9a-f]{64})/)?.[1] ?? JSON.parse(init!.body as string).quanten_w.k;
    const g = geraet(welten[0], (async (url: string, init?: RequestInit) => welten.find((w) => w.kette.has(zuK(url, init)))!.u.fetchFn(url, init)) as typeof fetch);
    for (const [i, w] of welten.entries()) await legen(g, zugestellt(w), stelle((0x40 + i).toString(16)).adresse);
    // Die ersten Vorlagen scheitern in jeder Runde: Ihr Validator antwortet nicht.
    const kaputt = welten.slice(0, ANNAHMEN_JE_RUNDE).map((w) => token(w).k);
    g.netz = (_n, url) => (url.includes('/validator/') && kaputt.some((k) => url.includes(k)) ? 'davor' : null);
    const angemeldet = () => welten.map((w) => w.angemeldet.length);
    const r = await runde(g);
    expect(r.offen.filter((o) => o.grund !== undefined)).toHaveLength(ANNAHMEN_JE_RUNDE);
    expect(angemeldet()).toEqual(welten.map(() => 0));
    await runde(g);
    expect(angemeldet()).toEqual(welten.map((_w, i) => (i < ANNAHMEN_JE_RUNDE ? 0 : 1)));
  });

  test('N3: Endet die App nach jeder Runde, kommt trotzdem jede Vorlage dran', async () => {
    const { w, g, text, k } = await bezahlt();
    // Fremde Vorlagen zu Token, deren Validator nie antwortet, liegen vor der echten.
    const echt = JSON.parse(text);
    g.u.ablage.daten.delete(EINGANG);
    const fremde = Array.from({ length: ANNAHMEN_JE_RUNDE }, (_x, i) => (i + 1).toString(16).padStart(64, '0'));
    for (const [i, f] of fremde.entries()) {
      w.kette.set(f, { ...token(w), k: f, inhaber: adresseVon('77'.repeat(32)) });
      await legen(g, JSON.stringify({ ...echt, k: f, vorlage: unterschreiben('77'.repeat(32), vorlageText(f, 0, echt.x)) }), stelle((0x40 + i).toString(16)).adresse);
    }
    await legen(g, text);
    g.netz = (_n, url) => (url.includes('/validator/') && fremde.some((f) => url.includes(f)) ? 'davor' : null);
    for (let i = 0; i < 2; i++) {
      expect(w.angemeldet).toHaveLength(0);
      await jest.isolateModulesAsync(async () => { // ein neuer Prozess: nichts mehr im Arbeitsspeicher
        await (jest.requireActual('../quantenSEmpfang') as typeof import('../quantenSEmpfang')).empfangRunde(g.u, g.wege);
      });
    }
    expect(w.angemeldet.map((f) => f.k)).toEqual([k]);
    // Was nicht mehr da ist, faellt aus der Reihenfolge.
    g.u.ablage.daten.set(EMPFANG_REIHE, JSON.stringify(['weg', ...JSON.parse(g.u.ablage.daten.get(EMPFANG_REIHE)!)]));
    await runde(g);
    expect(JSON.parse(g.u.ablage.daten.get(EMPFANG_REIHE)!)).not.toContain('weg');
  });

  test.each(['{', '5', '[5,null]'])('Eine beschaedigte Reihenfolge (%s) haelt nichts auf', async (roh) => {
    const { w, g } = await bezahlt();
    g.u.ablage.daten.set(EMPFANG_REIHE, roh);
    await runde(g);
    expect(w.angemeldet).toHaveLength(1);
  });

  test('N4: Lassen sich die Validatoren nicht holen, geht alles weiter, was sie nicht braucht', async () => {
    const { w, g, text, k } = await bezahlt();
    await legen(g, text, FREMD);
    const andere = await bezahlt((x) => void (x.u.zufall = drbg('5c'.repeat(32))));
    w.kette.set(andere.k, { k: andere.k, tot: true, urteil: 'eingeloest' });
    await legen(g, andere.text, stelle('78').adresse);
    let gefragt = 0;
    g.wege.validatoren = async () => { gefragt++; throw new TypeError('Dienst'); };
    const r = await runde(g);
    expect(r).toEqual({ fertig: [], offen: [{ k, von: ZAHLT, grund: 'Dienst' }, { k, von: FREMD, grund: 'Dienst' }] });
    expect([gefragt, w.angemeldet.length, await eingang(g)]).toEqual([1, 0, 2]);
  });

  test('Missbrauch: Ein Fehler mit endlosem Text landet gekuerzt im Ergebnis', async () => {
    const { w, g } = await bezahlt();
    g.wege.validatoren = async () => { throw new QuantenSFehler('x'.repeat(100_000), 'netz'); };
    const r = await runde(g);
    expect([r.offen[0].grund, w.angemeldet.length]).toEqual(['x'.repeat(200), 0]);
  });

  test('N6: Ein Fehler der Ablage bricht die Runde ab, statt als Grund an der Vorlage zu stehen', async () => {
    for (const key of [EMPFANG_REIHE, EMPFANG]) {
      const { w, g } = await bezahlt();
      const { ablage } = g.u;
      const { schreiben } = ablage;
      ablage.schreiben = async (k, x, geheim) => {
        if (k === key) throw new Error('Ablage');
        return schreiben(k, x, geheim);
      };
      await expect(runde(g)).rejects.toThrow('Ablage');
      expect([w.angemeldet.length, await eingang(g)]).toEqual([0, 1]); // nichts ging hinaus, was nicht gemerkt ist
    }
  });

  test('N6: Als Absender bleibt, wer zuerst da war, auch wenn ein anderer dieselbe Vorlage schickt', async () => {
    const { w, g, text } = await bezahlt();
    await runde(g);
    g.u.ablage.daten.delete(EINGANG);
    await legen(g, text, FREMD);
    await runde(g);
    expect(await erster(g)).toMatchObject({ gesehen: true, von: ZAHLT });
    delete token(w).anmeldung;
    await runde(g);
    expect([w.angemeldet.length, (await erster(g)).von]).toEqual([2, ZAHLT]);
  });

  test('Vor Bindung und Wahl laedt es nichts und zaehlt nicht als Pruefung', async () => {
    for (const vorher of [{ gebunden: false }, { gewaehlt: false }]) {
      const { w, g, k } = await bezahlt();
      Object.assign(token(w), vorher);
      expect(await runde(g)).toEqual({ fertig: [], offen: [{ k, von: ZAHLT }] });
      expect([g.anfragen.length, g.u.ablage.daten.has(EMPFANG_REIHE)]).toEqual([1, false]);
    }
  });

  test('Eine Vorlage an eine andere eigene Wallet bleibt liegen, aber nicht fuer immer; eine verstellte Uhr macht es nicht ewig', async () => {
    for (const richtung of [1, -1]) {
      const { w, g } = await bezahlt();
      g.schluessel = '34'.repeat(32);
      g.zeit = richtung * FREMD_BIS;
      expect([await runde(g), await eingang(g), g.anfragen.length]).toEqual([{ fertig: [], offen: [] }, 1, 0]);
      g.zeit = richtung * (FREMD_BIS + 1);
      await runde(g);
      expect([await eingang(g), w.angemeldet.length]).toEqual([0, 0]);
    }
  });

  test('Ist der Eingang beschaedigt, wirft die Runde, statt ihn als leer zu lesen', async () => {
    const { g } = await bezahlt();
    g.u.ablage.daten.set(EINGANG, '{');
    await expect(runde(g)).rejects.toThrow('Eingang beschaedigt');
  });
});

describe('Die Liste der Ergebnisse', () => {
  const eintrag = (i: number, stand: Empfang['stand']): Empfang => ({ k: i.toString(16).padStart(64, '0'), an: ICH, b: 0, von: ZAHLT, deckung: 1, stand, versuche: 1, fehl: 0, gesendet: true, gesehen: true, zeit: JETZT });

  test('Voll: Das aelteste Ergebnis faellt heraus, eine laufende Anmeldung erst, wenn alle laufen', async () => {
    for (const [laufend, faellt] of [[3, 3], [EMPFANG_MAX, 0]]) {
      const { w, g, k } = await bezahlt();
      const voll = Array.from({ length: EMPFANG_MAX }, (_x, i) => eintrag(i, i < laufend ? 'laeuft' : 'erhalten'));
      for (const e of voll) w.kette.set(e.k, { k: e.k, fehl: 0, deckung: 1 });
      g.u.ablage.daten.set(EMPFANG, JSON.stringify(voll));
      await runde(g);
      const danach = (await empfangLesen(g.u.ablage)).map((e) => e.k);
      expect(danach).toEqual([...voll.filter((_e, i) => i !== faellt).map((e) => e.k), k]);
    }
  });

  test('Voll: Eine laufende Anmeldung ohne Vorlage, die eben herausfiel, haelt die Runde nicht auf', async () => {
    const { w, g, k } = await bezahlt();
    const voll = Array.from({ length: EMPFANG_MAX }, (_x, i) => eintrag(i, 'laeuft'));
    for (const e of voll) w.kette.set(e.k, { k: e.k, fehl: 0, deckung: 1, anmeldung: { b: 0, stelle: ICH, x: '0' } });
    g.u.ablage.daten.set(EMPFANG, JSON.stringify(voll));
    expect((await runde(g)).offen.map((e) => e.k)).toEqual([k, ...voll.slice(1, VERFOLGT_JE_RUNDE).map((e) => e.k)]);
    expect((await empfangLesen(g.u.ablage)).map((e) => e.k)).toEqual([...voll.slice(1).map((e) => e.k), k]);
  });

  test('Beschaedigt: Was fuer sich gilt, bleibt; sie haelt keine Zahlung auf', async () => {
    const gut = eintrag(1, 'erhalten');
    const schlecht = [null, 5, [], { ...gut, k: 'x' }, { ...gut, an: 'x' }, { ...gut, von: 1 }, { ...gut, deckung: -1 }, { ...gut, stand: 'bezahlt' }, { ...gut, fehl: 0.5 }, { ...gut, gesendet: 1 }, { ...gut, gesehen: undefined }, { ...gut, zeit: null }, { ...gut, versuche: undefined },
      { ...gut, b: 2 }, { ...gut, b: '0' }, { ...gut, b: undefined }, { ...gut, ueberholt: 1 }, { ...gut, ueberholt: null }, { ...gut, ueberholt: false }, { ...gut, rueckstand: '5' }, { ...gut, rueckstand: -1 },
      { ...gut, vorlaeufig: { stand: 'erhalten', grund: 'ende', seit: 1 } }, ...[null, 5, { stand: 'laeuft', grund: 'ende', seit: 1 }, { stand: 'erhalten', grund: 'x', seit: 1 }, { stand: 'erhalten', grund: 'ende' }].map((vorlaeufig) => ({ ...gut, stand: 'laeuft', vorlaeufig }))];
    const { w, g } = await bezahlt();
    for (const roh of ['{', '5', 'null', JSON.stringify([...schlecht, gut]).padEnd(EMPFANG_MAX * 512 + 1)]) {
      g.u.ablage.daten.set(EMPFANG, roh);
      expect(await empfangLesen(g.u.ablage)).toEqual([]);
    }
    const mehr = { ...eintrag(2, 'laeuft'), b: 1, ueberholt: true, rueckstand: 5 };
    g.u.ablage.daten.set(EMPFANG, JSON.stringify([...schlecht, gut, mehr]));
    expect(await empfangLesen(g.u.ablage)).toEqual([gut, mehr]);
    g.u.ablage.daten.set(EMPFANG, JSON.stringify([...schlecht, gut]));
    expect(await empfangLesen(g.u.ablage)).toEqual([gut]);
    await runde(g);
    expect([w.angemeldet.length, await liste(g)]).toEqual([1, ['erhalten', 'laeuft']]);
  });

  test('Ohne Ablage: Fehler statt still nichts', async () => {
    const { g } = await bezahlt();
    await expect(empfangRunde({ ...g.u, ablage: undefined }, g.wege)).rejects.toThrow('keine Ablage');
  });
});
