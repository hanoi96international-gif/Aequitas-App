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
import { ANNAHMEN_JE_RUNDE, EMPFANG, EMPFANG_MAX, FREMD_BIS, UNBEKANNT_BIS, empfangLesen, empfangRunde, type Empfang, type EmpfangWege } from '../quantenSEmpfang';
import { oeffnen, type Nachricht } from '../quantenSHuelle';
import type { Umgebung } from '../quantenSInhaberin';
import { drbg } from '../quantenSPraepTresor';
import { annehmenAlsStelle, nachweiseGesichert } from '../quantenSStelle';
import { API, AUSGEBER, DECKUNG, JETZT, VAL, stelle, type Merkspeicher } from './hilfe/dienstWelt';
import { AN, EMPFAENGERIN, bisZugestellt, token, urteilen, zahlungsWelt, type ZWelt } from './hilfe/zahlungsWelt';

const ICH = AN.adresse;
const ZAHLT = adresseVon(AUSGEBER);
const FREMD = stelle('77').adresse;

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
    expect(await empfangLesen(g.u.ablage)).toEqual([{ k, an: ICH, von: ZAHLT, deckung: DECKUNG, stand: 'angemeldet', fehl: 0, gesendet: true, gesehen: false, zeit: JETZT }]);
    expect(await nachweiseGesichert(g.u)).toEqual([k]);
    // Das Urteil steht aus: nichts Neues, keine zweite Anmeldung.
    expect((await runde(g)).fertig).toEqual([]);
    expect([w.angemeldet.length, await eingang(g)]).toEqual([1, 1]);
    urteilen(w);
    g.zeit = 60;
    const r = await runde(g);
    expect(r).toEqual({ fertig: [expect.objectContaining({ k, von: ZAHLT, deckung: DECKUNG, stand: 'erhalten', zeit: JETZT + 60 })], offen: [] });
    expect([await eingang(g), await liste(g), await nachweiseGesichert(g.u)]).toEqual([0, ['erhalten'], []]);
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
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ stand: 'angemeldet', gesendet: false, gesehen: true, deckung: DECKUNG });
    urteilen(w);
    expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['erhalten']);
  });
});

describe('Nichts anmelden, was nicht besteht', () => {
  test('Besteht der Token nicht: nie anmelden, einmal melden, die naechste gleiche Vorlage geht ohne Pruefung weg', async () => {
    const { w, g, text, k } = await bezahlt((x) => { x.kaputt = true; x.verschwiegen = true; });
    expect((await runde(g)).fertig).toEqual([expect.objectContaining({ k, stand: 'abgewiesen' })]);
    expect([w.angemeldet.length, await eingang(g)]).toEqual([0, 0]);
    await legen(g, text);
    const vorher = g.anfragen.length;
    expect(await runde(g)).toEqual({ fertig: [], offen: [] });
    expect([g.anfragen.length - vorher, w.angemeldet.length, await eingang(g), await liste(g)]).toEqual([0, 0, 0, ['abgewiesen']]);
  });

  test('Die Kette weist die eigene Anmeldung ab: kein zweiter Versuch', async () => {
    const { w, g } = await bezahlt();
    await runde(g);
    await runde(g); // sieht sie auf der Kette
    w.besteht = () => false;
    urteilen(w);
    expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['abgewiesen']);
    expect([w.angemeldet.length, token(w).fehl, await eingang(g)]).toEqual([1, 1, 0]);
  });

  test('Ein Fehlversuch der anderen Stelle davor oder dazwischen haelt nicht auf', async () => {
    const { w, g } = await bezahlt();
    token(w).fehl = 1;
    // Anmelden scheitert: Ein anderer war schneller.
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'davor' : null);
    expect((await runde(g)).offen[0].grund).toBeDefined();
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ stand: 'angemeldet', fehl: 1, gesendet: false });
    token(w).fehl = 2;
    g.netz = () => null;
    await runde(g);
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ fehl: 2, gesendet: true });
    urteilen(w);
    expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['erhalten']);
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
    expect([w.angemeldet.length, await liste(g)]).toEqual([1, ['angemeldet']]);
  });

  test('Tot nach der eigenen Anmeldung: abgewiesen, nicht erhalten; der Stoff fuer den Nachweis bleibt', async () => {
    const { w, g, k } = await bezahlt();
    await runde(g);
    w.kette.set(k, { k, tot: true, urteil: 'tot', ende: w.zeit });
    expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['abgewiesen']);
    expect(await nachweiseGesichert(g.u)).toEqual([k]);
  });
});

