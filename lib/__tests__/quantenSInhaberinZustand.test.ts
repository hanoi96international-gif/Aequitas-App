// Zustand der Inhaberin ohne die Grenze von SecureStore (B4b-4c-2b′,
// lib/quantenSInhaberin.ts): mit Ablage liegt er AES-256-GCM-verschlüsselt dort,
// im SecureStore nur der Anker (Schlüssel, Platz, Hash). Angriffe: Chiffrat
// getauscht, alter Stand zurückgespielt, Anker verändert; Abbruch zwischen
// Platz und Anker; alter Zustand im SecureStore wird übernommen.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { adresseVon, hexZuBits, pubVon } from '../quantenS';
import { ZUSTAND_MAX_SECURESTORE, neu, vergessen, zustandAnzeigen, zustandLesen, zustandSchreiben, type Speicher, type Umgebung } from '../quantenSInhaberin';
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
    await neu(w.u, 16384, 16, STELLEN);
    const z = (await zustandLesen(w.u))!;
    expect(z.n).toBe(16384);
    expect([...w.speicher.m.keys()].sort()).toEqual([ANKER, 'aequitas.quantenS.inhaberin.schluessel']);
    for (const v of w.speicher.m.values()) expect(v.length).toBeLessThanOrEqual(ZUSTAND_MAX_SECURESTORE);
    expect([...w.ablage.m.keys()]).toEqual([CT + 0]);
    const y = hexZuBits(z.y, z.n);
    expect(w.ablage.m.get(CT + 0)!).not.toContain(z.y);
    expect(y).toHaveLength(16384);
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
    await expect(neu(w.u, 16384, 16, STELLEN)).rejects.toThrow('n zu gross fuer den Speicher dieses Geraets');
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
