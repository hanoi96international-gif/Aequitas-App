// Verschluesselte Ablage mit Anker im sicheren Speicher: Vertauschen, Zuruecksetzen,
// Abbruch mittendrin, schlechter Zufall, Grenzen.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { AblageVerloren, geheimAblage, zufallHex, reihenInhalt } from '../geheimAblage';
import { QuantenSFehler } from '../quantenS';
import { drbg } from '../quantenSPraepTresor';
import type { Speicher } from '../quantenSInhaberin';

type Ort = { speicher: Speicher; ablage: Speicher; sicher: Map<string, string>; offen: Map<string, string>; zufall: (n: number) => Uint8Array };

function ort(): Ort {
  const lager = (m: Map<string, string>): Speicher => ({ lesen: async (k) => m.get(k) ?? null, schreiben: async (k, v) => void m.set(k, v), loeschen: async (k) => void m.delete(k) });
  const sicher = new Map<string, string>();
  const offen = new Map<string, string>();
  return { sicher, offen, speicher: lager(sicher), ablage: lager(offen), zufall: drbg('2c'.repeat(32)) };
}
const A = geheimAblage('aequitas.test.a', 100);
const ANKER = 'aequitas.test.a.anker';
const setzen = (m: Map<string, string>, alt: Map<string, string>) => {
  m.clear();
  alt.forEach((v, k) => m.set(k, v));
};

test('schreiben, lesen, ueberschreiben, loeschen; nichts liegt lesbar da', async () => {
  const u = ort();
  expect(await A.lesen(u)).toBeNull();
  for (const text of ['Geheimnis äöü €', '', 'zweiter Stand', 'dritter Stand']) {
    await A.schreiben(u, text);
    expect(await A.lesen(u)).toBe(text);
    if (text) expect([...u.offen.values(), ...u.sicher.values()].join()).not.toContain(text);
  }
  expect([u.offen.size, u.sicher.size]).toEqual([2, 1]);
  await A.loeschen(u);
  expect([await A.lesen(u), u.offen.size, u.sicher.size]).toEqual([null, 0, 0]);
});

test('jedes Schreiben nimmt eine neue Zufallszahl: derselbe Text sieht nie gleich aus', async () => {
  const u = ort();
  const gesehen = new Set<string>();
  for (let i = 0; i < 6; i++) {
    await A.schreiben(u, 'immer dasselbe');
    const { platz } = JSON.parse(u.sicher.get(ANKER)!) as { platz: number };
    gesehen.add(u.offen.get(`aequitas.test.a.${platz}`)!.slice(0, 24));
  }
  expect(gesehen.size).toBe(6);
});

test('fehlende, alte, veraenderte oder fremde Daten fallen auf und gelten nie als leer', async () => {
  const u = ort();
  await A.schreiben(u, 'eins');
  const eins = new Map(u.offen);
  await A.schreiben(u, 'zwei');
  await A.schreiben(u, 'drei');
  const drei = new Map(u.offen);
  const { platz } = JSON.parse(u.sicher.get(ANKER)!) as { platz: 0 | 1 };
  const [hier, dort] = [`aequitas.test.a.${platz}`, `aequitas.test.a.${1 - platz}`];
  const gut = drei.get(hier)!;
  const faelle: [string, () => void][] = [
    ['Ablage leer', () => u.offen.clear()],
    ['aelterer Stand', () => setzen(u.offen, eins)],
    ['der andere Platz', () => u.offen.set(hier, drei.get(dort)!)],
    ['ein Zeichen anders', () => u.offen.set(hier, (gut[0] === '0' ? '1' : '0') + gut.slice(1))],
    ['kein Hex', () => u.offen.set(hier, 'zz' + gut.slice(2))],
    ['leerer Eintrag', () => u.offen.set(hier, '')],
    ['riesiger Eintrag', () => u.offen.set(hier, 'ab'.repeat(100_000))],
  ];
  for (const [name, aendern] of faelle) {
    setzen(u.offen, drei);
    aendern();
    expect([name, await A.lesen(u).catch((e) => e instanceof AblageVerloren)]).toEqual([name, true]);
  }
  setzen(u.offen, drei);
  expect(await A.lesen(u)).toBe('drei');
});

test('ein unlesbarer Anker: weder lesen noch ueberschreiben', async () => {
  const u = ort();
  await A.schreiben(u, 'eins');
  const [gut, platz] = [JSON.parse(u.sicher.get(ANKER)!), new Map(u.offen)];
  for (const kaputt of ['{', 'null', '1', '{}', JSON.stringify({ ...gut, platz: 2 }), JSON.stringify({ ...gut, key: 'ab' }), JSON.stringify({ ...gut, hash: 5 })]) {
    u.sicher.set(ANKER, kaputt);
    await expect(A.lesen(u)).rejects.toThrow(AblageVerloren);
    await expect(A.schreiben(u, 'zwei')).rejects.toThrow(AblageVerloren);
    expect([u.sicher.get(ANKER), new Map(u.offen)]).toEqual([kaputt, platz]);
  }
});