describe('Erhalten heisst es nur, wenn es sicher ist', () => {
  test('Eingeloest, aber die eigene Anmeldung nie bestaetigt: unklar', async () => {
    const { w, g, k } = await bezahlt();
    g.netz = (_n, url) => (url.endsWith('/s_anmelden') ? 'davor' : null);
    await runde(g);
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['unklar']);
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
    expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['unklar']);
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
    expect((await empfangLesen(g.u.ablage))[0]).toMatchObject({ stand: 'angemeldet', fehl: 0, ...gemerkt });
    urteilen(w);
    expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['erhalten']);
  });

  test('Ohne Urteil der Kette oder nach dem Wegraeumen des Eintrags: unklar', async () => {
    for (const danach of [(w: ZWelt, k: string) => void w.kette.set(k, { k, tot: true }), (w: ZWelt, k: string) => void w.kette.delete(k)]) {
      const { w, g, k } = await bezahlt();
      await runde(g);
      danach(w, k);
      g.zeit = UNBEKANNT_BIS + 1;
      expect((await runde(g)).fertig.map((e) => e.stand)).toEqual(['unklar']);
      expect(await eingang(g)).toBe(0);
    }
  });

  test('Schon beendet, ohne dass dieses Geraet angemeldet hat: weg ohne Ergebnis', async () => {
    const { w, g, k } = await bezahlt();
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    expect([await runde(g), await eingang(g), await liste(g)]).toEqual([{ fertig: [], offen: [] }, 0, []]);
  });
});

describe('Abbrueche', () => {
  /** Runden mit Urteil der Kette, bis der Eingang leer ist; ein Fehler zaehlt wie ein Neustart. */
  async function zuEnde(w: ZWelt, g: Geraet): Promise<void> {
    for (let i = 0; i < 8 && (await eingang(g)) > 0; i++) {
      await runde(g).catch((e) => { if (e instanceof QuantenSFehler) throw e; });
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
    for (const kaputt of [{ stellen: 'x' }, { stellen: undefined }, { inhaber: 5 }, { stellen: [] as string[], inhaber: undefined }]) {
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
  const eintrag = (i: number, stand: Empfang['stand']): Empfang => ({ k: i.toString(16).padStart(64, '0'), an: ICH, von: ZAHLT, deckung: 1, stand, fehl: 0, gesendet: true, gesehen: true, zeit: 1 });

  test('Voll: Das aelteste Ergebnis faellt heraus, eine laufende Anmeldung nie', async () => {
    const { g, k } = await bezahlt();
    const voll = Array.from({ length: EMPFANG_MAX }, (_x, i) => eintrag(i, i < 3 ? 'angemeldet' : 'erhalten'));
    g.u.ablage.daten.set(EMPFANG, JSON.stringify(voll));
    await runde(g);
    const danach = (await empfangLesen(g.u.ablage)).map((e) => e.k);
    expect(danach).toEqual([...voll.filter((_e, i) => i !== 3).map((e) => e.k), k]);
  });

  test('Beschaedigt: Was fuer sich gilt, bleibt; sie haelt keine Zahlung auf', async () => {
    const gut = eintrag(1, 'erhalten');
    const schlecht = [null, 5, [], { ...gut, k: 'x' }, { ...gut, an: 'x' }, { ...gut, von: 1 }, { ...gut, deckung: -1 }, { ...gut, stand: 'bezahlt' }, { ...gut, fehl: 0.5 }, { ...gut, gesendet: 1 }, { ...gut, gesehen: undefined }, { ...gut, zeit: null }];
    const { w, g } = await bezahlt();
    for (const roh of ['{', '5', 'null', JSON.stringify([...schlecht, gut]).padEnd(EMPFANG_MAX * 512 + 1)]) {
      g.u.ablage.daten.set(EMPFANG, roh);
      expect(await empfangLesen(g.u.ablage)).toEqual([]);
    }
    g.u.ablage.daten.set(EMPFANG, JSON.stringify([...schlecht, gut]));
    expect(await empfangLesen(g.u.ablage)).toEqual([gut]);
    await runde(g);
    expect([w.angemeldet.length, await liste(g)]).toEqual([1, ['erhalten', 'angemeldet']]);
  });

  test('Ohne Ablage: Fehler statt still nichts', async () => {
    const { g } = await bezahlt();
    await expect(empfangRunde({ ...g.u, ablage: undefined }, g.wege)).rejects.toThrow('keine Ablage');
  });
});
