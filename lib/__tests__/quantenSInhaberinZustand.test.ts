// Zustand der Inhaberin ohne die Grenze von SecureStore (B4b-4c-2b′,
// lib/quantenSInhaberin.ts): mit Ablage liegt er AES-256-GCM-verschlüsselt dort,
// im SecureStore nur der Anker (Schlüssel, Platz, Hash). Angriffe: Chiffrat
// getauscht, alter Stand zurückgespielt, Anker verändert; Abbruch zwischen
// Platz und Anker; alter Zustand im SecureStore wird übernommen.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { QuantenSFehler, adresseVon, hexZuBits, pubVon } from '../quantenS';
import {
  ZUSTAND_MAX_SECURESTORE,
  ZustandVerloren,
  abholen,
  abschnittHolen,
  apiPruefen,
  beendetAbweisen,
  bestellungAnzeigen,
  bestellungAus,
  einreichen,
  holeJson,
  neu,
  stand,
  stelleLesen,
  validatorSchluessel,
  vergessen,
  zustandAnzeigen,
  zustandLesen,
  zustandSchreiben,
  type Speicher,
  type Umgebung,
} from '../quantenSInhaberin';
import type { KettenStand } from '../quantenS';
import { drbg } from '../quantenSPraepTresor';
import { gesamt, tokenFachLaden, tokenTeil } from '../walletFaecher';

const ANKER = 'aequitas.quantenS.inhaberin.anker';
const ALT = 'aequitas.quantenS.inhaberin.zustand';
const CT = 'aequitas.quantenS.inhaberin.zustand.';

function stelle(b: string) {
  const s = b.repeat(32);
  return { adresse: adresseVon(s), schluessel: pubVon(s) };
}
const STELLEN: [ReturnType<typeof stelle>, ReturnType<typeof stelle>] = [stelle('31'), stelle('32')];

function karte(): Speicher & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, lesen: async (k) => m.get(k) ?? null, schreiben: async (k, v) => void m.set(k, v), loeschen: async (k) => void m.delete(k) };
}

function welt(mitAblage = true, saat = '2f') {
  const speicher = karte();
  const ablage = karte();
  const u: Umgebung = {
    fetchFn: (async () => ({ status: 404, ok: false, text: async () => '' })) as unknown as typeof fetch,
    speicher,
    ...(mitAblage ? { ablage } : {}),
    zufall: drbg(saat.repeat(32)),
    apiBasis: 'https://knoten.test/api',
    warten: async () => {},
    jetzt: () => 1_800_000_000_000,
  };
  return { u, speicher, ablage };
}

describe('B4b-4c-2b′: Zustand der Inhaberin verschlüsselt in der Ablage', () => {
  test('großes n passt; SecureStore hält nur den Anker; y steht nirgends im Klartext', async () => {
    const w = welt();
    await neu(w.u, 4096, 16, STELLEN);
    const z = (await zustandLesen(w.u))!;
    expect(z.n).toBe(4096);
    expect([...w.speicher.m.keys()].sort()).toEqual([ANKER, 'aequitas.quantenS.inhaberin.schluessel']);
    for (const v of w.speicher.m.values()) expect(v.length).toBeLessThanOrEqual(ZUSTAND_MAX_SECURESTORE);
    expect([...w.ablage.m.keys()]).toEqual([CT + 0]);
    const y = hexZuBits(z.y, z.n);
    expect(w.ablage.m.get(CT + 0)!).not.toContain(z.y);
    expect(y).toHaveLength(4096);
  });

  test('jedes Schreiben wechselt den Platz; der alte wird gelöscht', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    expect(JSON.parse(w.speicher.m.get(ANKER)!).platz).toBe(0);
    // vergessen ist erlaubt (kein Token angenommen); danach neu: wieder Platz 0, neuer Schlüssel.
    const key1 = JSON.parse(w.speicher.m.get(ANKER)!).key;
    await vergessen(w.u);
    expect(w.speicher.m.size + w.ablage.m.size).toBe(0);
    await neu(w.u, 64, 2, STELLEN);
    expect(JSON.parse(w.speicher.m.get(ANKER)!).key).not.toBe(key1);
  });

  test('Missbrauch: Chiffrat getauscht, alter Stand zurückgespielt, Anker verändert -- abgewiesen', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const ct0 = w.ablage.m.get(CT + 0)!;
    const anker0 = w.speicher.m.get(ANKER)!;
    const z = (await zustandLesen(w.u))!;
    // 1. Bit im Chiffrat gekippt.
    w.ablage.m.set(CT + 0, (ct0[0] === '0' ? '1' : '0') + ct0.slice(1));
    await expect(zustandLesen(w.u)).rejects.toThrow('ausgetauscht');
    // 2. Fremdes Chiffrat (andere Welt) mit passendem Hash im Anker, aber falschem Schlüssel.
    const f = welt(true, '3e');
    await neu(f.u, 64, 2, STELLEN);
    w.ablage.m.set(CT + 0, f.ablage.m.get(CT + 0)!);
    w.speicher.m.set(ANKER, JSON.stringify({ ...JSON.parse(anker0), hash: JSON.parse(f.speicher.m.get(ANKER)!).hash }));
    await expect(zustandLesen(w.u)).rejects.toThrow('ausgetauscht');
    // 3. Anker kaputt.
    w.speicher.m.set(ANKER, '{"key":"00","platz":0}');
    await expect(zustandLesen(w.u)).rejects.toThrow('Anker');
    w.speicher.m.set(ANKER, JSON.stringify({ ...JSON.parse(anker0), key: '00' }));
    await expect(zustandLesen(w.u)).rejects.toThrow('Anker');
    w.speicher.m.set(ANKER, JSON.stringify({ ...JSON.parse(anker0), mehr: 1 }));
    await expect(zustandLesen(w.u)).rejects.toThrow('Anker');
    // 4. Wieder heil: liest genau den alten Stand.
    w.ablage.m.set(CT + 0, ct0);
    w.speicher.m.set(ANKER, anker0);
    expect(await zustandLesen(w.u)).toEqual(z);
  });

  test('Missbrauch: alter Stand wird zurückgespielt -- der Hash im Anker passt nicht', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const alt0 = w.ablage.m.get(CT + 0)!;
    // Ein zweites Schreiben (wie beim Abholen oder Einlösen).
    const z = (await zustandLesen(w.u))!;
    await zustandSchreiben(w.u, { ...z, z: 1 });
    expect(JSON.parse(w.speicher.m.get(ANKER)!).platz).toBe(1);
    expect(w.ablage.m.has(CT + 0)).toBe(false);
    // Der Angreifer legt den alten Stand in den neuen Platz.
    w.ablage.m.set(CT + 1, alt0);
    await expect(zustandLesen(w.u)).rejects.toThrow('ausgetauscht');
    // Noch einmal geschrieben: wieder Platz 0 -- jetzt passt der alte Stand sogar zum Platz (gleicher Schlüssel,
    // gleiche Domäne). Nur der Hash im Anker hält ihn auf.
    await zustandSchreiben(w.u, { ...z, z: 0 });
    expect(JSON.parse(w.speicher.m.get(ANKER)!).platz).toBe(0);
    w.ablage.m.set(CT + 0, alt0);
    await expect(zustandLesen(w.u)).rejects.toThrow('ausgetauscht');
  });

  test('Abbruch zwischen neuem Platz und Anker: der alte Stand gilt weiter', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const z = (await zustandLesen(w.u))!;
    const schreiben = w.speicher.schreiben;
    w.u.speicher = { ...w.speicher, schreiben: async (k, v, g) => (k === ANKER ? Promise.reject(new Error('Absturz')) : schreiben(k, v, g)) };
    await expect(zustandSchreiben(w.u, { ...z, z: 1 })).rejects.toThrow('Absturz');
    w.u.speicher = w.speicher;
    expect(await zustandLesen(w.u)).toEqual(z);
  });

  test('alter Zustand im SecureStore wird gelesen und beim nächsten Schreiben übernommen', async () => {
    const a = welt(false);
    await neu(a.u, 64, 2, STELLEN);
    const roh = a.speicher.m.get(ALT)!;
    const w = welt();
    w.speicher.m.set(ALT, roh);
    w.speicher.m.set('aequitas.quantenS.inhaberin.schluessel', a.speicher.m.get('aequitas.quantenS.inhaberin.schluessel')!);
    const z = (await zustandLesen(w.u))!;
    expect(z).toEqual(JSON.parse(roh));
    expect((await zustandAnzeigen(w.u))!.n).toBe(64);
    await zustandSchreiben(w.u, { ...z, z: 0 });
    expect(w.speicher.m.has(ALT)).toBe(false);
    expect((await zustandLesen(w.u))!.z).toBe(0);
  });

  // Ein Speicher, dessen Löschen unter den Namen in klemmt scheitert und wirft
  // (wie sicherSpeicher, wenn das Nachlesen den Eintrag noch findet, OFFEN Nr. 71).
  function klemmend(w: ReturnType<typeof welt>, klemmt: Set<string>): void {
    const echt = w.speicher.loeschen;
    w.speicher.loeschen = async (k) => {
      if (klemmt.has(k)) throw new Error('Eintrag im Geraet nicht geloescht');
      return echt(k);
    };
  }

  test('Nr. 71: bleibt die alte Form beim Schreiben liegen, gilt der neue Stand und es wirft nicht', async () => {
    const a = welt(false);
    await neu(a.u, 64, 2, STELLEN);
    const roh = a.speicher.m.get(ALT)!;
    const w = welt();
    w.speicher.m.set(ALT, roh);
    klemmend(w, new Set([ALT]));
    const z = (await zustandLesen(w.u))!;
    await zustandSchreiben(w.u, { ...z, z: 0 });
    expect(w.speicher.m.get(ALT)).toBe(roh);
    expect((await zustandLesen(w.u))!.z).toBe(0);
  });

  test('Missbrauch (Nr. 71): klemmt beim Vergessen die alte Form, wirft es vor dem Anker; der neue Stand gilt weiter, die alte Form kommt nicht zurück', async () => {
    const a = welt(false);
    await neu(a.u, 64, 2, STELLEN);
    const roh = a.speicher.m.get(ALT)!;
    const w = welt();
    w.speicher.m.set(ALT, roh);
    klemmend(w, new Set([ALT]));
    const z = (await zustandLesen(w.u))!;
    await zustandSchreiben(w.u, { ...z, z: 0 });
    await expect(vergessen(w.u)).rejects.toThrow('nicht geloescht');
    expect(w.speicher.m.has(ANKER)).toBe(true);
    expect((await zustandLesen(w.u))!.z).toBe(0);
  });

  test('Missbrauch (Nr. 71): klemmt beim Vergessen der Anker, wirft es; die Plätze bleiben, der Stand gilt weiter', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const vorher = await zustandLesen(w.u);
    klemmend(w, new Set([ANKER]));
    await expect(vergessen(w.u)).rejects.toThrow('nicht geloescht');
    expect(w.ablage.m.has(CT + 0)).toBe(true);
    expect(await zustandLesen(w.u)).toEqual(vorher);
  });

  test('Nr. 136: scheitert das Löschen des anderen Platzes, gilt der neue Stand und es wirft nicht; das nächste Schreiben überschreibt den Platz', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const z0 = (await zustandLesen(w.u))!;
    const echt = w.ablage.loeschen;
    w.ablage.loeschen = async (k) => {
      if (k === CT + 0) throw new Error('Ablage nicht beschreibbar');
      return echt(k);
    };
    await zustandSchreiben(w.u, { ...z0, z: 0 });
    expect(JSON.parse(w.speicher.m.get(ANKER)!).platz).toBe(1);
    expect(w.ablage.m.has(CT + 0)).toBe(true);
    expect((await zustandLesen(w.u))!.z).toBe(0);
    w.ablage.loeschen = echt;
    await zustandSchreiben(w.u, { ...z0, z: 1 });
    expect(JSON.parse(w.speicher.m.get(ANKER)!).platz).toBe(0);
    expect([...w.ablage.m.keys()]).toEqual([CT + 0]);
    expect((await zustandLesen(w.u))!.z).toBe(1);
  });

  test('Missbrauch (Nr. 136): der liegengebliebene Platz lässt sich nicht zurückspielen', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const z0 = (await zustandLesen(w.u))!;
    w.ablage.loeschen = async () => {
      throw new Error('Ablage nicht beschreibbar');
    };
    await zustandSchreiben(w.u, { ...z0, z: 0 });
    // Der alte Platz liegt noch da. Zeigt der Anker auf ihn, passt der Hash
    // nicht: Er gilt nicht.
    const anker1 = JSON.parse(w.speicher.m.get(ANKER)!);
    w.speicher.m.set(ANKER, JSON.stringify({ ...anker1, platz: 0 }));
    await expect(zustandLesen(w.u)).rejects.toThrow('ausgetauscht');
    w.speicher.m.set(ANKER, JSON.stringify(anker1));
    expect((await zustandLesen(w.u))!.z).toBe(0);
  });

  test('defekter Zufall: kein Zustand mit kurzem Schlüssel oder Nonce', async () => {
    for (const kaputt of [32, 12]) {
      const w = welt();
      const z0 = w.u.zufall;
      w.u.zufall = (n) => (n === kaputt ? z0(n).slice(1) : z0(n));
      await expect(zustandSchreiben(w.u, { n: 64, v: 2, y: '00'.repeat(8), stellen: [STELLEN[0].adresse, STELLEN[1].adresse], stellenSchluessel: [STELLEN[0].schluessel, STELLEN[1].schluessel] })).rejects.toThrow('Zufall');
      expect(w.speicher.m.size + w.ablage.m.size).toBe(0);
    }
  });

  test('ohne Ablage bleibt die Grenze von SecureStore', async () => {
    const w = welt(false);
    await expect(neu(w.u, 4096, 16, STELLEN)).rejects.toThrow('n zu gross fuer den Speicher dieses Geraets');
    expect(w.speicher.m.size).toBe(0); // abgewiesen, bevor etwas geschrieben wird
    await neu(w.u, 64, 2, STELLEN);
    expect(w.speicher.m.has(ALT)).toBe(true);
    expect(w.speicher.m.has(ANKER)).toBe(false);
  });

  // Android: expo-secure-store gibt null zurück und löscht einen Eintrag, den
  // es nicht mehr entschlüsseln kann (etwa nach einer Wiederherstellung aus
  // der Sicherung). Dann fehlt der Anker, das Chiffrat liegt noch in der Ablage.
  test('Missbrauch: Anker fehlt, Chiffrat liegt noch in der Ablage -- nicht lesbar, nie „keine Bestellung“, keine Summe', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    expect(await zustandAnzeigen(w.u)).toMatchObject({ n: 64 });
    const ct0 = w.ablage.m.get(CT + 0)!;
    w.speicher.m.delete(ANKER);
    await expect(zustandAnzeigen(w.u)).rejects.toThrow('nicht lesbar');
    const nieGefragt = jest.fn(async () => ({ ok: false, grund: 'netz' }) as const);
    const f = await tokenFachLaden(() => zustandAnzeigen(w.u), nieGefragt);
    expect(f).toEqual({ art: 'unlesbar' });
    expect(gesamt([5, tokenTeil(f)])).toBeNull();
    expect(nieGefragt).not.toHaveBeenCalled();
    // Ebenso, wenn der Rest auf Platz 1 liegt.
    w.ablage.m.delete(CT + 0);
    w.ablage.m.set(CT + 1, ct0);
    await expect(zustandAnzeigen(w.u)).rejects.toThrow('nicht lesbar');
    // zustandLesen bleibt bei null. vergessen räumt den Rest nur mit
    // verlorenAufraeumen auf; ohne die Option wirft es und löscht nichts.
    expect(await zustandLesen(w.u)).toBeNull();
    await expect(vergessen(w.u)).rejects.toThrow('nicht lesbar');
    await expect(vergessen(w.u, {})).rejects.toThrow('nicht lesbar');
    expect(w.ablage.m.get(CT + 1)).toBe(ct0);
    await vergessen(w.u, { verlorenAufraeumen: true });
    expect(w.ablage.m.size).toBe(0);
    expect(await zustandAnzeigen(w.u)).toBeNull();
  });

  test('Missbrauch (H1 der Prüfung von #207): fehlt der Anker erst nach dem Laden der Seite, löscht vergessen ohne die Option nichts', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    w.speicher.m.delete(ANKER);
    const speicherVorher = new Map(w.speicher.m);
    const ablageVorher = new Map(w.ablage.m);
    await expect(vergessen(w.u)).rejects.toThrow('nicht lesbar');
    await expect(vergessen(w.u, { verlorenAufraeumen: false })).rejects.toThrow('nicht lesbar');
    expect(w.speicher.m).toEqual(speicherVorher);
    expect(w.ablage.m).toEqual(ablageVorher);
  });

  test('ohne Anker und ohne Rest geht vergessen auch ohne die Option, ebenso ohne Ablage', async () => {
    await expect(vergessen(welt().u)).resolves.toBeUndefined();
    await expect(vergessen(welt(false).u)).resolves.toBeUndefined();
  });

  test('nach einem Rest ohne Anker: eine neue Bestellung überschreibt ihn und ist lesbar', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    w.speicher.m.delete(ANKER);
    await expect(zustandAnzeigen(w.u)).rejects.toThrow('nicht lesbar');
    await neu(w.u, 64, 2, STELLEN);
    expect(await zustandAnzeigen(w.u)).toMatchObject({ n: 64 });
    expect([...w.ablage.m.keys()]).toEqual([CT + 0]);
  });

  test('ohne Anker und ohne Rest: keine Bestellung; ohne Ablage wie bisher', async () => {
    expect(await zustandAnzeigen(welt().u)).toBeNull();
    const ohne = welt(false);
    expect(await zustandAnzeigen(ohne.u)).toBeNull();
    await neu(ohne.u, 64, 2, STELLEN);
    expect(await zustandAnzeigen(ohne.u)).toMatchObject({ n: 64 });
  });

  test('scheitert beim Vergessen das Löschen eines Platzes nach dem Anker, ist der Rest nicht lesbar; ein zweites Vergessen räumt nur mit verlorenAufraeumen auf', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const loeschen = w.ablage.loeschen;
    w.ablage.loeschen = async (k) => {
      if (k === CT + 0) throw new Error('Ablage');
      return loeschen(k);
    };
    await expect(vergessen(w.u)).rejects.toThrow('Ablage');
    expect(w.speicher.m.has(ANKER)).toBe(false);
    await expect(zustandAnzeigen(w.u)).rejects.toThrow('nicht lesbar');
    w.ablage.loeschen = loeschen;
    await expect(vergessen(w.u)).rejects.toThrow('nicht lesbar');
    expect(w.ablage.m.has(CT + 0)).toBe(true);
    await vergessen(w.u, { verlorenAufraeumen: true });
    expect(await zustandAnzeigen(w.u)).toBeNull();
  });
});