test('ein fremder Name oder Schluessel oeffnet nichts, auch mit passendem Hash', async () => {
  const [u, B] = [ort(), geheimAblage('aequitas.test.b', 100)];
  await A.schreiben(u, 'eins');
  u.sicher.set('aequitas.test.b.anker', u.sicher.get(ANKER)!);
  u.offen.set('aequitas.test.b.0', u.offen.get('aequitas.test.a.0')!);
  await expect(B.lesen(u)).rejects.toThrow(AblageVerloren);
  u.sicher.set(ANKER, JSON.stringify({ ...JSON.parse(u.sicher.get(ANKER)!), key: '11'.repeat(32) }));
  await expect(A.lesen(u)).rejects.toThrow(AblageVerloren);
});

test('Abbruch beim Schreiben, davor und danach: der alte oder der neue Stand, nie keiner', async () => {
  for (const wo of ['ablage', 'speicher'] as const) {
    for (const danach of [false, true]) {
      const u = ort();
      await A.schreiben(u, 'alt');
      const echt = u[wo];
      u[wo] = { ...echt, schreiben: async (k, v, g) => {
        if (danach) await echt.schreiben(k, v, g);
        throw new Error('App beendet');
      } };
      await expect(A.schreiben(u, 'neu')).rejects.toThrow('App beendet');
      u[wo] = echt;
      expect(await A.lesen(u)).toBe(wo === 'speicher' && danach ? 'neu' : 'alt');
      await A.schreiben(u, 'weiter');
      expect(await A.lesen(u)).toBe('weiter');
    }
  }
});

test('Abbruch beim Loeschen: nie leer, solange etwas davon da ist, und beim zweiten Mal ist alles weg', async () => {
  for (const wo of ['ablage', 'speicher'] as const) {
    for (const stelle of [0, 1]) {
      const u = ort();
      for (const text of ['eins', 'zwei', 'drei']) await A.schreiben(u, text); // gueltig ist jetzt der erste Platz
      const echt = u[wo];
      let n = 0;
      u[wo] = { ...echt, loeschen: async (k) => {
        if (n++ === (wo === 'speicher' ? 0 : stelle)) throw new Error('App beendet');
        await echt.loeschen(k);
      } };
      await expect(A.loeschen(u)).rejects.toThrow('App beendet');
      u[wo] = echt;
      if (wo === 'ablage' && stelle === 0) expect(await A.lesen(u)).toBe('drei');
      else await expect(A.lesen(u)).rejects.toThrow(AblageVerloren);
      await A.loeschen(u);
      expect([await A.lesen(u), u.offen.size, u.sicher.size]).toEqual([null, 0, 0]);
    }
  }
});

test('der Anker ist weg: nach zwei Schreiben verloren statt leer, ein abgebrochenes erstes bleibt leer', async () => {
  const u = ort();
  await A.schreiben(u, 'eins');
  await A.schreiben(u, 'zwei');
  u.sicher.clear();
  await expect(A.lesen(u)).rejects.toThrow(AblageVerloren);
  await expect(A.schreiben(u, 'drei')).rejects.toThrow(AblageVerloren);
  await A.loeschen(u);
  await A.schreiben(u, 'neu');
  u.sicher.clear();
  expect(await A.lesen(u)).toBeNull();
  await A.schreiben(u, 'neu');
  expect(await A.lesen(u)).toBe('neu');
});

// Ohne Reihenfolge schrieben beide auf denselben Platz, und der Anker des einen passte
// nicht zum Chiffrat des anderen.
test('zwei Schreiber zugleich, auch ueber zwei Zugaenge: Es bleibt der letzte Stand', async () => {
  const zwei = geheimAblage('aequitas.test.a', 100);
  for (let lauf = 0; lauf < 6; lauf++) {
    const u = ort();
    let n = lauf;
    const langsam = (sp: Speicher): Speicher => {
      const warten = () => new Promise<void>((ok) => setTimeout(ok, (n++ * 7) % 5));
      return { lesen: async (k) => { await warten(); return sp.lesen(k); }, schreiben: async (k, v, g) => { await warten(); await sp.schreiben(k, v, g); }, loeschen: async (k) => { await warten(); await sp.loeschen(k); } };
    };
    const v = { ...u, speicher: langsam(u.speicher), ablage: langsam(u.ablage) };
    const gelesen = await Promise.all([A.schreiben(v, 'eins'), zwei.schreiben(v, 'zwei'), A.lesen(v), A.schreiben(v, 'drei'), zwei.loeschen(v), A.schreiben(v, 'vier'), zwei.lesen(v)]);
    expect([gelesen[2], gelesen[6], await A.lesen(u)]).toEqual(['zwei', 'vier', 'vier']);
    await Promise.all([A.schreiben(v, 'fuenf'), zwei.loeschen(v)]);
    expect(await A.lesen(u)).toBeNull();
  }
});