// Nr. 139: Der Anker liegt in expo-secure-store (iOS: Schlüsselbund), die
// Chiffrate liegen in der Ablage (AsyncStorage). Unter iOS bleibt der Anker
// nach dem Löschen der App stehen, die Ablage nicht. Nach einer Neuinstallation
// steht also der Anker ohne Chiffrat; ebenso bei einem beschädigten Anker. Der
// Zustand ist dann nicht wiederherzustellen (ZustandVerloren). vergessen räumt
// ihn nur mit verlorenAufraeumen auf, ohne die Kette zu fragen. Ein Lesefehler
// des Speichers selbst ist nie ZustandVerloren und löscht nie etwas.
describe('Nr. 139: Zustand nachweislich nicht wiederherzustellen', () => {
  const ANKER_FORMEN: [string, (anker: string) => string][] = [
    ['kein JSON', () => 'kaputt'],
    ['falsche Form', () => '{"key":"00","platz":0}'],
    ['fremder Schlüssel (Hash passt, Entschlüsseln scheitert)', (a) => JSON.stringify({ ...JSON.parse(a), key: 'ab'.repeat(32) })],
    ['Hash passt nicht zum Chiffrat', (a) => JSON.stringify({ ...JSON.parse(a), hash: 'cd'.repeat(32) })],
  ];

  function nieGefragt(w: ReturnType<typeof welt>) {
    const f = jest.fn(async () => ({ status: 404, ok: false, text: async () => '' }));
    w.u.fetchFn = f as unknown as typeof fetch;
    return f;
  }

  test('iOS nach Neuinstallation: Anker steht, Ablage leer -- ZustandVerloren; vergessen nur mit der Option, danach geht eine neue Bestellung', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    w.ablage.m.clear();
    const kette = nieGefragt(w);
    await expect(zustandLesen(w.u)).rejects.toBeInstanceOf(ZustandVerloren);
    await expect(zustandAnzeigen(w.u)).rejects.toThrow('beschaedigt oder ausgetauscht');
    const f = await tokenFachLaden(() => zustandAnzeigen(w.u), jest.fn());
    expect(f).toEqual({ art: 'unlesbar' });
    // Ohne Vergessen geht keine neue Bestellung: neu liest denselben Zustand.
    await expect(neu(w.u, 64, 2, STELLEN)).rejects.toBeInstanceOf(ZustandVerloren);
    // Ohne die Option wirft vergessen und löscht nichts.
    const speicherVorher = new Map(w.speicher.m);
    await expect(vergessen(w.u)).rejects.toBeInstanceOf(ZustandVerloren);
    await expect(vergessen(w.u, {})).rejects.toBeInstanceOf(ZustandVerloren);
    await expect(vergessen(w.u, { verlorenAufraeumen: false })).rejects.toBeInstanceOf(ZustandVerloren);
    expect(w.speicher.m).toEqual(speicherVorher);
    // Mit der Option: alles weg, ohne die Kette zu fragen.
    await vergessen(w.u, { verlorenAufraeumen: true });
    expect(w.speicher.m.size + w.ablage.m.size).toBe(0);
    expect(kette).not.toHaveBeenCalled();
    expect(await zustandAnzeigen(w.u)).toBeNull();
    await neu(w.u, 64, 2, STELLEN);
    expect(await zustandAnzeigen(w.u)).toMatchObject({ n: 64 });
  });

  test.each(ANKER_FORMEN)('Anker beschädigt (%s): ZustandVerloren; ohne die Option bleibt alles, mit ihr ist alles weg', async (_was, kaputt) => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    w.speicher.m.set(ANKER, kaputt(w.speicher.m.get(ANKER)!));
    const kette = nieGefragt(w);
    await expect(zustandLesen(w.u)).rejects.toBeInstanceOf(ZustandVerloren);
    const speicherVorher = new Map(w.speicher.m);
    const ablageVorher = new Map(w.ablage.m);
    await expect(vergessen(w.u)).rejects.toBeInstanceOf(ZustandVerloren);
    expect(w.speicher.m).toEqual(speicherVorher);
    expect(w.ablage.m).toEqual(ablageVorher);
    await vergessen(w.u, { verlorenAufraeumen: true });
    expect(w.speicher.m.size + w.ablage.m.size).toBe(0);
    expect(kette).not.toHaveBeenCalled();
  });

  test('Chiffrat getauscht (ein Bit gekippt): ZustandVerloren, mit der Option aufgeräumt', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const ct0 = w.ablage.m.get(CT + 0)!;
    w.ablage.m.set(CT + 0, (ct0[0] === '0' ? '1' : '0') + ct0.slice(1));
    await expect(zustandLesen(w.u)).rejects.toBeInstanceOf(ZustandVerloren);
    await expect(vergessen(w.u)).rejects.toThrow('ausgetauscht');
    expect(w.speicher.m.has(ANKER)).toBe(true);
    await vergessen(w.u, { verlorenAufraeumen: true });
    expect(w.speicher.m.size + w.ablage.m.size).toBe(0);
  });

  test('Missbrauch: ein Lesefehler des Speichers ist nie ZustandVerloren -- auch mit der Option wird nichts gelöscht', async () => {
    // Schlüsselbund gesperrt: das Lesen des Ankers wirft.
    const a = welt();
    await neu(a.u, 64, 2, STELLEN);
    const speicherA = new Map(a.speicher.m);
    const ablageA = new Map(a.ablage.m);
    a.u.speicher = { ...a.speicher, lesen: async (k) => (k === ANKER ? Promise.reject(new Error('Schluesselbund gesperrt')) : a.speicher.lesen(k)) };
    const fa = await vergessen(a.u, { verlorenAufraeumen: true }).catch((e: unknown) => e);
    expect(fa).toEqual(new Error('Schluesselbund gesperrt'));
    expect(fa).not.toBeInstanceOf(ZustandVerloren);
    expect(a.speicher.m).toEqual(speicherA);
    expect(a.ablage.m).toEqual(ablageA);
    a.u.speicher = a.speicher;
    expect(await zustandAnzeigen(a.u)).toMatchObject({ n: 64 });

    // Die Ablage wirft beim Lesen des Chiffrats.
    const b = welt();
    await neu(b.u, 64, 2, STELLEN);
    const speicherB = new Map(b.speicher.m);
    const ablageB = new Map(b.ablage.m);
    b.u.ablage = { ...b.ablage, lesen: async () => Promise.reject(new Error('Ablage nicht lesbar')) };
    const fb = await vergessen(b.u, { verlorenAufraeumen: true }).catch((e: unknown) => e);
    expect(fb).toEqual(new Error('Ablage nicht lesbar'));
    expect(fb).not.toBeInstanceOf(ZustandVerloren);
    expect(b.speicher.m).toEqual(speicherB);
    expect(b.ablage.m).toEqual(ablageB);

    // Der Zustand liegt in der Ablage, aber die Umgebung hat keine: kein ZustandVerloren.
    const c = welt();
    await neu(c.u, 64, 2, STELLEN);
    const ohne = welt(false);
    for (const [k, v] of c.speicher.m) ohne.speicher.m.set(k, v);
    const fc = await vergessen(ohne.u, { verlorenAufraeumen: true }).catch((e: unknown) => e);
    expect(fc).toBeInstanceOf(QuantenSFehler);
    expect(fc).not.toBeInstanceOf(ZustandVerloren);
    expect(ohne.speicher.m).toEqual(c.speicher.m);
  });

  test('Missbrauch: ein lesbarer Zustand mit Token auf der Kette bleibt auch mit der Option geschützt', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const K = 'ab'.repeat(32);
    await zustandSchreiben(w.u, { ...(await zustandLesen(w.u))!, k: K });
    const kette = jest.fn(async (url: string) =>
      url === `https://knoten.test/api/quanten-w/note?k=${K}`
        ? { status: 200, ok: true, text: async () => JSON.stringify({ k: K }) }
        : { status: 404, ok: false, text: async () => '' },
    );
    w.u.fetchFn = kette as unknown as typeof fetch;
    const speicherVorher = new Map(w.speicher.m);
    const ablageVorher = new Map(w.ablage.m);
    await expect(vergessen(w.u, { verlorenAufraeumen: true })).rejects.toThrow('steht noch auf der Kette');
    await expect(vergessen(w.u)).rejects.toThrow('steht noch auf der Kette');
    expect(kette).toHaveBeenCalledTimes(2);
    expect(w.speicher.m).toEqual(speicherVorher);
    expect(w.ablage.m).toEqual(ablageVorher);
    // Steht er nicht mehr auf der Kette, geht vergessen wie bisher.
    w.u.fetchFn = (async () => ({ status: 404, ok: false, text: async () => '' })) as unknown as typeof fetch;
    await vergessen(w.u);
    expect(w.speicher.m.size + w.ablage.m.size).toBe(0);
  });

  test('ZustandVerloren ist ein QuantenSFehler: bestehende Fänge behandeln ihn wie bisher', () => {
    expect(new ZustandVerloren('x')).toBeInstanceOf(QuantenSFehler);
  });
});