test('die Reihe haelt keinen gelesenen Text fest und ist danach leer', async () => {
  const u = ort();
  await A.schreiben(u, 'Geheimnis');
  const lauf = A.lesen(u);
  const [ende] = reihenInhalt();
  expect(await lauf).toBe('Geheimnis');
  expect(await ende).toBeUndefined();
  await Promise.allSettled([A.lesen(u), A.schreiben(u, 'x'.repeat(101))]);
  await new Promise((ok) => setTimeout(ok, 0));
  expect(reihenInhalt()).toEqual([]);
});

test('ist der Erste fertig, wartet ein Dritter noch auf den Zweiten', async () => {
  const u = ort();
  let weiter = () => {};
  const tor = new Promise<void>((ok) => (weiter = ok));
  const erster = A.schreiben(u, 'eins');
  const zweiter = A.schreiben({ ...u, ablage: { ...u.ablage, schreiben: async (k, v, g) => { await tor; await u.ablage.schreiben(k, v, g); } } }, 'zwei');
  await erster;
  await new Promise((ok) => setTimeout(ok, 0));
  const dritter = A.lesen(u);
  setTimeout(weiter, 5);
  expect(await dritter).toBe('zwei');
  await zweiter;
});

test('ein Fehler haelt das Naechste nicht auf', async () => {
  const u = ort();
  const [a, b] = await Promise.allSettled([A.schreiben(u, 'x'.repeat(101)), A.schreiben(u, 'gut')]);
  expect([a.status, b.status, await A.lesen(u)]).toEqual(['rejected', 'fulfilled', 'gut']);
});

test('ein halbes Zeichen: Der Fehler nennt den Text nicht', async () => {
  const u = ort();
  const e = await A.schreiben(u, 'Geheimnis\ud800').catch((x: Error) => x);
  expect(e).toBeInstanceOf(QuantenSFehler);
  expect(String(e)).not.toContain('Geheimnis');
  expect([u.offen.size, u.sicher.size]).toEqual([0, 0]);
});

test('Grenze: genau max Bytes gehen, eines mehr nicht, und es bleibt beim alten Stand', async () => {
  const u = ort();
  await A.schreiben(u, 'x'.repeat(100));
  expect(await A.lesen(u)).toHaveLength(100);
  for (const zuviel of ['x'.repeat(101), 'ä'.repeat(51)]) await expect(A.schreiben(u, zuviel)).rejects.toThrow('zu gross');
  expect(await A.lesen(u)).toBe('x'.repeat(100));
  // Auch beim Lesen, bevor etwas gerechnet wird.
  await geheimAblage('aequitas.test.a', 1000).schreiben(u, 'x'.repeat(101));
  await expect(A.lesen(u)).rejects.toThrow(AblageVerloren);
});

test('schlechter Zufall: kein Schluessel, keine Zufallszahl, nichts geschrieben', async () => {
  expect(zufallHex({ zufall: () => new Uint8Array([0, 0, 1]) }, 3)).toBe('000001');
  const schlecht: [(n: number) => unknown, string][] = [[() => new Uint8Array(0), 'leer'], [(n) => new Uint8Array(n), 'Nullen'], [(n) => new Uint8Array(n - 1).fill(7), 'zu kurz'], [(n) => new Uint8Array(n + 1).fill(7), 'zu lang'], [(n) => new Array(n).fill(7), 'kein Uint8Array'], [() => undefined, 'nichts']];
  for (const [zufall, name] of schlecht) {
    const u = { ...ort(), zufall: zufall as (n: number) => Uint8Array };
    expect(() => zufallHex(u, 12)).toThrow('Zufall');
    expect([name, await A.schreiben(u, 'eins').catch((e: Error) => e.message)]).toEqual([name, 'Zufall']);
    expect([u.offen.size, u.sicher.size]).toEqual([0, 0]);
  }
});

test('ohne Ablage auf dem Geraet: Fehler statt still nichts', async () => {
  const u = ort();
  await A.schreiben(u, 'eins');
  const ohne = { speicher: u.speicher, zufall: u.zufall };
  for (const f of [() => A.lesen(ohne), () => A.schreiben(ohne, 'zwei'), () => A.loeschen(ohne)]) await expect(f()).rejects.toThrow('keine Ablage');
  expect(await A.lesen(u)).toBe('eins');
});