// Nr. 140 Teil 1: Die Gruende, aus denen Zustand oder Bestellung nicht zu lesen
// sind, tragen einen festen Code; die Token-Seite zeigt dazu den Text der
// Sprache. Die Meldung selbst bleibt, wie sie war.
describe('Nr. 140 Teil 1: feste Codes der Lesefehler', () => {
  async function codeVon(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return `kein QuantenSFehler: ${String(e)}`;
      return e.code;
    }
    return 'kein Fehler';
  }

  test('Anker beschädigt: anker_beschaedigt (kein JSON und falsche Form)', async () => {
    const w = welt();
    w.speicher.m.set(ANKER, 'kaputt');
    expect(await codeVon(zustandLesen(w.u))).toBe('anker_beschaedigt');
    w.speicher.m.set(ANKER, '{"key":"00","platz":0}');
    expect(await codeVon(zustandAnzeigen(w.u))).toBe('anker_beschaedigt');
  });

  test('Chiffrat fehlt, ist getauscht oder lässt sich nicht entschlüsseln: chiffrat_ausgetauscht', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const anker = w.speicher.m.get(ANKER)!;
    w.speicher.m.set(ANKER, JSON.stringify({ ...JSON.parse(anker), key: 'ab'.repeat(32) }));
    expect(await codeVon(zustandLesen(w.u))).toBe('chiffrat_ausgetauscht');
    w.speicher.m.set(ANKER, anker);
    w.ablage.m.delete(CT + 0);
    expect(await codeVon(zustandAnzeigen(w.u))).toBe('chiffrat_ausgetauscht');
  });

  test('Anker fehlt, Rest liegt in der Ablage: rest_ohne_anker (Anzeige und Vergessen ohne Option)', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    w.speicher.m.delete(ANKER);
    expect(await codeVon(zustandAnzeigen(w.u))).toBe('rest_ohne_anker');
    expect(await codeVon(vergessen(w.u))).toBe('rest_ohne_anker');
    expect(w.ablage.m.has(CT + 0)).toBe(true);
  });

  test('Zustand ohne lesbare Form (alte Form im SecureStore): zustand_unlesbar', async () => {
    const w = welt(false);
    w.speicher.m.set(ALT, 'kaputt');
    expect(await codeVon(zustandLesen(w.u))).toBe('zustand_unlesbar');
    w.speicher.m.set(ALT, '{"n":1}');
    expect(await codeVon(zustandAnzeigen(w.u))).toBe('zustand_unlesbar');
  });

  test('Anker steht, aber keine Ablage: keine_ablage', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const { ablage: _weg, ...ohne } = w.u;
    expect(await codeVon(zustandAnzeigen(ohne))).toBe('keine_ablage');
  });

  test('Schlüssel der Inhaberin fehlt: kein_schluessel (Bestellung)', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    w.speicher.m.delete('aequitas.quantenS.inhaberin.schluessel');
    expect(await codeVon(bestellungAnzeigen(w.u))).toBe('kein_schluessel');
  });

  test('Missbrauch: andere Fehler tragen keinen Code, ein Lesefehler des Speichers bleibt, wie er ist', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    expect(await codeVon(neu(w.u, 64, 2, STELLEN))).toBeUndefined();
    w.speicher.lesen = async () => {
      throw new Error('Schluesselbund gesperrt');
    };
    expect(await codeVon(zustandAnzeigen(w.u))).toBe('kein QuantenSFehler: Error: Schluesselbund gesperrt');
  });

  // Prüfung von App #211, N1: Ein Code an einer fremden Stelle zeigte einen
  // falschen Grund in der Sprache der App und machte keinen Test rot.
  async function fehlerVon(p: Promise<unknown>): Promise<{ code: string | undefined; meldung: string }> {
    try {
      await p;
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return { code: `kein QuantenSFehler: ${String(e)}`, meldung: '' };
      return { code: e.code, meldung: e.message };
    }
    return { code: 'kein Fehler', meldung: '' };
  }

  test('Missbrauch (N1 der Prüfung von #211): Vergessen eines Tokens auf der Kette trägt keinen Code', async () => {
    const w = welt();
    await neu(w.u, 64, 2, STELLEN);
    const K = 'ab'.repeat(32);
    await zustandSchreiben(w.u, { ...(await zustandLesen(w.u))!, k: K });
    w.u.fetchFn = (async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ k: K }) })) as unknown as typeof fetch;
    expect(await fehlerVon(vergessen(w.u))).toEqual({ code: undefined, meldung: 'der Token steht noch auf der Kette -- erst einloesen' });
  });

  test('Missbrauch (N1 der Prüfung von #211): Abholen ohne Bestellung trägt keinen Code', async () => {
    const w = welt();
    const v = [{ adresse: '0x' + '11'.repeat(20), api: 'https://validator.test/api' }];
    expect(await fehlerVon(abholen(w.u, 'ab'.repeat(32), v))).toEqual({ code: undefined, meldung: 'erst eine Bestellung anlegen' });
  });

  test('Missbrauch (N1 der Prüfung von #211): ein Formfehler aus lib/quantenS.ts trägt keinen Code', async () => {
    expect(await fehlerVon((async () => hexZuBits('zz', 8))())).toEqual({ code: undefined, meldung: 'Bits: Form' });
  });

  // Liest die Argumente eines Aufrufs als Quelltext, ab der Stelle nach der
  // öffnenden Klammer. Beachtet runde, eckige und geschweifte Klammern, Texte
  // in ' und " und Vorlagen in ` mit ${...} (auch verschachtelt).
  function argumente(q: string, i: number): string[] {
    const args: string[] = [];
    const stapel: string[] = [];
    let anfang = i;
    for (; i < q.length; i++) {
      const c = q[i];
      if (stapel[stapel.length - 1] === '`') {
        if (c === '\\') i++;
        else if (c === '`') stapel.pop();
        else if (c === '$' && q[i + 1] === '{') {
          stapel.push('}');
          i++;
        }
      } else if (c === "'" || c === '"') {
        for (i++; i < q.length && q[i] !== c; i++) if (q[i] === '\\') i++;
      } else if (c === '`') stapel.push('`');
      else if (c === '(') stapel.push(')');
      else if (c === '[') stapel.push(']');
      else if (c === '{') stapel.push('}');
      else if (stapel.length === 0 && (c === ',' || c === ')')) {
        const arg = q.slice(anfang, i).trim();
        if (arg !== '' || c === ',') args.push(arg);
        if (c === ')') return args;
        anfang = i + 1;
      } else if (c === ')' || c === ']' || c === '}') stapel.pop();
    }
    throw new Error('Aufruf ohne schließende Klammer');
  }
  const zeileBei = (q: string, i: number) => q.slice(q.lastIndexOf('\n', i) + 1, q.indexOf('\n', i) < 0 ? q.length : q.indexOf('\n', i)).trim();
  // Eine Zeile, die mit // oder * beginnt, ist ein Kommentar und enthält keinen Aufruf.
  const imKommentar = (q: string, i: number) => /^(\/\/|\*|\/\*)/.test(zeileBei(q, i));

  test('argumente liest Texte, Vorlagen mit ${...} und Klammern richtig', () => {
    const a = (q: string) => argumente(q, q.indexOf('(') + 1);
    expect(a("f('a, b', 'c')")).toEqual(["'a, b'", "'c'"]);
    expect(a('f(`HTTP ${s}${g ? `: ${g}` : \'\'}`)')).toEqual(['`HTTP ${s}${g ? `: ${g}` : \'\'}`']);
    expect(a("f(x(1, 2), [3, 4], { a: 5, b: ')' })")).toEqual(['x(1, 2)', '[3, 4]', "{ a: 5, b: ')' }"]);
    expect(a("f('x', ('anker_' + 'beschaedigt') as QuantenSCode)")).toEqual(["'x'", "('anker_' + 'beschaedigt') as QuantenSCode"]);
    expect(a('f()')).toEqual([]);
  });

  test('Missbrauch (N1 der Prüfung von #211, #212, #213 und #214, H3 von #214): Code und Art entstehen nur an den bekannten Stellen', () => {
    // Durchsucht alle .ts- und .tsx-Dateien der App ab dem Wurzelordner, außer
    // in den Ordnern node_modules, __tests__ (Tests), vendor, docs, store,
    // assets, patches, .git und .expo (von Expo erzeugt). Andere Ordner mit
    // einem Punkt am Anfang durchsucht er mit. Festgehalten wird jeweils die
    // ganze Zeile:
    // 1. jede Zeile mit einem der sechs Code-Wörter, gleich wie es dort steht
    //    (in einfachen, doppelten oder schrägen Anführungszeichen, in einer
    //    Konstanten, mitten in einer Meldung oder einem Kommentar);
    // 2. jede Zeile mit QuantenSCode, also auch jede Umwandlung „as QuantenSCode“;
    // 3. jeder Aufruf von new QuantenSFehler, new ZustandVerloren, new
    //    AusgabeGescheitert, new AusgabeVerloren und super mit einem zweiten
    //    Argument;
    // 4. jede Zeile außerhalb eines Kommentars, in der QuantenSFehler oder
    //    ZustandVerloren anders steht als nach new oder instanceof oder als
    //    Name in einem Import ohne „as“: die Erklärung einer Klasse, eine
    //    Unterklasse (extends), ein anderer Name für die Klasse
    //    (const F = QuantenSFehler, import … as F), ein Zugriff über ein
    //    Modul (m.QuantenSFehler) oder eine Übergabe als Wert;
    // 5. jede Zeile mit QuantenSArt;
    // 6. jede Stelle, die einem fertigen Objekt eine Eigenschaft anhängt:
    //    Object.assign, Object.defineProperty, Object.defineProperties,
    //    Object.setPrototypeOf, Reflect.set, Reflect.defineProperty (auch als
    //    Object['assign'] oder Reflect['set'], auch ohne Aufruf, etwa als
    //    Wert) oder eine Zuweisung an art oder code (auch als ['art'] und mit
    //    ??=, ||= oder &&=). Gesucht wird im ganzen Text, auch über
    //    Zeilenumbrüche hinweg; festgehalten wird die Zeile, in der die
    //    Stelle beginnt. Ein Schlüssel in einer Variablen (e[k] = …) fällt
    //    nicht auf.
    // Dazu muss in lib/quantenSInhaberin.ts jeder Aufruf von fehler und
    // verloren als erstes Argument einen festen Text haben und als zweites
    // einen festen Text (nie eine Variable, Verkettung oder Umwandlung): bei
    // fehler eine der sieben Arten oder einen der sechs Codes (Nr. 140 Teil
    // 2), bei verloren einen der Codes. Jeder dieser Aufrufe steht mit seiner
    // Meldung und seiner Art oder seinem Code in der Liste der Paare. Ein
    // neuer Weg zu einem Code oder einer Art über eine dieser Stellen ändert
    // eine der Listen, auch ein Code oder eine Art, die jemand erst an ein
    // fertiges Fehlerobjekt hängt (Liste 6), und eine Stelle, die ihre Art
    // wechselt, auch gegenläufig mit einer anderen (Liste der Paare). Haben
    // mehrere Stellen dieselbe Meldung mit verschiedenen Arten, ändert ein
    // Tausch der Arten unter ihnen die Liste der Paare nicht. Solche Gruppen
    // sind darum eigens festgehalten; heute gibt es nur die drei Stellen in
    // httpFehler, und deren Arten prüft der Test „N2 der Prüfung von #214“.
    const codes = ['anker_beschaedigt', 'chiffrat_ausgetauscht', 'rest_ohne_anker', 'zustand_unlesbar', 'keine_ablage', 'kein_schluessel'];
    const wort = new RegExp(`(?<![A-Za-z0-9_])(${codes.join('|')})(?![A-Za-z0-9_])`);
    const ANHAENGEN =
      /Object\s*(?:\.\s*|\[\s*['"`])(?:assign|defineProperty|defineProperties|setPrototypeOf)(?![A-Za-z0-9_$])|Reflect\s*(?:\.\s*|\[\s*['"`])(?:set|defineProperty)(?![A-Za-z0-9_$])|\.\s*(?:art|code)\s*(?:\?\?|\|\||&&)?=(?!=)|\[\s*['"`](?:art|code)['"`]\s*\]\s*(?:\?\?|\|\||&&)?=(?!=)/g;
    const wurzel = join(__dirname, '..', '..');
    const aussen = new Set(['node_modules', '__tests__', 'vendor', 'docs', 'store', 'assets', 'patches', '.git', '.expo']);
    function dateien(ordner: string): string[] {
      const liste: string[] = [];
      for (const e of readdirSync(join(wurzel, ordner), { withFileTypes: true })) {
        const pfad = ordner === '' ? e.name : `${ordner}/${e.name}`;
        if (e.isDirectory()) {
          if (!aussen.has(e.name)) liste.push(...dateien(pfad));
        } else if (/\.tsx?$/.test(e.name)) {
          liste.push(pfad);
        }
      }
      return liste;
    }
    const alle = dateien('');
    // Die Suche reicht über die Ordner, in denen heute Code liegt, hinaus.
    expect(alle).toContain('lib/quantenSInhaberin.ts');
    expect(alle).toContain('app/quanten-token.tsx');
    const mitCode: string[] = [];
    const mitTyp: string[] = [];
    const mitArtTyp: string[] = [];
    const anhaengen: string[] = [];
    const zweitesArgument: string[] = [];
    const klasseSonst = new Set<string>();
    for (const datei of alle) {
      const q = readFileSync(join(wurzel, datei), 'utf8');
      for (const zeile of q.split('\n')) {
        for (const m of zeile.matchAll(new RegExp(wort.source, 'g'))) mitCode.push(`${datei}|${zeile.trim()}|${m[1]}`);
        if (/(?<![A-Za-z0-9_])QuantenSCode(?![A-Za-z0-9_])/.test(zeile)) mitTyp.push(`${datei}|${zeile.trim()}`);
        if (/(?<![A-Za-z0-9_])QuantenSArt(?![A-Za-z0-9_])/.test(zeile)) mitArtTyp.push(`${datei}|${zeile.trim()}`);
      }
      for (const m of q.matchAll(ANHAENGEN)) anhaengen.push(`${datei}|${zeileBei(q, m.index!)}`);
      for (const m of q.matchAll(/(?<![A-Za-z0-9_.])(?:new\s+(?:QuantenSFehler|ZustandVerloren|AusgabeGescheitert|AusgabeVerloren|Hindernis)|super)\s*\(/g)) {
        if (imKommentar(q, m.index!)) continue;
        if (argumente(q, m.index! + m[0].length).length >= 2) zweitesArgument.push(`${datei}|${zeileBei(q, m.index!)}`);
      }
      const importe = [...q.matchAll(/^import\s+(?:type\s+)?\{[^}]*\}\s*from\s*['"][^'"\n]*['"];?$/gm)].map((m) => [m.index!, m.index! + m[0].length]);
      for (const m of q.matchAll(/(?<![A-Za-z0-9_$])(?:QuantenSFehler|ZustandVerloren)(?![A-Za-z0-9_$])/g)) {
        const i = m.index!;
        if (imKommentar(q, i)) continue;
        if (/(?<![A-Za-z0-9_$.])(?:new|instanceof)\s+$/.test(q.slice(Math.max(0, i - 20), i))) continue;
        const imImport = importe.some(([von, bis]) => von < i && i < bis);
        if (imImport && !/^\s+as(?![A-Za-z0-9_$])/.test(q.slice(i + m[0].length))) continue;
        klasseSonst.add(`${datei}|${zeileBei(q, i)}`);
      }
    }
    expect(mitCode.sort()).toEqual(
      [
        "lib/quantenS.ts|'anker_beschaedigt',|anker_beschaedigt",
        "lib/quantenS.ts|'chiffrat_ausgetauscht',|chiffrat_ausgetauscht",
        "lib/quantenS.ts|'rest_ohne_anker',|rest_ohne_anker",
        "lib/quantenS.ts|'zustand_unlesbar',|zustand_unlesbar",
        "lib/quantenS.ts|'keine_ablage',|keine_ablage",
        "lib/quantenS.ts|'kein_schluessel',|kein_schluessel",
        "lib/quantenSInhaberin.ts|return verloren('Zustand im Geraet beschaedigt (Anker)', 'anker_beschaedigt');|anker_beschaedigt",
        "lib/quantenSInhaberin.ts|verloren('Zustand im Geraet beschaedigt (Anker)', 'anker_beschaedigt');|anker_beschaedigt",
        "lib/quantenSInhaberin.ts|if (!u.ablage) fehler('Zustand liegt in der Ablage, aber keine Ablage', 'keine_ablage');|keine_ablage",
        "lib/quantenSInhaberin.ts|verloren('Zustand im Geraet beschaedigt oder ausgetauscht', 'chiffrat_ausgetauscht');|chiffrat_ausgetauscht",
        "lib/quantenSInhaberin.ts|return verloren('Zustand im Geraet beschaedigt oder ausgetauscht', 'chiffrat_ausgetauscht');|chiffrat_ausgetauscht",
        "lib/quantenSInhaberin.ts|return fehler('Zustand im Geraet unlesbar', 'zustand_unlesbar');|zustand_unlesbar",
        "lib/quantenSInhaberin.ts|fehler('Zustand im Geraet unlesbar', 'zustand_unlesbar');|zustand_unlesbar",
        "lib/quantenSInhaberin.ts|if (!s || !/^[0-9a-f]{64}$/.test(s)) fehler('kein Schluessel der Inhaberin im Geraet', 'kein_schluessel');|kein_schluessel",
        // schluesselFehlt liest den Code nur (Nr. 222).
        "lib/quantenSInhaberin.ts|if (e instanceof QuantenSFehler && e.code === 'kein_schluessel') return true;|kein_schluessel",
        "lib/quantenSInhaberin.ts|if (await zustandRest(u)) fehler('Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage', 'rest_ohne_anker');|rest_ohne_anker",
        "lib/quantenSInhaberin.ts|fehler('Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage', 'rest_ohne_anker');|rest_ohne_anker",
        "app/quanten-token.tsx|anker_beschaedigt: 'node.qtGrundAnker',|anker_beschaedigt",
        "app/quanten-token.tsx|chiffrat_ausgetauscht: 'node.qtGrundChiffrat',|chiffrat_ausgetauscht",
        "app/quanten-token.tsx|rest_ohne_anker: 'node.qtGrundRest',|rest_ohne_anker",
        "app/quanten-token.tsx|zustand_unlesbar: 'node.qtGrundForm',|zustand_unlesbar",
        "app/quanten-token.tsx|keine_ablage: 'node.qtGrundAblage',|keine_ablage",
        "app/quanten-token.tsx|kein_schluessel: 'node.qtGrundSchluessel',|kein_schluessel",
        // Ergebnisse des Servers aus anderen Abläufen (Biometrie, Lebensnachweis, Zwilling), kein QuantenSFehler.
        'lib/biometricIdentity.ts|// signatur_ungueltig | nonce_ungueltig | kein_schluessel | capture_failed ||kein_schluessel',
        'lib/biometricIdentity.ts|// signatur_ungueltig | nonce_ungueltig | kein_schluessel | missing_consent ||kein_schluessel',
        "lib/lebensnachweis.ts|case 'kein_schluessel': return { key: 'lnErgebnisKeinSchluessel' };|kein_schluessel",
        "lib/zwilling.ts|case 'kein_schluessel': return 'zwErgebnisKeinSchluessel';|kein_schluessel",
      ].sort(),
    );
    expect(mitTyp.sort()).toEqual(
      [
        'lib/quantenS.ts|export type QuantenSCode = (typeof CODES)[number];',
        'lib/quantenS.ts|readonly code?: QuantenSCode;',
        'lib/quantenS.ts|constructor(text: string, grund?: QuantenSCode | QuantenSArt) {',
        'lib/quantenSInhaberin.ts|type QuantenSCode,',
        'lib/quantenSInhaberin.ts|function fehler(text: string, grund: QuantenSArt | QuantenSCode): never {',
        'lib/quantenSInhaberin.ts|function verloren(text: string, code: QuantenSCode): never {',
        "app/quanten-token.tsx|import { QuantenSFehler, type Bestellung, type QuantenSArt, type QuantenSCode } from '@/lib/quantenS';",
        'app/quanten-token.tsx|const GRUND_TEXT: Record<QuantenSCode, TranslationKey> = {',
        'app/quanten-token.tsx|type Grund = { text: string; code?: QuantenSCode; art?: QuantenSArt };',
      ].sort(),
    );
    expect(mitArtTyp.sort()).toEqual(
      [
        // Die Token-Seite liest die Art nur aus einem QuantenSFehler und nur
        // über die Tabelle ART_TEXT (Nr. 140 Teil 2a-2).
        "app/quanten-token.tsx|import { QuantenSFehler, type Bestellung, type QuantenSArt, type QuantenSCode } from '@/lib/quantenS';",
        'app/quanten-token.tsx|type Grund = { text: string; code?: QuantenSCode; art?: QuantenSArt };',
        // Was eine Seite zu einer Art zeigt; mit den Seiten Bezahlen und Empfangen geteilt.
        "lib/quantenSFehlerText.ts|import { QuantenSFehler, fehlerMeldung, type QuantenSArt } from './quantenS';",
        'lib/quantenSFehlerText.ts|export const ART_TEXT: Record<QuantenSArt, TranslationKey> = {',
        'lib/quantenSFehlerText.ts|art?: QuantenSArt;',
        'lib/quantenSDeckung.ts|constructor(readonly was: HindernisWas, text: string, art: QuantenSArt) {',
        'lib/quantenS.ts|export type QuantenSArt = (typeof ARTEN)[number];',
        'lib/quantenS.ts|readonly art?: QuantenSArt;',
        'lib/quantenS.ts|constructor(text: string, grund?: QuantenSCode | QuantenSArt) {',
        'lib/quantenSInhaberin.ts|type QuantenSArt,',
        'lib/quantenSInhaberin.ts|function fehler(text: string, grund: QuantenSArt | QuantenSCode): never {',
        // Nr. 140 Teil 2b: die Bibliotheken des Pakets und der Nachweise.
        "lib/quantenSInhaberinPaket.ts|import { QuantenSFehler, adresseVon, annehmen, bitsZuHex, fehlerMeldung, unterschreiben, type PaketAbschnitt, type QuantenSArt } from './quantenS';",
        'lib/quantenSInhaberinPaket.ts|function fehler(text: string, art: QuantenSArt): never {',
        "lib/quantenSNachweis.ts|import { CHAIN_ID, QuantenSFehler, abschnitt, kanonisch, merkleWurzel, mitArt, probeHashV2, unterschriftVon, type QuantenSArt } from './quantenS';",
        'lib/quantenSNachweis.ts|function fehler(text: string, art: QuantenSArt): never {',
        "lib/quantenSStelleNachweis.ts|import { CHAIN_ID, QuantenSFehler, adresseVon, bestuende, knotenText, merklePfade, mitArt, unterschreiben, type KettenStand, type QuantenSArt } from './quantenS';",
        'lib/quantenSStelleNachweis.ts|function fehler(text: string, art: QuantenSArt): never {',
        // Nr. 140 Teil 2c: die Stelle in Weg B.
        "lib/quantenSStelleWegB.ts|import { QuantenSFehler, abschnitt, abschnittPruefen, adresseVon, fehlerMeldung, kanonisch, merkleWurzel, mitArt, unterschreiben, unterschriftVon, vorlageText, type PaketAbschnitt, type QuantenSArt } from './quantenS';",
        'lib/quantenSStelleWegB.ts|function fehler(text: string, art: QuantenSArt): never {',
        // Nr. 140 Teil 2d: die Hülle.
        "lib/quantenSHuelle.ts|import { CHAIN_ID, QuantenSFehler, adresseVon, eciesOeffnen, eciesVerschluesseln, mitArt, unterschreiben, unterschriftVon, type QuantenSArt } from './quantenS';",
        'lib/quantenSHuelle.ts|function fehler(text: string, art: QuantenSArt): never {',
        // Nr. 140 Teil 2e: die Annahmestelle in Weg A.
        'lib/quantenSStelle.ts|type QuantenSArt,',
        'lib/quantenSStelle.ts|function fehler(text: string, art: QuantenSArt): never {',
        'lib/quantenSStelle.ts|export function sammelArt(gruende: readonly QuantenSFehler[]): QuantenSArt {',
        'lib/quantenSStelle.ts|function sammelGrund(gruende: readonly Grund[]): { art: QuantenSArt; text: string } {',
        // Nr. 140 Teil 2f: die Formfehler aus lib/quantenS.ts; mitArt gibt
        // einem Fehler ohne Art die Art, die der Aufrufer nennt.
        'lib/quantenS.ts|function fehler(text: string, art?: QuantenSArt): never {',
        'lib/quantenS.ts|export function mitArt<T>(art: QuantenSArt, f: () => T): T {',
        // QA3a: die Ausgabe ueber den Validator-Dienst.
        'lib/quantenSDienstAusgabe.ts|type QuantenSArt,',
        'lib/quantenSDienstAusgabe.ts|function fehler(text: string, art: QuantenSArt): never {',
        // QA3a Teil 2: die Deckung, auch aus dem Tresor.
        "lib/quantenSDeckung.ts|import { QuantenSFehler, type QuantenSArt } from './quantenS';",
        'lib/quantenSDeckung.ts|function fehler(text: string, art: QuantenSArt): never {',
        // QA3b Teil 1: der Eingang fuer Vorlagen aus dem Briefkasten.
        "lib/quantenSEingang.ts|import { N_MAX, QuantenSFehler, adresseVon, fehlerMeldung, kanonisch, unterschreiben, type QuantenSArt } from './quantenS';",
        'lib/quantenSEingang.ts|function fehler(text: string, art: QuantenSArt): never {',
        // Nr. 224: die Liste der Pfaender.
        "lib/quantenSPfandListe.ts|import { QuantenSFehler, type QuantenSArt } from './quantenS';",
        'lib/quantenSPfandListe.ts|function fehler(text: string, art: QuantenSArt): never {',
        // QA3b Teil 3: der Empfang.
        "lib/quantenSEmpfang.ts|import { QuantenSFehler, adresseVon, fehlerMeldung, unterschriftVon, vorlageText, type KettenStand, type QuantenSArt } from './quantenS';",
        'lib/quantenSEmpfang.ts|function fehler(text: string, art: QuantenSArt): never {',
        // QA3c: der Lauf im Hintergrund reicht die Art nur weiter.
        "lib/quantenSHintergrund.ts|import { QuantenSFehler, fehlerMeldung, knotenText, type QuantenSArt } from './quantenS';",
        'lib/quantenSHintergrund.ts|fehler: Partial<Record<Teil, { text: string; art?: QuantenSArt }>>;',
        // QA3b Teil 2: die Zahlung.
        "lib/quantenSZahlung.ts|import { QuantenSFehler, adresseVon, basenHash, pubVon, unterschreiben, unterschriftVon, vorlageText, type KettenStand, type QuantenSArt } from './quantenS';",
        'lib/quantenSZahlung.ts|function fehler(text: string, art: QuantenSArt): never {',
        // QK3: Token fuer Zahlungen.
        "lib/quantenSVorlage.ts|import { bestuende, CHAIN_ID, merkleWurzel, QuantenSFehler, toleranzBekannt, unterschreiben, unterschriftVon, type QuantenSArt } from './quantenS';",
        'lib/quantenSVorlage.ts|function fehler(text: string, art: QuantenSArt): never {',
        'lib/quantenSZahlAusgabe.ts|function fehler(text: string, art: QuantenSArt): never {',
        "lib/quantenSZahlAusgabe.ts|import { adresseVon, BASEN_CHIFFRAT_MAX, bestuende, fuerInhaberinOeffnen, hashListe, kNote, merkleWurzel, mitArt, pubVon, QuantenSFehler, unterschreiben, unterschriftVon, V_MAX, type QuantenSArt } from './quantenS';",
        'lib/quantenSZahlBestand.ts|QuantenSFehler, abschnitt, adresseVon, basenVerschluesseln, bitsZuHex, fehlerMeldung, hexZuBits, mitArt, unterschreiben, type QuantenSArt,',
        'lib/quantenSZahlBestand.ts|function fehler(text: string, art: QuantenSArt): never {',
        'lib/quantenSZahlen.ts|function fehler(text: string, art: QuantenSArt): never {',
        "lib/quantenSZahlen.ts|import { QuantenSFehler, fehlerMeldung, type QuantenSArt } from './quantenS';",
      ].sort(),
    );
    // Nur der Konstruktor von QuantenSFehler setzt art und code. Die zwei
    // Zeilen aus lib/biometricIdentity.ts füllen ein Ergebnis der Biometrie,
    // keinen Fehler. Die zwei Zeilen aus app/quanten-token.tsx füllen den
    // Grund der Seite (grundAus), auch keinen Fehler: aus einem
    // QuantenSFehler, nur mit einem Text, den GRUND_TEXT oder ART_TEXT als
    // Schlüssel führt. Die Zeile aus lib/signer.ts kennzeichnet die
    // Zeitüberschreitung für fehlerArt (lib/ueberweisung.ts); der Fehler ist
    // kein QuantenSFehler, grundAus nimmt seinen Code also nicht. Ebenso
    // NeuVerbinden dort: Es trägt den Code der fremden Wallet weiter.
    expect(anhaengen.sort()).toEqual(
      [
        'lib/quantenS.ts|this.art = art;',
        'lib/quantenS.ts|this.code = code;',
        "lib/quantenS.ts|this.art = 'geraet';",
        "app/quanten-token.tsx|if (typeof e.code === 'string' && Object.prototype.hasOwnProperty.call(GRUND_TEXT, e.code)) g.code = e.code;",
        "app/quanten-token.tsx|if (typeof e.art === 'string' && Object.prototype.hasOwnProperty.call(ART_TEXT, e.art)) g.art = e.art;",
        'lib/biometricIdentity.ts|Object.assign(ergebnis, await lebensnachweisAnKette(nachweis));',
        'lib/biometricIdentity.ts|Object.assign(ergebnis, ketteAntwortDeuten(await submitLivenessRenewal(ergebnis.erneuerung)));',
        "lib/signer.ts|const timer = setTimeout(() => reject(Object.assign(new Error(timeoutMessage), { code: 'TIMEOUT' })), ms);",
        'lib/signer.ts|this.code = (ursache as any)?.code;',
      ].sort(),
    );
    expect(zweitesArgument.sort()).toEqual(
      [
        'lib/quantenSInhaberin.ts|throw new QuantenSFehler(text, grund);',
        // Das Geraet antwortet beim Entsperren nicht.
        "contexts/QuantengeldContext.tsx|if (!abfrage.current) throw new QuantenSFehler(ZU_LANGE, 'geraet'); // Niemand wartet mehr: nicht noch einmal fragen.",
        "contexts/QuantengeldContext.tsx|uhr = setTimeout(() => nein(new QuantenSFehler(ZU_LANGE, 'geraet')), ENTSPERREN_MS);",
        // Was eine Zahlung nicht beginnen laesst: Die Seite Bezahlen hat dazu je einen Satz.
        'lib/quantenSDeckung.ts|super(text, art);',
        "components/ZahlungKarte.tsx|if (r === 'belegt') throw new Hindernis('belegt', 'im Geraet liegt noch ein Token, eine Bestellung oder eine Ausgabe', 'reihenfolge');",
        "lib/quantenSDeckung.ts|if (roh === null) throw new Hindernis('guthaben', 'Guthaben der Wallet reicht nicht', 'kette');",
        "lib/quantenSDeckung.ts|throw new Hindernis('guthaben', 'Guthaben von Wallet und Tresor reicht zusammen nicht', 'kette');",
        "lib/quantenSZahlung.ts|if (a || (await zustandAnzeigen(u))) throw new Hindernis('belegt', 'auf diesem Geraet liegt schon ein Token, eine Bestellung oder eine Ausgabe', 'reihenfolge');",
        "lib/quantenSZahlung.ts|if ((await pfaenderLesen(ablageVon(u))).length >= PFAENDER_MAX) throw new Hindernis('pfaender', 'zu viele offene Pfaender', 'reihenfolge');",
        "lib/quantenSZahlung.ts|if ((await w.istMensch(an.adresse)) !== true) throw new Hindernis('empfaenger', 'die empfangende Wallet ist kein registrierter Mensch', 'kette');",
        "lib/quantenSZahlung.ts|if ((await w.istMensch(f.ausgeber)) !== true) throw new Hindernis('absender', 'die Wallet ist kein registrierter Mensch', 'kette');",
        "lib/quantenSZahlung.ts|if (ausgeber === an.adresse) throw new Hindernis('selbst', 'eine Zahlung an die eigene Wallet', 'eingabe');",
        "lib/quantenSZahlung.ts|throw new Hindernis('laeuftAb', 'die Laufzeit des Tokens endet bald, sein Wert kommt dann von allein zurueck', 'reihenfolge');",
        'lib/quantenSInhaberin.ts|throw new ZustandVerloren(text, code);',
        'lib/quantenSInhaberinPaket.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSNachweis.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSStelleNachweis.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSStelleWegB.ts|throw new QuantenSFehler(text, art);',
        "lib/quantenSHuelle.ts|super('Hülle: Zeit außerhalb des Fensters', 'pruefung');",
        'lib/quantenSHuelle.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSStelle.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSDienstAusgabe.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSDeckung.ts|throw new QuantenSFehler(text, art);',
        "lib/quantenSDienstAusgabe.ts|if (!(await bestellungPasst(u, z))) throw new AusgabeGescheitert('die Bestellung zu dieser Ausgabe liegt nicht mehr im Geraet', 'reihenfolge');",
        "lib/quantenSDienstAusgabe.ts|if (!STAENDE.includes(z.stand)) throw new AusgabeVerloren('Ausgabe im Geraet unlesbar', 'geraet');",
        'lib/quantenSEingang.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSEmpfang.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSPfandListe.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSZahlung.ts|throw new QuantenSFehler(text, art);',
        "lib/quantenSDienstAusgabe.ts|if (Math.floor(u.jetzt() / 1000) > z.zeit! + AUFTRAG_ALT - SENDEN_RESERVE) throw new AusgabeGescheitert('die Ausgabezeit ist abgelaufen, es ist nichts gebunden', 'kette');",
        "lib/quantenSDienstAusgabe.ts|throw new AusgabeGescheitert(fehlerMeldung(f) || 'Antworten nicht auswertbar', 'pruefung');",
        "lib/quantenSDienstAusgabe.ts|throw new AusgabeVerloren('Ausgabe im Geraet beschaedigt (Anker)', 'geraet');",
        "lib/quantenSDienstAusgabe.ts|super('der Token dieser Ausgabe steht schon auf der Kette', 'reihenfolge');",
        // QA3c Teil 3: die Rueckfragen der Seite „Bezahlen“.
        "lib/quantenSZahlung.ts|super('der Token dieser Zahlung laesst sich nur noch aufgeben', 'reihenfolge');",
        "lib/quantenSBezahlAblauf.ts|super('das Angebot gilt nicht mehr, es braucht eine neue Bestaetigung', 'kette');",
        "lib/quantenSBezahlAblauf.ts|if (!(await deckungAbwarten(b.d, neu, b.u.warten)) && !(await unnoetig?.())) throw new QuantenSFehler('das Geld aus dem Tresor ist noch nicht auf der Wallet angekommen', 'netz');",
        "lib/quantenSDienstAusgabe.ts|if (roh === null || roh.length > ZUSTAND_MAX || sha(roh) !== a.hash) throw new AusgabeVerloren('Ausgabe im Geraet beschaedigt oder ausgetauscht', 'geraet');",
        "lib/quantenSDienstAusgabe.ts|if (!s || adresseVon(s) !== z.bestellung!.inhaberin) throw new AusgabeGescheitert('der Schluessel der Inhaberin liegt nicht mehr im Geraet', 'reihenfolge');",
        "lib/quantenSDienstAusgabe.ts|if (summe + da.laenge > ANTWORTEN_MAX) throw new AusgabeGescheitert('Antworten zu gross fuer die Ablage', 'geraet');",
        "lib/quantenSDienstAusgabe.ts|if (await nichtMehr(u, z)) throw new AusgabeGescheitert(fehlerMeldung(e) || 'K ist fremd belegt', 'pruefung');",
        "lib/quantenSStelle.ts|else gruende.push({ j, fehler: new QuantenSFehler('Blaetter ergeben nicht die Wurzel', 'pruefung') });",
        'lib/quantenS.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenS.ts|throw new QuantenSFehler(e.message, art);',
        // QK3: Token fuer Zahlungen.
        'lib/quantenSVorlage.ts|throw new QuantenSFehler(text, art);',
        "lib/quantenSZahlAblauf.ts|if (!lage) throw new QuantenSFehler('Token beendet, das Urteil ist nicht lesbar', 'antwort');",
        "lib/quantenSZahlAblauf.ts|if (!n || typeof n !== 'object' || n.k !== K) throw new QuantenSFehler('Token auf der Kette nicht lesbar', 'antwort');",
        "lib/quantenSZahlAblauf.ts|if (n.probe_art !== 3) throw new QuantenSFehler('Token auf der Kette ist keiner fuer Zahlungen', 'pruefung');",
        "lib/quantenSZahlAblauf.ts|if (typeof n.vorlage?.bindung !== 'string') throw new QuantenSFehler('Vorlage auf der Kette nicht lesbar', 'antwort');",
        "lib/quantenSZahlAblauf.ts|if (!Number.isInteger(z.t) || z.t < 1 || z.t > v || v > V_MAX) throw new QuantenSFehler('Zahlung: Schwelle oder Validatoren', 'geraet');",
        "lib/quantenSZahlAblauf.ts|if (n.n !== z.o.y.length || n.t !== z.t || n.v !== z.validatoren.length) throw new QuantenSFehler('Token auf der Kette hat andere Stellen, Schwelle oder Validatoren', 'pruefung');",
        "lib/quantenSZahlAblauf.ts|if (new Set(z.validatoren.map((x) => x.adresse)).size !== v || new Set(apis.map(einheitlich)).size !== v) throw new QuantenSFehler('Zahlung: ein Validator doppelt', 'geraet');",
        "lib/geheimAblage.ts|if (!(b instanceof Uint8Array) || b.length !== n || b.every((x) => x === 0)) throw new QuantenSFehler('Zufall', 'geraet');",
        "lib/geheimAblage.ts|if (klar.length > max) throw new QuantenSFehler('Daten zu gross fuer den Speicher des Geraets', 'geraet');",
        "lib/geheimAblage.ts|throw new QuantenSFehler('keine Ablage auf diesem Geraet', 'geraet');",
        'lib/quantenSZahlAusgabe.ts|throw new QuantenSFehler(text, art);',
        'lib/quantenSZahlBestand.ts|throw new QuantenSFehler(text, art);',
        "lib/quantenSVorrat.ts|if (!Number.isSafeInteger(guthaben)) throw new QuantenSFehler('Guthaben der Wallet unlesbar', 'antwort');",
        "lib/quantenSVorrat.ts|if (!u.ablage) throw new QuantenSFehler('keine Ablage auf diesem Geraet', 'geraet');",
        'lib/quantenSZahlen.ts|throw new QuantenSFehler(text, art);',
        "lib/geheimAblage.ts|throw new QuantenSFehler('Daten nicht als UTF-8 zu speichern', 'geraet');",
        "lib/quantenSZahlBestand.ts|super('zu diesem Token steht eine fremde Vorlage auf der Kette', 'kette');",
        "lib/quantenSDienstAusgabe.ts|if (zuSpaet()) throw new AusgabeGescheitert('die Kette hat die Ausgabe nicht angenommen, es ist nichts gebunden', 'kette');",
      ].sort(),
    );
    // AbweisungFehler und WalletGesperrt rufen super nur mit einer Meldung, ohne
    // Code. ZustandVerloren, AusgabeGescheitert und AusgabeVerloren haben keinen
    // eigenen Konstruktor; ihre Aufrufe mit Code oder Art stehen in der Liste davor.
    // TokenAufKette, HuelleZuFrueh, VerlustBestaetigen und AngebotVeraltet haben
    // einen: Ihre Art steht fest, ihr super steht in derselben Liste.
    // mitArt (Teil 2f) fasst nur genau QuantenSFehler an, keine Unterklasse:
    // AbweisungFehler und WalletGesperrt behalten so ihre Klasse.
    expect([...klasseSonst].sort()).toEqual(
      [
        'lib/quantenS.ts|export class QuantenSFehler extends Error {',
        // Ein Brief, der erst noch lesbar wird, bleibt im Kasten: nur briefeHolen liest sie.
        'lib/quantenSHuelle.ts|export class HuelleZuFrueh extends QuantenSFehler {',
        'lib/quantenS.ts|if (e instanceof QuantenSFehler && e.constructor === QuantenSFehler && e.art === undefined && e.code === undefined) {',
        // Bindung oder Wahl steht noch nicht im Block: nur die Automatik der Zahlung
        // liest sie und kommt wieder, ohne etwas aufzugeben (Pruefung von #250).
        'lib/quantenSInhaberin.ts|export class NochNichtAufKette extends QuantenSFehler {}',
        // Die Oeffnung ist noch nicht heraus: Das Zurueckholen wartet darauf, statt aufzugeben.
        'lib/quantenSStelle.ts|export class OeffnungFehltNoch extends QuantenSFehler {}',
        'lib/quantenSInhaberin.ts|export class ZustandVerloren extends QuantenSFehler {}',
        'lib/quantenSDienstAusgabe.ts|export class AusgabeGescheitert extends QuantenSFehler {}',
        'lib/quantenSDienstAusgabe.ts|export class TokenAufKette extends QuantenSFehler {',
        'lib/quantenSZahlung.ts|export class VerlustBestaetigen extends QuantenSFehler {',
        'lib/quantenSBezahlAblauf.ts|export class AngebotVeraltet extends QuantenSFehler {',
        'lib/quantenSDeckung.ts|export class Hindernis extends QuantenSFehler {',
        'lib/quantenSDienstAusgabe.ts|export class AusgabeVerloren extends QuantenSFehler {}',
        'lib/quantenSZahlung.ts|export class ZahlungVerloren extends QuantenSFehler {}',
        'lib/quantenSAusgeber.ts|export class AbweisungFehler extends QuantenSFehler {',
        'lib/quantenSAutomatik.ts|export class WalletGesperrt extends QuantenSFehler {',
        // Nr. 140 N2: nur als Typ, die gesammelten Gruende der Validatoren.
        'lib/quantenSStelle.ts|export function sammelArt(gruende: readonly QuantenSFehler[]): QuantenSArt {',
        'lib/quantenSStelle.ts|async function oeffnungEinmal(u: Umgebung, api: string, K: string, b: number): Promise<string | QuantenSFehler> {',
        'lib/quantenSStelle.ts|fehler: QuantenSFehler;',
        // QK3: Token fuer Zahlungen.
        'lib/geheimAblage.ts|export class AblageVerloren extends QuantenSFehler {}',
        'lib/quantenSZahlBestand.ts|export class TokenGescheitert extends QuantenSFehler {}',
        'lib/quantenSZahlBestand.ts|export class FremdeVorlage extends QuantenSFehler {',
      ].sort(),
    );

    const q = readFileSync(join(wurzel, 'lib/quantenSInhaberin.ts'), 'utf8');
    const fest = /^('[^'\n\\]*'|`[^`\n\\$]*(\$\{[^`{}\n]*\}[^`\n\\$]*)*`)$/;
    const arten = ['netz', 'antwort', 'eingabe', 'reihenfolge', 'kette', 'pruefung', 'geraet'];
    const verstoesse: string[] = [];
    const paare: string[] = [];
    for (const m of q.matchAll(/(?<![A-Za-z0-9_.])(fehler|verloren)\(/g)) {
      if (imKommentar(q, m.index!) || /function\s+$/.test(q.slice(Math.max(0, m.index! - 10), m.index!))) continue;
      const a = argumente(q, m.index! + m[0].length);
      const code = a.length === 2 && codes.some((c) => a[1] === `'${c}'`);
      const art = a.length === 2 && m[1] === 'fehler' && arten.some((c) => a[1] === `'${c}'`);
      if (!(a.length === 2 && fest.test(a[0]) && (code || art))) verstoesse.push(zeileBei(q, m.index!));
      paare.push(`${m[1]}|${a[0]}|${a[1]}`);
    }
    expect(verstoesse).toEqual([]);
    // Gleiche Meldung, verschiedene Arten (H6 der Nachprüfung von #214): nur
    // die drei Stellen in httpFehler, abgesichert über das Verhalten.
    const artenJeMeldung = new Map<string, Set<string>>();
    for (const p of paare) {
      const meldung = p.slice(p.indexOf('|') + 1, p.lastIndexOf('|'));
      artenJeMeldung.set(meldung, (artenJeMeldung.get(meldung) ?? new Set<string>()).add(p.slice(p.lastIndexOf('|') + 1)));
    }
    expect([...artenJeMeldung].filter(([, a]) => a.size > 1).map(([m, a]) => `${m}|${[...a].sort().join(',')}`)).toEqual([
      "`${vorne}HTTP ${status}`|'antwort','kette','netz'",
    ]);
    // Die Einteilung der Stellen (Nr. 140 Teil 2, N1 der Prüfung von #214):
    // jeder Aufruf mit seiner Meldung und seiner Art oder seinem Code. Eine
    // Stelle, die die Art wechselt, ändert ihr Paar, auch wenn eine andere
    // gegenläufig wechselt und die Zahl je Art gleich bleibt.
    expect(paare.sort()).toEqual(
      [
        "fehler|'API: keine Adresse'|'eingabe'",
        "fehler|'API: nur https, ohne Benutzerangabe'|'eingabe'",
        "fehler|'Abschnitt: Felder'|'antwort'",
        "fehler|'Abschnitt: keine Antwort'|'antwort'",
        "fehler|'Abschnitt: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)'|'eingabe'",
        "fehler|'Annahmestelle ist die Inhaberin'|'eingabe'",
        "fehler|'Annahmestelle: Form adresse=schluessel'|'eingabe'",
        "fehler|'Annahmestelle: Form'|'eingabe'",
        "fehler|'Annahmestelle: Schluessel gehoert nicht zur Adresse'|'eingabe'",
        "fehler|'Annahmestelle: kein Punkt der Kurve'|'eingabe'",
        "fehler|'Annahmestellen: zweimal dieselbe'|'eingabe'",
        "fehler|'es laeuft eine Ausgabe -- sie legt ihre Bestellung selbst an'|'reihenfolge'",
        "fehler|'fuer diese Bestellung laeuft eine Ausgabe -- erst diese abbrechen'|'reihenfolge'",
        "fehler|'Antwort zu gross'|'antwort'",
        "fehler|'BEFUND: der Token ist gebunden, aber im Geraet fehlt die Maske'|'geraet'",
        "fehler|'BEFUND: die Bindung auf der Kette passt nicht zum Geraet'|'pruefung'",
        "fehler|'Bestellung verfallen'|'kette'",
        "fehler|'Chiffrate der Bestellung fehlen oder passen nicht'|'pruefung'",
        "fehler|'Chiffrate passen nicht zur Bestellung im Geraet'|'pruefung'",
        "fehler|'Eintrag im Geraet nicht geloescht'|'geraet'",
        "fehler|'K ist nicht bestellt'|'kette'",
        "fehler|'K'|'eingabe'",
        "fehler|'K: 64 Hex-Zeichen'|'eingabe'",
        "fehler|'K: 64 Hex-Zeichen'|'eingabe'",
        "fehler|'Antwort nicht lesbar (kein JSON)'|'antwort'",
        "fehler|'Netz oder Antwort nicht lesbar'|'netz'",
        "fehler|'Netz'|'netz'",
        "fehler|'Pfand: Betrag passt nicht zum Pfand der Kette'|'pruefung'",
        "fehler|'Pfand: Pfandgeber'|'eingabe'",
        "fehler|'Pfand: Unterschrift passt nicht zur Wallet'|'pruefung'",
        "fehler|'Pfand: die Kette nennt den Betrag nicht'|'antwort'",
        "fehler|'Register: Form'|'antwort'",
        "fehler|'Register: keine Antwort'|'antwort'",
        "fehler|'Schluessel im Geraet nicht geloescht'|'geraet'",
        "fehler|'Speicher: geheim nur unter den Namen der Schluessel'|'geraet'",
        "fehler|'Stand: fremdes K'|'antwort'",
        "fehler|'Stelle 0 oder 1'|'eingabe'",
        "fehler|'Validator: kein Schluessel'|'antwort'",
        "fehler|'Validator: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)'|'eingabe'",
        "fehler|'Validatoren'|'eingabe'",
        "fehler|'Validatoren: Adresse'|'eingabe'",
        "fehler|'Validatoren: Adresse'|'eingabe'",
        "fehler|'Validatoren: Form adresse=api'|'eingabe'",
        "fehler|'Validatoren: mindestens einer'|'eingabe'",
        "fehler|'Weg B ist im Knoten nicht aktiv'|'kette'",
        "fehler|'Zufall'|'geraet'",
        "fehler|'Zufall'|'geraet'",
        "fehler|'Zufall'|'geraet'",
        "fehler|'Zufall'|'geraet'",
        "fehler|'Zufall'|'geraet'",
        "fehler|'Zufall'|'geraet'",
        "fehler|'Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage'|'rest_ohne_anker'",
        "fehler|'Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage'|'rest_ohne_anker'",
        "fehler|'Zustand im Geraet unlesbar'|'zustand_unlesbar'",
        "fehler|'Zustand im Geraet unlesbar'|'zustand_unlesbar'",
        "fehler|'Zustand liegt in der Ablage, aber keine Ablage'|'keine_ablage'",
        "fehler|'Zustand zu gross fuer den Speicher'|'geraet'",
        "fehler|'Zustand zu gross fuer den Speicher'|'geraet'",
        "fehler|'der Token auf der Kette passt nicht zum Geraet'|'pruefung'",
        "fehler|'der Token ist abgelaufen; der Wert ging an die Person zurueck, die ihn ausgegeben hat'|'kette'",
        "fehler|'der Token ist beendet (eingeloest, tot oder abgelaufen) -- diese Vorlage gilt nicht mehr'|'kette'",
        "fehler|'der Token ist bereits eingeloest -- diese Vorlage gilt nicht mehr'|'kette'",
        "fehler|'der Token ist schon gebunden -- weiter mit Einloesen'|'reihenfolge'",
        "fehler|'der Token ist tot (Urteil der Kette) -- diese Vorlage gilt nicht mehr'|'kette'",
        "fehler|'der Token liegt nicht mehr im Geraet'|'reihenfolge'",
        "fehler|'der Token steht nicht (mehr) auf der Kette -- eingeloest, tot oder abgelaufen'|'kette'",
        "fehler|'der Token steht nicht (mehr) auf der Kette -- eingeloest, tot oder abgelaufen'|'kette'",
        "fehler|'der Token steht noch auf der Kette -- erst einloesen'|'reihenfolge'",
        "fehler|'die Basen sind an andere Validatoren verschluesselt als angegeben'|'eingabe'",
        "fehler|'die Kette kennt dieses Pfand nicht mehr'|'kette'",
        "fehler|'eine Annahmestelle hat schon angemeldet -- erst ihr Urteil abwarten'|'kette'",
        "fehler|'erst eine Bestellung anlegen'|'reihenfolge'",
        "fehler|'es gibt schon eine Bestellung -- erst abholen oder vergessen'|'reihenfolge'",
        "fehler|'es gibt schon einen anderen angenommenen Token'|'reihenfolge'",
        "fehler|'es gibt schon einen angenommenen Token -- erst einloesen'|'reihenfolge'",
        "fehler|'kein Schluessel der Inhaberin im Geraet'|'kein_schluessel'",
        "fehler|'keine Ablage fuer das Pfand'|'geraet'",
        "fehler|'keine Ablage fuer die Chiffrate'|'geraet'",
        "fehler|'n oder v'|'eingabe'",
        "fehler|'n: mehr Stellen, als die Kette ausgibt'|'eingabe'",
        "fehler|'n zu gross fuer den Speicher dieses Geraets'|'eingabe'",
        "fehler|'noch kein Token abgeholt'|'reihenfolge'",
        "fehler|'noch kein Token abgeholt'|'reihenfolge'",
        "fehler|'noch nicht gelost'|'kette'",
        "fehler|`${vorne}HTTP ${status}`|'antwort'",
        "fehler|`${vorne}HTTP ${status}`|'kette'",
        "fehler|`${vorne}HTTP ${status}`|'netz'",
        "fehler|`Geloste ${konto} nicht (eindeutig) im Register`|'antwort'",
        "fehler|`gewaehlt ist die andere Stelle; eine Vorlage fuer Stelle ${b} waere eine Doppelvorlage -- nicht unterschrieben`|'kette'",
        "fehler|`v = ${v}, aber ${verschluesseln.length} Validatoren zum Verschluesseln`|'eingabe'",
        "verloren|'Zustand im Geraet beschaedigt (Anker)'|'anker_beschaedigt'",
        "verloren|'Zustand im Geraet beschaedigt (Anker)'|'anker_beschaedigt'",
        "verloren|'Zustand im Geraet beschaedigt oder ausgetauscht'|'chiffrat_ausgetauscht'",
        "verloren|'Zustand im Geraet beschaedigt oder ausgetauscht'|'chiffrat_ausgetauscht'",
      ].sort(),
    );
  });

  test('Nr. 140 Teil 2b bis 2e: jeder Fehler der Bibliotheken des Pakets, der Nachweise, der Stelle in Weg B, der Hülle und der Stelle in Weg A nennt seine Art', () => {
    // In lib/quantenSInhaberinPaket.ts, lib/quantenSNachweis.ts,
    // lib/quantenSStelleNachweis.ts, lib/quantenSStelleWegB.ts,
    // lib/quantenSHuelle.ts und lib/quantenSStelle.ts muss jeder
    // Aufruf von fehler als erstes Argument einen festen Text haben und als
    // zweites eine der sieben Arten als festen Text (nie eine Variable,
    // Verkettung oder Umwandlung; Codes gibt es dort nicht). Jeder Aufruf steht mit Datei, Meldung und Art in
    // der Liste der Paare; eine Stelle, die ihre Art wechselt, ändert sie.
    // Dieselbe Meldung mit verschiedenen Arten gibt es nur bei der Antwort
    // des Knotens mit HTTP-Fehler (senden in lib/quantenSStelleNachweis.ts);
    // deren Arten prüft der Test „Nr. 140 Teil 2b: HTTP-Fehler des Knotens“
    // in lib/__tests__/quantenSStelleNachweis.test.ts.
    const wurzel = join(__dirname, '..', '..');
    const fest = /^('[^'\n\\]*'|`[^`\n\\$]*(\$\{[^`{}\n]*\}[^`\n\\$]*)*`)$/;
    const arten = ['netz', 'antwort', 'eingabe', 'reihenfolge', 'kette', 'pruefung', 'geraet'];
    const verstoesse: string[] = [];
    const paare: string[] = [];
    for (const datei of ['lib/quantenSInhaberinPaket.ts', 'lib/quantenSNachweis.ts', 'lib/quantenSStelleNachweis.ts', 'lib/quantenSStelleWegB.ts', 'lib/quantenSHuelle.ts', 'lib/quantenSStelle.ts']) {
      const q = readFileSync(join(wurzel, datei), 'utf8');
      for (const m of q.matchAll(/(?<![A-Za-z0-9_.])fehler\(/g)) {
        if (imKommentar(q, m.index!) || /function\s+$/.test(q.slice(Math.max(0, m.index! - 10), m.index!))) continue;
        const a = argumente(q, m.index! + m[0].length);
        // Nr. 140 N2: Eine Sammelmeldung ueber mehrere Validatoren nimmt ihre
        // Art aus deren Gruenden, nur in der Annahmestelle und nur ueber sammelArt.
        const gesammelt = datei === 'lib/quantenSStelle.ts' && (a[1] === 'sammelGrund(gruende).art' || a[1] === 'sammelArt(runde)');
        if (!(a.length === 2 && fest.test(a[0]) && (gesammelt || arten.some((c) => a[1] === `'${c}'`)))) verstoesse.push(`${datei}|${zeileBei(q, m.index!)}`);
        paare.push(`${datei}|${a[0]}|${a[1]}`);
      }
    }
    expect(verstoesse).toEqual([]);
    const artenJeMeldung = new Map<string, Set<string>>();
    for (const p of paare) {
      const meldung = p.slice(0, p.lastIndexOf('|'));
      artenJeMeldung.set(meldung, (artenJeMeldung.get(meldung) ?? new Set<string>()).add(p.slice(p.lastIndexOf('|') + 1)));
    }
    expect([...artenJeMeldung].filter(([, a]) => a.size > 1).map(([m, a]) => `${m}|${[...a].sort().join(',')}`)).toEqual([
      "lib/quantenSStelleNachweis.ts|`Knoten: HTTP ${status}${zusatz}`|'antwort','kette','netz'",
    ]);
    expect(paare.sort()).toEqual(
      [
        "lib/quantenSInhaberinPaket.ts|'Liste erledigter Huellen beschaedigt'|'geraet'",
        "lib/quantenSInhaberinPaket.ts|'Paket: Abschnitt, Felder'|'antwort'",
        "lib/quantenSInhaberinPaket.ts|'Paket: Felder'|'antwort'",
        "lib/quantenSInhaberinPaket.ts|'Paket: Zahl der Abschnitte'|'antwort'",
        "lib/quantenSInhaberinPaket.ts|'Paket: anderes K'|'antwort'",
        "lib/quantenSInhaberinPaket.ts|'Paket: kein JSON'|'antwort'",
        "lib/quantenSInhaberinPaket.ts|'Zaehler beschaedigt'|'geraet'",
        "lib/quantenSInhaberinPaket.ts|'es gibt schon einen anderen angenommenen Token'|'reihenfolge'",
        "lib/quantenSInhaberinPaket.ts|'es gibt schon einen anderen angenommenen Token'|'reihenfolge'",
        "lib/quantenSInhaberinPaket.ts|'keine Bestellung in Weg B'|'reihenfolge'",
        "lib/quantenSInhaberinPaket.ts|'die Bestellung liegt nicht mehr im Geraet'|'reihenfolge'",
        "lib/quantenSInhaberinPaket.ts|'ohne Ablage kein Weg B'|'geraet'",
        "lib/quantenSNachweis.ts|'BEFUND: die offengelegte Praeparation ergibt nicht die Wurzel der Ausgabe'|'pruefung'",
        "lib/quantenSNachweis.ts|'BEFUND: die offengelegten Salze ergeben nicht die Proben der Ausgabe'|'pruefung'",
        "lib/quantenSNachweis.ts|'Nachweis: Felder'|'antwort'",
        "lib/quantenSNachweis.ts|'Nachweis: Typen'|'antwort'",
        "lib/quantenSNachweis.ts|'Nachweis: der Validator legt (noch) nicht offen'|'kette'",
        "lib/quantenSNachweis.ts|'Nachweis: kein Objekt'|'antwort'",
        "lib/quantenSNachweis.ts|'Werte und Salze ergeben nicht die Proben, die der Validator nennt'|'pruefung'",
        "lib/quantenSNachweis.ts|'die Nachweise nennen verschiedene Wahlen'|'pruefung'",
        "lib/quantenSNachweis.ts|'die Werte ergeben nicht die Wurzel, die der Validator nennt'|'pruefung'",
        "lib/quantenSNachweis.ts|'K hat nicht die Form eines Tokens'|'eingabe'",
        "lib/quantenSNachweis.ts|'Nachweis: n ausserhalb von 2 bis 16384'|'antwort'",
        "lib/quantenSNachweis.ts|`Nachweis: HTTP ${status} statt 200 oder 404`|'antwort'",
        "lib/quantenSNachweis.ts|`${nw.length} Nachweise fuer ${v} Validatoren`|'eingabe'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: Bindung oder Wahl`|'antwort'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: K, n oder Abschnitt passen nicht`|'pruefung'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: Laengen`|'antwort'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: Salz`|'antwort'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: Stelle`|'antwort'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: Wert ${i}`|'antwort'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: Wert ${i}`|'antwort'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: Wurzel, Proben oder Validatoren anders als bei Validator 1`|'pruefung'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: nicht von Validator ${validatoren[j]} unterschrieben`|'pruefung'",
        "lib/quantenSNachweis.ts|`Nachweis ${x}: x`|'antwort'",
        "lib/quantenSStelleNachweis.ts|'Antwort des Knotens zu gross'|'antwort'",
        "lib/quantenSStelleNachweis.ts|'BEFUND: der Nachweis bestand, aber das Pfand ging nicht an diese Stelle'|'pruefung'",
        "lib/quantenSStelleNachweis.ts|'Netz'|'netz'",
        "lib/quantenSStelleNachweis.ts|'der Token läuft noch -- ein Nachweis gibt es erst, wenn er an der anderen Stelle eingelöst ist'|'kette'",
        "lib/quantenSStelleNachweis.ts|'die Anmeldung des Nachweises steht nicht auf der Kette'|'kette'",
        "lib/quantenSStelleNachweis.ts|'die Kette bietet diesen Nachweis nicht (mehr) an'|'kette'",
        "lib/quantenSStelleNachweis.ts|'die Kette nennt mehr offene Stellen, als die Stichprobe hat'|'pruefung'",
        "lib/quantenSStelleNachweis.ts|'die Vorlage bestand die Stichprobe dieser Stelle nicht -- ein Nachweis gelänge nicht'|'reihenfolge'",
        "lib/quantenSStelleNachweis.ts|'zu diesem Token liegt kein Stoff für einen Nachweis im Gerät'|'reihenfolge'",
        "lib/quantenSStelleNachweis.ts|`${was}: nicht in ${WARTEN_MAX_MS / 60_000} Minuten auf der Kette`|'kette'",
        "lib/quantenSStelleNachweis.ts|`Knoten: HTTP ${status}${zusatz}`|'antwort'",
        "lib/quantenSStelleNachweis.ts|`Knoten: HTTP ${status}${zusatz}`|'kette'",
        "lib/quantenSStelleNachweis.ts|`Knoten: HTTP ${status}${zusatz}`|'netz'",
        "lib/quantenSStelleNachweis.ts|`Teil ab ${ab}: die Kette antwortet ${vomKnoten(letzt.urteil)}`|'kette'",
        "lib/quantenSStelleNachweis.ts|`unerwartetes Urteil der Kette: ${vomKnoten(urteil)}`|'antwort'",
        "lib/quantenSStelleWegB.ts|'Abschnitte'|'pruefung'",
        "lib/quantenSStelleWegB.ts|'Annahme im Gerät passt nicht zur Vorlage'|'geraet'",
        "lib/quantenSStelleWegB.ts|'Annahme im Gerät unlesbar'|'geraet'",
        "lib/quantenSStelleWegB.ts|'Annahme im Gerät unlesbar'|'geraet'",
        "lib/quantenSStelleWegB.ts|'Annahme im Gerät unlesbar'|'geraet'",
        "lib/quantenSStelleWegB.ts|'Liste erledigter Hüllen beschädigt'|'geraet'",
        "lib/quantenSStelleWegB.ts|'Paket im Gerät unlesbar'|'geraet'",
        "lib/quantenSStelleWegB.ts|'Paket: Abschnitt, Felder'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Paket: Felder'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Paket: Zahl der Abschnitte'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Paket: anderes K'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Paket: die Blätter ergeben nicht die Wurzel auf der Kette'|'pruefung'",
        "lib/quantenSStelleWegB.ts|'Paket: kein JSON'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Paket: zu groß'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Register: Form'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Register: keine Antwort'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Stand: Inhaberin'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Stand: Wurzel'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Stand: t'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Vorlage: x passt nicht zu n auf der Kette'|'pruefung'",
        "lib/quantenSStelleWegB.ts|'Zähler beschädigt'|'geraet'",
        "lib/quantenSStelleWegB.ts|'auf der Kette kein Token mit Stichprobe v2'|'kette'",
        "lib/quantenSStelleWegB.ts|'der Token steht nicht (mehr) auf der Kette -- eingelöst, tot oder nie ausgegeben'|'kette'",
        "lib/quantenSStelleWegB.ts|'der Token steht nicht (mehr) auf der Kette'|'kette'",
        "lib/quantenSStelleWegB.ts|'der Token steht nicht (mehr) auf der Kette'|'kette'",
        "lib/quantenSStelleWegB.ts|'die Vorlage ist nicht von der Inhaberin auf der Kette unterschrieben'|'pruefung'",
        "lib/quantenSStelleWegB.ts|'die Vorlage nennt keine Gelosten -- ein Token aus Weg A (Validator-Dienste)'|'eingabe'",
        "lib/quantenSStelleWegB.ts|'erst die Öffnungen anfordern'|'reihenfolge'",
        "lib/quantenSStelleWegB.ts|'erst nach Bindung und Wahl der Inhaberin'|'kette'",
        "lib/quantenSStelleWegB.ts|'es gibt schon eine offene Anmeldung'|'kette'",
        "lib/quantenSStelleWegB.ts|'ohne Ablage kein Weg B'|'geraet'",
        "lib/quantenSStelleWegB.ts|'ohne Ablage kein Weg B'|'geraet'",
        "lib/quantenSStelleWegB.ts|'Öffnung: Abschnitt'|'antwort'",
        // N1 der Pruefung von #225: was in den gesicherten Antworten fehlt.
        "lib/quantenSStelleWegB.ts|'gesicherte Antworten passen nicht zur Anfrage'|'geraet'",
        "lib/quantenSStelleWegB.ts|'ihre Antwort enthält kein Paket für die fehlende Geloste'|'antwort'",
        "lib/quantenSStelleWegB.ts|'ihre Antwort fehlt noch -- erst sammeln'|'reihenfolge'",
        "lib/quantenSStelleWegB.ts|'Öffnung: Chiffrat'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Öffnung: Felder'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Öffnung: Pakete'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Öffnung: für einen anderen Token oder eine andere Stelle'|'pruefung'",
        "lib/quantenSStelleWegB.ts|'Öffnung: k, b, x'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Öffnung: kein JSON'|'antwort'",
        "lib/quantenSStelleWegB.ts|'Öffnung: zu groß'|'antwort'",
        "lib/quantenSStelleWegB.ts|`Antwort ${x} im Gerät passt nicht`|'geraet'",
        "lib/quantenSStelleWegB.ts|`Antwort ${x} im Gerät unlesbar`|'geraet'",
        "lib/quantenSStelleWegB.ts|`Geloste ${konto} nicht (eindeutig) im Register`|'pruefung'",
        "lib/quantenSStelleWegB.ts|`Paket im Gerät beschädigt: die Blätter ergeben nicht die Wurzel auf der Kette -- die Öffnung der Gelosten ${fehlend.join(', ')} sammeln`|'geraet'",
        "lib/quantenSStelleWegB.ts|`die Kette nennt v = ${typeof st.v === 'number' ? st.v : '(keine Zahl)'}, die Vorlage ${vl.validatoren.length} Gelosten`|'pruefung'",
        "lib/quantenSStelleWegB.ts|`die Vorlage ist für Stelle ${b}, das ist nicht dieses Konto`|'pruefung'",
        "lib/quantenSStelleWegB.ts|`die Öffnung der Gelosten ${fehlend.join(', ')} fehlt noch, und es gibt kein Paket des Ausgebers -- erst sammeln`|'reihenfolge'",
        "lib/quantenSStelleWegB.ts|`zu wenige Antworten für den Ausweg: ${a.validatoren.length - fehlend.length}, verlangt ${String(t)}`|'reihenfolge'",
        "lib/quantenSStelleWegB.ts|`Öffnung ${x}: nicht von der Gelosten ${x}`|'pruefung'",
        // Nr. 140 Teil 2d: die Hülle.
        "lib/quantenSHuelle.ts|'Art'|'eingabe'",
        "lib/quantenSHuelle.ts|'Nutzlast leer'|'eingabe'",
        "lib/quantenSHuelle.ts|`Nutzlast: höchstens ${teileMax(art) * TEIL_NUTZLAST} Byte`|'eingabe'",
        "lib/quantenSHuelle.ts|'Zeit'|'eingabe'",
        "lib/quantenSHuelle.ts|'Zufall'|'geraet'",
        "lib/quantenSHuelle.ts|'Brief zu groß'|'eingabe'",
        "lib/quantenSHuelle.ts|'Brief: Form'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: kein JSON'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Form'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Felder'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Version'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: nicht an mich'|'pruefung'",
        "lib/quantenSHuelle.ts|'Hülle: Art'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: von'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: id'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Zeit'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Zeit außerhalb des Fensters'|'pruefung'",
        "lib/quantenSHuelle.ts|'Hülle: Teil'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: gesamt'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Nutzlast'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Teilgröße'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: sig'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Unterschrift passt nicht zum Absender'|'pruefung'",
        "lib/quantenSHuelle.ts|'Hülle: Schlüssel des Absenders'|'pruefung'",
        "lib/quantenSHuelle.ts|'gespeicherte Liste: Form'|'geraet'",
        "lib/quantenSHuelle.ts|'gespeicherte Liste zu lang'|'geraet'",
        "lib/quantenSHuelle.ts|'gespeicherte Liste: Form'|'geraet'",
        "lib/quantenSHuelle.ts|'gespeicherte Liste: Form'|'geraet'",
        "lib/quantenSHuelle.ts|'Hülle: schon erhalten'|'pruefung'",
        "lib/quantenSHuelle.ts|'zu viele unfertige Nachrichten'|'antwort'",
        "lib/quantenSHuelle.ts|'zu viele erledigte Nachrichten'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Teil passt nicht zu den anderen'|'pruefung'",
        "lib/quantenSHuelle.ts|'Hülle: Teil doppelt'|'pruefung'",
        "lib/quantenSHuelle.ts|'zu viele Byte in unfertigen Nachrichten'|'antwort'",
        "lib/quantenSHuelle.ts|'Hülle: Gesamt-Hash passt nicht'|'pruefung'",
        // Nr. 140 Teil 2e: die Annahmestelle in Weg A (auch nachweisLaden).
        "lib/quantenSStelle.ts|'Wert'|'eingabe'",
        "lib/quantenSStelle.ts|'Salz'|'eingabe'",
        "lib/quantenSStelle.ts|'Stichprobe v2: Stelle'|'eingabe'",
        "lib/quantenSStelle.ts|'Stichprobe v2: ein Salz je Abschnitt'|'eingabe'",
        "lib/quantenSStelle.ts|'Stichprobe v2: Stelle doppelt oder ausserhalb'|'eingabe'",
        "lib/quantenSStelle.ts|'Stichprobe v2: Abschnitte'|'eingabe'",
        "lib/quantenSStelle.ts|'Stichprobe v2: Abschnitte'|'eingabe'",
        "lib/quantenSStelle.ts|'Oeffnung: Form'|'antwort'",
        "lib/quantenSStelle.ts|'Oeffnung: kein JSON'|'antwort'",
        "lib/quantenSStelle.ts|'Oeffnung: Felder'|'antwort'",
        "lib/quantenSStelle.ts|'Oeffnung: passt nicht'|'pruefung'",
        "lib/quantenSStelle.ts|'Oeffnung: Salz'|'antwort'",
        "lib/quantenSStelle.ts|'Oeffnung: Werte'|'antwort'",
        "lib/quantenSStelle.ts|'Oeffnung: Stelle oder Wert'|'antwort'",
        "lib/quantenSStelle.ts|'Paket: Form oder Groesse'|'antwort'",
        "lib/quantenSStelle.ts|'Paket: kein JSON'|'antwort'",
        "lib/quantenSStelle.ts|'Paket: Felder'|'antwort'",
        "lib/quantenSStelle.ts|'Paket: passt nicht zu K, Stelle, Praeparator oder Validator'|'pruefung'",
        "lib/quantenSStelle.ts|'Paket: Salz'|'antwort'",
        "lib/quantenSStelle.ts|'Paket: Anteile'|'antwort'",
        "lib/quantenSStelle.ts|'Paket: Stelle oder Anteil'|'antwort'",
        "lib/quantenSStelle.ts|`Paket: Anteil an Stelle ${i}`|'antwort'",
        "lib/quantenSStelle.ts|`Pakete von ${erstes.j} und ${p.j} nennen andere Stellen oder ein anderes Salz`|'pruefung'",
        "lib/quantenSStelle.ts|`Pakete: ${pakete.length}, verlangt ${t}`|'netz'",
        "lib/quantenSStelle.ts|`Pakete: Validator ${p[i].j} doppelt`|'eingabe'",
        "lib/quantenSStelle.ts|`keine Teilmenge von ${t} Paketen ergibt die Stichprobe: ${letzter}`|'pruefung'",
        "lib/quantenSStelle.ts|`aus Anteilen: ${v - 1} andere Validatoren, Schwelle ${t}`|'eingabe'",
        "lib/quantenSStelle.ts|'aus Anteilen: keine Stelle'|'pruefung'",
        "lib/quantenSStelle.ts|`aus Anteilen: Stelle ${i} passt nicht zu ihrem Blatt`|'pruefung'",
        "lib/quantenSStelle.ts|`aus Anteilen: Stelle ${i} gehoert zur anderen Annahmestelle`|'pruefung'",
        "lib/quantenSStelle.ts|'Urteil der Kette unbekannt'|'antwort'",
        "lib/quantenSStelle.ts|'der Token ist abgelaufen, bevor ein Urteil feststand; der Wert ging an die Person zurueck, die ihn ausgegeben hat'|'kette'",
        "lib/quantenSStelle.ts|'der Token ist beendet, aber die Kette nennt kein Urteil (eingeloest, tot oder abgelaufen ist offen)'|'kette'",
        "lib/quantenSStelle.ts|'Stand nach der Vorlage unlesbar (fehl)'|'antwort'",
        "lib/quantenSStelle.ts|'Ladung: Blaetter passen nicht zur Wurzel'|'pruefung'",
        "lib/quantenSStelle.ts|`Ladung: Stichprobe zu klein (${oeffnung.size} Stellen, verlangt ${kSoll})`|'pruefung'",
        "lib/quantenSStelle.ts|`Ladung: Stelle ${i} passt nicht zu ihrem Blatt`|'pruefung'",
        "lib/quantenSStelle.ts|`Ladung: Stelle ${i} gehoert zur anderen Annahmestelle`|'pruefung'",
        "lib/quantenSStelle.ts|'Vorlage zu gross'|'eingabe'",
        "lib/quantenSStelle.ts|'Vorlage: kein JSON'|'eingabe'",
        "lib/quantenSStelle.ts|'Vorlage: genau k, b, x, vorlage (Weg B: und validatoren)'|'eingabe'",
        "lib/quantenSStelle.ts|'Vorlage: Form'|'eingabe'",
        "lib/quantenSStelle.ts|'Vorlage: Gelosten'|'eingabe'",
        "lib/quantenSStelle.ts|'Wallet: Schluessel unlesbar'|'geraet'",
        "lib/quantenSStelle.ts|'Schluessel der Annahmestelle im Geraet unlesbar'|'geraet'",
        "lib/quantenSStelle.ts|'Zufall'|'geraet'",
        "lib/quantenSStelle.ts|`${was}: nicht in ${Math.round(maxMs / 60_000)} Minuten`|'kette'",
        "lib/quantenSStelle.ts|'der Token steht nicht (mehr) auf der Kette -- eingeloest, tot oder nie ausgegeben'|'kette'",
        "lib/quantenSStelle.ts|'auf der Kette kein Token mit Stichprobe v2'|'kette'",
        "lib/quantenSStelle.ts|'erst nach Bindung und Wahl der Inhaberin'|'kette'",
        "lib/quantenSStelle.ts|'es gibt schon eine offene Anmeldung'|'kette'",
        "lib/quantenSStelle.ts|`die Vorlage ist fuer Stelle ${b}, das ist nicht dieses Konto`|'pruefung'",
        "lib/quantenSStelle.ts|`die Kette nennt n = ${n}, t = ${t}, v = ${v}, Toleranz ${tol}; angegeben ${validatoren.length} Validatoren`|'pruefung'",
        "lib/quantenSStelle.ts|'zu viele Fehlversuche, um das Urteil eindeutig zu lesen (die Kette schreibt es erst ab dem Stichtag)'|'kette'",
        "lib/quantenSStelle.ts|'Stand: Inhaberin'|'antwort'",
        "lib/quantenSStelle.ts|`Vorlage: x hat nicht ${n} Bits`|'pruefung'",
        "lib/quantenSStelle.ts|'die Vorlage ist nicht von der Inhaberin auf der Kette unterschrieben'|'pruefung'",
        "lib/quantenSStelle.ts|'Stand: Wurzel oder Proben'|'antwort'",
        "lib/quantenSStelle.ts|'Stand: Bindung oder Wahl'|'antwort'",
        "lib/quantenSStelle.ts|'Validatoren: Adresse'|'eingabe'",
        // Nr. 140 N2: die Gruende der einzelnen Validatoren und die Sammelmeldungen darueber.
        "lib/quantenSStelle.ts|'Paket: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)'|'eingabe'",
        "lib/quantenSStelle.ts|'Paket: keine Antwort'|'antwort'",
        "lib/quantenSStelle.ts|`aus Anteilen: ${pakete.length} Pakete, verlangt ${t} (${sammelGrund(gruende).text})`|sammelGrund(gruende).art",
        "lib/quantenSStelle.ts|'Blaetter: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)'|'eingabe'",
        "lib/quantenSStelle.ts|'Blaetter: Form'|'antwort'",
        "lib/quantenSStelle.ts|'unter dieser Adresse kein Dienst der Validatoren (HTTP 404)'|'eingabe'",
        "lib/quantenSStelle.ts|'Antwort ohne Oeffnung'|'antwort'",
        "lib/quantenSStelle.ts|`Validator ${fehlend.join(', ')}: kein Abschnitt, und kein anderer nannte passende Blaetter (${sammelGrund(gruende).text})`|sammelGrund(gruende).art",
        "lib/quantenSStelle.ts|`Oeffnung: Validator ${x} gibt sie nicht: ${runde.map((g) => g.message).join('; ')}`|sammelArt(runde)",
        "lib/quantenSStelle.ts|'die Blaetter ergeben nicht die Wurzel auf der Kette'|'pruefung'",
        "lib/quantenSStelle.ts|'Stichprobe und Salze passen nicht zur Bindung der Ausgabe'|'pruefung'",
        "lib/quantenSStelle.ts|'vor der Anmeldung: der Token hat sich geaendert'|'kette'",
        "lib/quantenSStelle.ts|`BEFUND: vorab ${erg.vorab}, die Kette urteilt ${erg.urteil}`|'pruefung'",
        "lib/quantenSStelle.ts|'Nachweis: Stoff'|'eingabe'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet zu gross'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet unlesbar'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: Felder'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: Form'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: x oder d'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: Vorlage'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: Blaetter passen nicht zur Wurzel'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: Stichprobe'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: nicht mit dem Schluessel dieser Stelle lesbar'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: Werte oder Salze'|'geraet'",
        "lib/quantenSStelle.ts|'Nachweis im Geraet: Wert'|'geraet'",
        "lib/quantenSStelle.ts|`Nachweis im Geraet: Stelle ${probe[j]} passt nicht zu ihrem Blatt`|'geraet'",
        "lib/quantenSStelle.ts|'Validator-Dienst: keine Antwort (HTTP 404)'|'antwort'",
        "lib/quantenSStelle.ts|'Validator-Dienst: keine Antwort'|'antwort'",
        "lib/quantenSStelle.ts|'Validator-Dienst: Form'|'antwort'",
        "lib/quantenSStelle.ts|'Validator-Dienst: kein Punkt der Kurve'|'antwort'",
        "lib/quantenSStelle.ts|'Validator-Dienst: Schluessel gehoert nicht zur Adresse'|'pruefung'",
      ].sort(),
    );
  });

  test('Nr. 140 Teil 2f: jeder Fehler aus lib/quantenS.ts nennt seine Art, oder jeder Aufruf nennt sie mit mitArt', () => {
    // In lib/quantenS.ts hat jeder Aufruf von fehler als erstes Argument
    // einen festen Text und als zweites eine der sieben Arten als festen
    // Text, oder kein zweites (dann steht er mit „-“ in der Liste). Ohne Art
    // sind nur die Formfehler der Funktionen, deren Art von der Herkunft der
    // Daten abhängt (HERKUNFT). Jeder Aufruf einer dieser Funktionen in
    // lib/quantenS.ts und in den Bibliotheken der Teile 2a bis 2e steht
    // direkt in mitArt('<art>', () => …); jeder steht mit Datei, Funktion
    // und Art in der Liste.
    const wurzel = join(__dirname, '..', '..');
    const fest = /^('[^'\n\\]*'|`[^`\n\\$]*(\$\{[^`{}\n]*\}[^`\n\\$]*)*`)$/;
    const arten = ['netz', 'antwort', 'eingabe', 'reihenfolge', 'kette', 'pruefung', 'geraet'];
    const verstoesse: string[] = [];
    const paare: string[] = [];
    const q = readFileSync(join(wurzel, 'lib/quantenS.ts'), 'utf8');
    for (const m of q.matchAll(/(?<![A-Za-z0-9_.])fehler\(/g)) {
      if (imKommentar(q, m.index!) || /function\s+$/.test(q.slice(Math.max(0, m.index! - 10), m.index!))) continue;
      const a = argumente(q, m.index! + m[0].length);
      const ok = fest.test(a[0] ?? '') && (a.length === 1 || (a.length === 2 && arten.some((c) => a[1] === `'${c}'`)));
      if (!ok) verstoesse.push(zeileBei(q, m.index!));
      paare.push(`${a[0]}|${a[1] ?? '-'}`);
    }
    expect(verstoesse).toEqual([]);
    expect(paare.sort()).toEqual(
      [
        "'BEFUND: der Token ist schon gebunden oder angemeldet, bevor die Inhaberin ihn angenommen hat'|'kette'",
        "'Bindung'|'geraet'",
        "'Bits'|'geraet'",
        "'Bits: Form'|'geraet'",
        "'Bits: Rest'|'geraet'",
        "'Blatt'|-",
        "'Blatt'|-",
        "'Chiffrat: Form'|-",
        "'Chiffrat: kein Punkt der Kurve'|-",
        "'Chiffrat: zu kurz'|-",
        "'K'|'eingabe'",
        "'Merkle-Pfad: Stelle'|-",
        "'Schluessel gehoert nicht zur Bestellung'|'geraet'",
        "'Schluessel: kein Punkt der Kurve'|-",
        "'Schwelle oder Toleranz'|'antwort'",
        "'Teil-Hash oder Zaehlung'|'antwort'",
        "'Teil-Hash'|-",
        "'Teil-Hashes oder Zaehlung fehlen'|'antwort'",
        "'Validator: Form'|-",
        "'Validator: Schluessel gehoert nicht zur Adresse'|'pruefung'",
        "'Validator: kein Punkt der Kurve'|-",
        "'Validatoren'|'eingabe'",
        "'Wurzel oder Proben'|'antwort'",
        "'Zufall'|'geraet'",
        "'Zufall'|'geraet'",
        "'Zufall'|'geraet'",
        "'auf der Kette gehoert der Token jemand anderem'|'kette'",
        "'auf der Kette kein Token mit Stichprobe v2'|'kette'",
        "'der Token ist tot'|'kette'",
        "'der Token steht nicht auf der Kette'|'kette'",
        "'die Annahmestellen auf der Kette weichen von der Bestellung ab'|'pruefung'",
        "'die Blaetter ergeben nicht die Wurzel auf der Kette'|'pruefung'",
        "'fuer die Inhaberin: kein JSON'|'antwort'",
        "'fuer die Inhaberin: passt nicht'|'pruefung'",
        "'fuer die Inhaberin: x'|'antwort'",
        "'keine Blaetter'|-",
        "'keine Blaetter'|-",
        "'keine Teil-Hashes'|-",
        "'n oder v auf der Kette weichen ab'|'pruefung'",
        "'nicht fuer diesen Schluessel'|'pruefung'",
        "'x'|-",
        "`${o.abschnitte.length} Abschnitte fuer ${v} Validatoren`|'antwort'",
        "`Abschnitt ${x} hat nicht die Form`|'antwort'",
        "`Abschnitt ${x} ist nicht von Validator ${x} unterschrieben`|'pruefung'",
        "`BEFUND: Validator ${xi} hat nicht in den eigenen Basen praepariert (Chiffrat getauscht)`|'pruefung'",
        "`BEFUND: nach den Zaehlungen der Validatoren bestuende die ehrliche Vorlage an Stelle ${s} nicht`|'pruefung'",
        "`Basen: ${a ? a.bis - a.von : 0} Bits verlangt, nur 0 und 1`|'geraet'",
        "`Nummer ${x} bei ${v} Validatoren`|'geraet'",
        "`Probe ${s} passt nicht zu den Teil-Hashes der Validatoren`|'pruefung'",
      ].sort(),
    );

    const HERKUNFT = ['merkleWurzel', 'merklePfade', 'probeHashV2', 'vorlageText', 'eciesOeffnen', 'eciesVerschluesseln', 'basenVerschluesseln'];
    const aufruf = new RegExp(`(?<![A-Za-z0-9_.$])(${HERKUNFT.join('|')})\\(`, 'g');
    const huelle = /mitArt\('([a-z]+)', \(\) => $/;
    const ohne: string[] = [];
    const umhuellt: string[] = [];
    for (const datei of [
      'lib/quantenS.ts',
      'lib/quantenSInhaberin.ts',
      'lib/quantenSInhaberinPaket.ts',
      'lib/quantenSNachweis.ts',
      'lib/quantenSStelleNachweis.ts',
      'lib/quantenSStelleWegB.ts',
      'lib/quantenSHuelle.ts',
      'lib/quantenSStelle.ts',
    ]) {
      const t = readFileSync(join(wurzel, datei), 'utf8');
      for (const m of t.matchAll(aufruf)) {
        if (imKommentar(t, m.index!) || /function\s+$/.test(t.slice(Math.max(0, m.index! - 10), m.index!))) continue;
        const h = huelle.exec(t.slice(Math.max(0, m.index! - 40), m.index!));
        if (!h || !arten.includes(h[1])) ohne.push(`${datei}|${zeileBei(t, m.index!)}`);
        else umhuellt.push(`${datei}|${m[1]}|${h[1]}`);
      }
    }
    expect(ohne).toEqual([]);
    expect(umhuellt.sort()).toEqual(
      [
        // Daten der Validatoren (Abschnitte, Nachweise, Pakete, Öffnungen,
        // Briefe) und ihr Schlüssel aus dem Dienst oder dem Register.
        'lib/quantenS.ts|eciesOeffnen|antwort',
        'lib/quantenS.ts|eciesVerschluesseln|antwort',
        'lib/quantenS.ts|merkleWurzel|antwort',
        'lib/quantenS.ts|probeHashV2|antwort',
        'lib/quantenSHuelle.ts|eciesOeffnen|antwort',
        'lib/quantenSInhaberin.ts|basenVerschluesseln|antwort',
        'lib/quantenSNachweis.ts|merkleWurzel|antwort',
        'lib/quantenSNachweis.ts|probeHashV2|antwort',
        'lib/quantenSNachweis.ts|probeHashV2|antwort',
        'lib/quantenSStelle.ts|eciesOeffnen|antwort',
        'lib/quantenSStelle.ts|eciesOeffnen|antwort',
        'lib/quantenSStelle.ts|merkleWurzel|antwort',
        'lib/quantenSStelle.ts|merkleWurzel|antwort',
        'lib/quantenSStelle.ts|merkleWurzel|antwort',
        'lib/quantenSStelleWegB.ts|merkleWurzel|antwort',
        // Eingaben: Empfänger einer Hülle, Stichprobe und Salze, die Vorlage.
        'lib/quantenSHuelle.ts|eciesVerschluesseln|eingabe',
        'lib/quantenSStelle.ts|probeHashV2|eingabe',
        'lib/quantenSStelle.ts|vorlageText|eingabe',
        'lib/quantenSStelleWegB.ts|vorlageText|eingabe',
        // Zustand und Nachweis im Gerät.
        'lib/quantenSInhaberin.ts|vorlageText|geraet',
        'lib/quantenSStelle.ts|eciesOeffnen|geraet',
        'lib/quantenSStelle.ts|eciesVerschluesseln|geraet',
        'lib/quantenSStelle.ts|merkleWurzel|geraet',
        'lib/quantenSStelleWegB.ts|merkleWurzel|geraet',
        'lib/quantenSStelleNachweis.ts|merklePfade|geraet',
      ].sort(),
    );
  });

  test('H1 der Prüfung von #211: Zustand null, Zahl, Text oder Liste ist zustand_unlesbar, kein TypeError', async () => {
    for (const roh of ['null', '5', '"x"', '[]', 'true']) {
      const w = welt(false);
      w.speicher.m.set(ALT, roh);
      expect(await fehlerVon(zustandLesen(w.u))).toEqual({ code: 'zustand_unlesbar', meldung: 'Zustand im Geraet unlesbar' });
      expect(await fehlerVon(zustandAnzeigen(w.u))).toEqual({ code: 'zustand_unlesbar', meldung: 'Zustand im Geraet unlesbar' });
    }
  });

  test('die Meldung bleibt unverändert; ohne Code ist code nicht gesetzt', () => {
    const f = new QuantenSFehler('Zustand im Geraet unlesbar', 'zustand_unlesbar');
    expect(f.message).toBe('Zustand im Geraet unlesbar');
    expect(f.code).toBe('zustand_unlesbar');
    expect(new ZustandVerloren('x', 'anker_beschaedigt')).toBeInstanceOf(QuantenSFehler);
    expect(Object.prototype.hasOwnProperty.call(new QuantenSFehler('x'), 'code')).toBe(false);
  });
});

describe('Nr. 140 Teil 2a: jeder Fehler der Inhaberin trägt seine Art', () => {
  const ARTEN = ['netz', 'antwort', 'eingabe', 'reihenfolge', 'kette', 'pruefung', 'geraet'] as const;
  const CODES = ['anker_beschaedigt', 'chiffrat_ausgetauscht', 'rest_ohne_anker', 'zustand_unlesbar', 'keine_ablage', 'kein_schluessel'] as const;
  const eigen = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

  async function artVon(f: () => unknown): Promise<{ art: string | undefined; code: string | undefined; meldung: string }> {
    try {
      await f();
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return { art: `kein QuantenSFehler: ${String(e)}`, code: undefined, meldung: '' };
      return { art: e.art, code: e.code, meldung: e.message };
    }
    return { art: 'kein Fehler', code: undefined, meldung: '' };
  }
  const antwort = (status: number, text: string) =>
    (async () => ({ status, ok: status >= 200 && status < 300, text: async () => text })) as unknown as typeof fetch;

  test('eine Art setzt art und keinen code; ein Code setzt code und die Art geraet', () => {
    for (const art of ARTEN) {
      const f = new QuantenSFehler('x', art);
      expect(f.art).toBe(art);
      expect(eigen(f, 'code')).toBe(false);
    }
    for (const code of CODES) {
      const f = new QuantenSFehler('x', code);
      expect([f.code, f.art]).toEqual([code, 'geraet']);
    }
    expect([new ZustandVerloren('x', 'anker_beschaedigt').art, new ZustandVerloren('x', 'chiffrat_ausgetauscht').art]).toEqual(['geraet', 'geraet']);
    const ohne = new QuantenSFehler('x');
    expect([eigen(ohne, 'code'), eigen(ohne, 'art')]).toEqual([false, false]);
  });

  test('Missbrauch: unbekannte Werte, Namen aus dem Prototyp und Werte, die kein Text sind, setzen weder code noch art', () => {
    const fremd: unknown[] = [
      'unbekannt', '', 'Netz', ' netz', 'toString', '__proto__', 'constructor', 'hasOwnProperty', 'valueOf',
      5, null, true, ['netz'], ['anker_beschaedigt'], { toString: () => 'netz' }, { toString: () => 'anker_beschaedigt' },
    ];
    for (const w of fremd) {
      const f = new QuantenSFehler('x', w as 'netz');
      expect([String(w), eigen(f, 'code'), eigen(f, 'art')]).toEqual([String(w), false, false]);
    }
  });

  test('Eingabe, Reihenfolge, Kette, Prüfung und die Codes des Zustands', async () => {
    const w = welt();
    expect(await artVon(() => neu(w.u, 1, 2, STELLEN))).toEqual({ art: 'eingabe', code: undefined, meldung: 'n oder v' });
    expect(await artVon(() => stelleLesen('kaputt'))).toEqual({ art: 'eingabe', code: undefined, meldung: 'Annahmestelle: Form adresse=schluessel' });
    const v = [{ adresse: '0x' + '11'.repeat(20), api: 'https://validator.test/api' }];
    expect(await artVon(() => abholen(w.u, 'ab'.repeat(32), v))).toEqual({ art: 'reihenfolge', code: undefined, meldung: 'erst eine Bestellung anlegen' });
    await neu(w.u, 64, 2, STELLEN);
    expect(await artVon(() => neu(w.u, 64, 2, STELLEN))).toEqual({ art: 'reihenfolge', code: undefined, meldung: 'es gibt schon eine Bestellung -- erst abholen oder vergessen' });
    const K = 'ab'.repeat(32);
    await zustandSchreiben(w.u, { ...(await zustandLesen(w.u))!, k: K });
    w.u.fetchFn = antwort(200, JSON.stringify({ k: K }));
    expect(await artVon(() => vergessen(w.u))).toEqual({ art: 'reihenfolge', code: undefined, meldung: 'der Token steht noch auf der Kette -- erst einloesen' });
    expect(await artVon(() => beendetAbweisen({ k: K, tot: true, urteil: 'tot' } as unknown as KettenStand))).toEqual({
      art: 'kette',
      code: undefined,
      meldung: 'der Token ist tot (Urteil der Kette) -- diese Vorlage gilt nicht mehr',
    });
    const z = { ...(await zustandLesen(w.u))!, basenHash: ['aa', 'bb'] };
    expect(await artVon(() => bestellungAus(w.u, z, '01'.repeat(32)))).toEqual({ art: 'pruefung', code: undefined, meldung: 'Chiffrate der Bestellung fehlen oder passen nicht' });
    const w2 = welt();
    w2.speicher.m.set(ANKER, 'kein json');
    expect(await artVon(() => zustandAnzeigen(w2.u))).toEqual({ art: 'geraet', code: 'anker_beschaedigt', meldung: 'Zustand im Geraet beschaedigt (Anker)' });
  });

  test('Gerät: defekter Zufall', async () => {
    const w = welt();
    const z0 = w.u.zufall;
    w.u.zufall = (n) => (n === 32 ? z0(n).slice(1) : z0(n));
    const z = { n: 64, v: 2, y: '00'.repeat(8), stellen: [STELLEN[0].adresse, STELLEN[1].adresse], stellenSchluessel: [STELLEN[0].schluessel, STELLEN[1].schluessel] } as Parameters<typeof zustandSchreiben>[1];
    expect(await artVon(() => zustandSchreiben(w.u, z))).toEqual({ art: 'geraet', code: undefined, meldung: 'Zufall' });
  });

  test('Netz: kein Netz, HTTP 503; Eingabe: Adresse des Knotens; Antwort: kein JSON, zu groß, fremdes K', async () => {
    const w = welt();
    const K = 'ab'.repeat(32);
    w.u.fetchFn = (async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    expect(await artVon(() => stand(w.u, K))).toEqual({ art: 'netz', code: undefined, meldung: 'Netz oder Antwort nicht lesbar' });
    w.u.fetchFn = antwort(503, '');
    expect(await artVon(() => stand(w.u, K))).toEqual({ art: 'netz', code: undefined, meldung: 'HTTP 503' });
    // Die Adresse eines Knotens gibt die Person ein (validatorenLesen); eine falsche ist eine Eingabe, kein Netzfehler.
    expect(await artVon(() => apiPruefen('http://knoten.test/api'))).toEqual({ art: 'eingabe', code: undefined, meldung: 'API: nur https, ohne Benutzerangabe' });
    expect(await artVon(() => apiPruefen('kein url'))).toEqual({ art: 'eingabe', code: undefined, meldung: 'API: keine Adresse' });
    w.u.fetchFn = antwort(200, '{kein json');
    expect(await artVon(() => stand(w.u, K))).toEqual({ art: 'antwort', code: undefined, meldung: 'Antwort nicht lesbar (kein JSON)' });
    w.u.fetchFn = antwort(200, '12345');
    expect(await artVon(() => holeJson(w.u, 'https://knoten.test/api/x', 4))).toEqual({ art: 'antwort', code: undefined, meldung: 'Antwort zu gross' });
    w.u.fetchFn = antwort(200, JSON.stringify({ k: 'cd'.repeat(32) }));
    expect(await artVon(() => stand(w.u, K))).toEqual({ art: 'antwort', code: undefined, meldung: 'Stand: fremdes K' });
  });

  // N2 der Prüfung von #214: Eine Ablehnung, die ein neuer Versuch nicht
  // behebt, heißt nie netz (die Seite sagt dort „versuche es später“).
  test('N2 der Prüfung von #214: HTTP-Fehler nach Status -- 409 kette, 5xx, 408 und 429 netz, jeder andere 4xx antwort', async () => {
    const w = welt();
    const K = 'ab'.repeat(32);
    const wallet = '0x' + '11'.repeat(20);
    const faelle: [number, string][] = [
      [409, 'kette'],
      [400, 'antwort'],
      [401, 'antwort'],
      [403, 'antwort'],
      [405, 'antwort'],
      [413, 'antwort'],
      [422, 'antwort'],
      [499, 'antwort'],
      [408, 'netz'],
      [429, 'netz'],
      [500, 'netz'],
      [502, 'netz'],
      [503, 'netz'],
      [599, 'netz'],
      [0, 'netz'],
      [304, 'netz'],
    ];
    for (const [status, art] of faelle) {
      w.u.fetchFn = antwort(status, '{"error":"x"}');
      expect([status, await artVon(() => holeJson(w.u, 'https://knoten.test/api/x', 4096))]).toEqual([status, { art, code: undefined, meldung: `HTTP ${status}` }]);
      expect([status, await artVon(() => einreichen(w.u, 's_binden', wallet, { k: K }))]).toEqual([status, { art, code: undefined, meldung: `Bindung: HTTP ${status}` }]);
    }
    // 404 einer Abfrage geht an den Aufrufer (stand: keine Note); beim Einreichen ist es eine Ablehnung wie 400.
    w.u.fetchFn = antwort(404, '');
    expect(await stand(w.u, K)).toBeNull();
    expect(await artVon(() => einreichen(w.u, 's_waehlen', wallet, { k: K }))).toEqual({ art: 'antwort', code: undefined, meldung: 'Wahl: HTTP 404' });
    w.u.fetchFn = antwort(409, '{"error":"rejected: x"}');
    expect(await artVon(() => einreichen(w.u, 's_ipfand_zurueck', wallet, { k: K }))).toEqual({ art: 'kette', code: undefined, meldung: 'Rückgabe des Pfands: HTTP 409' });
    expect(await artVon(() => stand(w.u, K))).toEqual({ art: 'kette', code: undefined, meldung: 'HTTP 409' });
    // Kein Netz beim Einreichen bleibt netz.
    w.u.fetchFn = (async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    expect(await artVon(() => einreichen(w.u, 's_anmelden', wallet, { k: K }))).toEqual({ art: 'netz', code: undefined, meldung: 'Netz' });
  });

  // H2 der Prüfung von #214: Der Dienst der Validatoren meldet ein unbekanntes
  // K und einen Dienst, der nicht bereit ist, mit 409. Ein 404 kommt nur, wenn
  // es unter der eingegebenen Adresse keinen solchen Dienst gibt.
  test('H2 der Prüfung von #214: 404 unter der Adresse eines Validators ist eine Eingabe, 409 die Kette; eine Antwort in falscher Form bleibt antwort', async () => {
    const w = welt();
    const K = 'ab'.repeat(32);
    const api = 'https://validator.test/api';
    w.u.fetchFn = antwort(404, '');
    expect(await artVon(() => abschnittHolen(w.u, api, K))).toEqual({
      art: 'eingabe',
      code: undefined,
      meldung: 'Abschnitt: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)',
    });
    expect(await artVon(() => validatorSchluessel(w.u, api))).toEqual({
      art: 'eingabe',
      code: undefined,
      meldung: 'Validator: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)',
    });
    w.u.fetchFn = antwort(409, '{"error":"rejected: kein Abschnitt zu diesem K"}');
    expect(await artVon(() => abschnittHolen(w.u, api, K))).toEqual({ art: 'kette', code: undefined, meldung: 'HTTP 409' });
    expect(await artVon(() => validatorSchluessel(w.u, api))).toEqual({ art: 'kette', code: undefined, meldung: 'HTTP 409' });
    w.u.fetchFn = antwort(200, '[]');
    expect(await artVon(() => abschnittHolen(w.u, api, K))).toEqual({ art: 'antwort', code: undefined, meldung: 'Abschnitt: keine Antwort' });
    w.u.fetchFn = antwort(200, JSON.stringify({ zaehlung: 1 }));
    expect(await artVon(() => abschnittHolen(w.u, api, K))).toEqual({ art: 'antwort', code: undefined, meldung: 'Abschnitt: Felder' });
    w.u.fetchFn = antwort(200, JSON.stringify({ schluessel: 'kein schluessel' }));
    expect(await artVon(() => validatorSchluessel(w.u, api))).toEqual({ art: 'antwort', code: undefined, meldung: 'Validator: kein Schluessel' });
    w.u.fetchFn = antwort(200, 'null');
    expect(await artVon(() => validatorSchluessel(w.u, api))).toEqual({ art: 'antwort', code: undefined, meldung: 'Validator: kein Schluessel' });
  });
});
