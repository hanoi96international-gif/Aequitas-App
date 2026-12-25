// OFFEN Nr. 223 und 224: Das Geraet merkt sich jedes Pfand der Inhaberin
// (lib/quantenSPfandListe.ts) und holt es nach der Frist von allein zurueck
// (pfaenderHolen in lib/quantenSInhaberin.ts), auch wenn der Knoten den Token
// schon vergessen hat. Dazu die Angriffe: ein Knoten, der ein Pfand
// verschweigt, eine beschaedigte und eine volle Liste.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { QuantenSFehler, adresseVon, pubVon } from '../quantenS';
import { PFAENDER_JE_RUNDE, PFAND_LEER_TAGE, SCHLUESSEL, SCHLUESSEL_WEG, ipfandZurueck, neu, pfaenderHolen, pfandHolen, vergessen, zustandAnzeigen, zustandLesen, zustandSchreiben, type Speicher, type Umgebung } from '../quantenSInhaberin';
import { PFAENDER, PFAENDER_MAX, pfaenderLesen, pfandMerken, pfandSetzen } from '../quantenSPfandListe';
import { drbg } from '../quantenSPraepTresor';

const API = 'https://knoten.test/api';
const TAG = 86400;
const FRIST = 7 * TAG;
const P = 3_300_000;
const kNr = (i: number) => i.toString(16).padStart(64, '0');
const K = 'ab'.repeat(32);
const stelle = (b: string) => ({ adresse: adresseVon(b.repeat(32)), schluessel: pubVon(b.repeat(32)) });

interface Token {
  tot?: boolean;
  /** Der Knoten zeigt den Token nicht (mehr). */
  weg?: boolean;
  pfand?: number;
  nach?: number;
}

function welt() {
  const speicher = (): Speicher & { m: Map<string, string> } => {
    const m = new Map<string, string>();
    return { m, lesen: async (k) => m.get(k) ?? null, schreiben: async (k, v) => void m.set(k, v), loeschen: async (k) => void m.delete(k) };
  };
  const w = {
    zeit: 1_800_000_000,
    kette: new Map<string, Token>(),
    fragen: [] as string[],
    rueckgaben: [] as string[],
    /** false = Der Knoten nimmt die Rueckgabe an, aber sie kommt nie auf die Kette. */
    bucht: true,
    /** HTTP-Status fuer jede Rueckgabe (sonst entscheidet die Kette) */
    status: 0,
    /** Mit dieser Regel lehnt die Kette jede faellige Rueckgabe ab. */
    regel: '',
    netz: new Set<string>(),
    speicher: speicher(),
    ablage: speicher(),
    u: undefined as unknown as Umgebung,
  };
  const antwort = (status: number, o: unknown = {}) => ({ ok: status === 200, status, text: async () => JSON.stringify(o) }) as unknown as Response;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const q = init?.body ? JSON.parse(init.body as string) : null;
    const k = q?.quanten_w.k ?? url.slice(-64);
    if (w.netz.has(k)) throw new Error('Netz');
    const e = w.kette.get(k);
    if (!q) {
      w.fragen.push(k);
      return e && !e.weg ? antwort(200, { k, ...(e.tot ? { tot: true } : {}), ...(e.pfand ? { pfand_inhaberin: e.pfand } : {}), ...(e.nach ? { pfand_inhaberin_zurueck_nach: e.nach } : {}) }) : antwort(404);
    }
    expect([url, q]).toEqual([`${API}/quanten-w/s_ipfand_zurueck`, { wallet: '', zeit: 0, quanten_w: { k } }]);
    w.rueckgaben.push(k);
    if (w.status) return antwort(w.status);
    // Der Text wie beim Knoten (handleQuantenW, quantenSIPfandZurueckBescheidLocked).
    const nein = (regel: string) => antwort(409, { error: `rejected: ${regel}: zu ${k.slice(0, 12)}` });
    if (!e?.pfand) return nein('quanten_s_pfand_unbekannt');
    if (!e.nach) return nein('quanten_s_pfand_gebunden');
    if (w.zeit <= e.nach) return nein('quanten_s_pfand_frist');
    if (w.regel) return nein(w.regel);
    if (w.bucht) delete e.pfand;
    return antwort(200);
  }) as unknown as typeof fetch;
  w.u = { fetchFn, speicher: w.speicher, ablage: w.ablage, zufall: drbg('5c'.repeat(32)), apiBasis: API, warten: async () => {}, jetzt: () => w.zeit * 1000 };
  return w;
}
type Welt = ReturnType<typeof welt>;

/** Den Token im Geraet nachstellen: abgeholt, gebunden (z gesetzt) oder nicht. */
async function imGeraet(w: Welt, k: string, gebunden: boolean): Promise<void> {
  await neu(w.u, 64, 2, [stelle('31'), stelle('32')]);
  await zustandSchreiben(w.u, { ...(await zustandLesen(w.u))!, k, ...(gebunden ? { z: 1 as const } : {}) });
}
const ks = async (w: Welt) => (await pfaenderLesen(w.ablage)).map((e) => e.k);
const art = async (p: Promise<unknown>) => p.then(() => 'kein Fehler', (e) => (e instanceof QuantenSFehler ? e.art : `fremd: ${e}`));

describe('Zurueckholen von allein', () => {
  test('vom Binden bis zur Rueckgabe: gefragt wird nur, wenn es etwas zu wissen gibt', async () => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.kette.set(K, {});
    expect(await pfaenderHolen(w.u)).toEqual({ geholt: [], offen: [] }); // noch nicht gebunden
    w.kette.set(K, { pfand: P });
    expect((await pfaenderHolen(w.u)).offen).toMatchObject([{ k: K, betrag: P, nach: 0 }]);

    w.kette.set(K, { tot: true, pfand: P, nach: w.zeit });
    await pfaenderHolen(w.u);
    expect(w.rueckgaben).toEqual([]); // die Frist endet gerade erst

    const nach = w.zeit + FRIST;
    w.zeit++;
    w.kette.set(K, { tot: true, pfand: P, nach });
    expect((await pfaenderHolen(w.u)).offen).toMatchObject([{ k: K, betrag: P, nach }]);
    w.fragen = [];
    w.zeit = nach; // noch nicht danach
    expect((await pfaenderHolen(w.u)).offen).toHaveLength(1);
    expect([w.fragen, w.rueckgaben]).toEqual([[], []]);

    w.zeit++;
    expect(await pfaenderHolen(w.u)).toEqual({ geholt: [K], offen: [] });
    expect(w.rueckgaben).toEqual([K]);
    // Erst wenn die Kette kein Pfand mehr kennt, vergisst das Geraet das K.
    expect(await ks(w)).toEqual([K]);
    expect(await pfaenderHolen(w.u)).toEqual({ geholt: [], offen: [] });
    expect([await ks(w), w.rueckgaben]).toEqual([[], [K]]);
  });

  test('der Knoten zeigt den Token nicht mehr, das Pfand liegt aber noch: es kommt trotzdem zurueck', async () => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, weg: true, pfand: P, nach: w.zeit - 1 });
    expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
    // Ob gebucht ist, sieht man dann nur an der Antwort auf eine zweite Anforderung.
    await pfaenderHolen(w.u);
    expect([await ks(w), w.rueckgaben]).toEqual([[], [K, K]]);
  });

  test('N2: angenommen, nie gebucht, und der Knoten zeigt den Token nicht mehr: Das K bleibt, bis die Kette kein Pfand mehr kennt', async () => {
    const w = welt();
    w.bucht = false;
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, weg: true, pfand: P, nach: w.zeit - 1 });
    for (let i = 0; i < 2 * PFAND_LEER_TAGE; i++) {
      await pfaenderHolen(w.u);
      expect(await ks(w)).toEqual([K]);
      w.zeit += TAG;
    }
    w.bucht = true;
    await pfaenderHolen(w.u);
    await pfaenderHolen(w.u);
    expect([w.kette.get(K)!.pfand, await ks(w)]).toEqual([undefined, []]);
  });

  test('angenommen, aber nie auf der Kette: Es fordert noch einmal an', async () => {
    const w = welt();
    w.bucht = false;
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, pfand: P, nach: w.zeit - 1 });
    expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
    expect((await pfaenderHolen(w.u)).geholt).toEqual([]);
    w.bucht = true;
    await pfaenderHolen(w.u);
    await pfaenderHolen(w.u);
    expect([await ks(w), w.rueckgaben]).toEqual([[], [K, K, K]]);
  });

  test('lehnt die Kette die Rueckgabe ab (etwa ein offener Nachweis), bleibt das Pfand offen', async () => {
    const w = welt();
    const nach = w.zeit - 1;
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, pfand: P, nach });
    w.status = 409;
    for (let i = 0; i < 3; i++) expect((await pfaenderHolen(w.u)).offen).toMatchObject([{ k: K, betrag: P, nach, leer: 0 }]);
    w.status = 0;
    expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
  });

  test.each(['quanten_s_pfand_gebunden', 'quanten_s_pfand_empfaenger', 'quanten_s_pfand_inaktiv'])('N3: Lehnt die Kette mit %s ab, liegt das Pfand noch: Das K bleibt, auch wenn der Knoten den Token nicht mehr zeigt', async (regel) => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, weg: true, pfand: P, nach: w.zeit - 1 });
    w.regel = regel;
    for (let tag = 0; tag < 2 * PFAND_LEER_TAGE; tag++) {
      await pfaenderHolen(w.u);
      w.zeit += TAG;
    }
    expect((await pfaenderLesen(w.ablage))[0]).toMatchObject({ k: K, leer: 0 });
    w.regel = '';
    expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
  });

  test('Knoten auf verschiedenem Stand: Sagt einer, das Pfand liegt noch, zaehlen die Tage ohne Pfand von vorn', async () => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, weg: true, pfand: P, nach: w.zeit - 1 });
    for (let tag = 0; tag < 2 * PFAND_LEER_TAGE; tag++) {
      w.regel = tag % 2 ? 'quanten_s_pfand_gebunden' : 'quanten_s_pfand_unbekannt';
      await pfaenderHolen(w.u);
      w.zeit += TAG;
    }
    w.regel = '';
    expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
  });

  test('wird eine angenommene Rueckgabe danach abgelehnt, steht das Pfand wieder als offen da', async () => {
    const w = welt();
    w.bucht = false;
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, pfand: P, nach: w.zeit - 1 });
    expect(await pfaenderHolen(w.u)).toEqual({ geholt: [K], offen: [] });
    w.regel = 'quanten_s_pfand_gebunden';
    expect((await pfaenderHolen(w.u)).offen).toMatchObject([{ k: K, betrag: P, geholt: false }]);
  });

  test('N5: von Hand und von allein zugleich: eine Rueckgabe; danach vergisst die naechste Runde das K', async () => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, pfand: P, nach: w.zeit - 1 });
    await Promise.all([pfandHolen(w.u, K), pfandHolen(w.u, K), pfaenderHolen(w.u), pfandHolen(w.u, K)]);
    await pfandHolen(w.u, K); // nicht mehr in der Liste: nichts zu tun
    expect([w.rueckgaben, await ks(w)]).toEqual([[K], []]);
    await pfandMerken(w.ablage, K);
    await expect(pfandHolen(w.u, K)).rejects.toThrow('kennt dieses Pfand nicht');
    w.kette.set(K, { tot: true, pfand: P, nach: w.zeit });
    expect(await art(pfandHolen(w.u, K))).toBe('kette');
    w.netz.add(K);
    expect(await art(pfandHolen(w.u, K))).toBe('netz');
    expect((await pfaenderLesen(w.ablage))[0].geholt).toBe(false);
  });

  test('den gebundenen Token im Geraet nimmt es selbst auf, einen ungebundenen nicht', async () => {
    const w = welt();
    await imGeraet(w, K, false);
    await pfaenderHolen(w.u);
    expect(await ks(w)).toEqual([]);
    await zustandSchreiben(w.u, { ...(await zustandLesen(w.u))!, z: 0 });
    w.kette.set(K, { pfand: P });
    expect((await pfaenderHolen(w.u)).offen).toMatchObject([{ k: K, betrag: P }]);
  });

  test('ist der Zustand des Tokens im Geraet nicht lesbar, kommen gemerkte Pfaender trotzdem zurueck', async () => {
    const w = welt();
    await imGeraet(w, K, true);
    await pfandMerken(w.ablage, kNr(1));
    w.kette.set(kNr(1), { tot: true, pfand: P, nach: w.zeit - 1 });
    const { lesen } = w.speicher;
    w.speicher.lesen = async (k) => { if (k.includes('inhaberin')) throw new Error('gesperrt'); return lesen(k); };
    expect((await pfaenderHolen(w.u)).geholt).toEqual([kNr(1)]);
  });

  test('Netzfehler: der Eintrag bleibt, zaehlt keinen Tag, und die uebrigen kommen dran', async () => {
    const w = welt();
    for (const i of [1, 2, 3]) {
      await pfandMerken(w.ablage, kNr(i));
      w.kette.set(kNr(i), { tot: true, pfand: P, nach: w.zeit - 1 });
    }
    w.netz.add(kNr(1));
    expect((await pfaenderHolen(w.u)).geholt).toEqual([kNr(2), kNr(3)]);
    expect((await pfaenderLesen(w.ablage))[0]).toEqual({ k: kNr(1), betrag: 0, nach: 0, zuletzt: w.zeit, leer: 0, geholt: false });
    w.netz.clear();
    // Auch, wenn erst die Rueckgabe scheitert und der Knoten den Token nicht mehr zeigt: Das ist kein Nein.
    w.status = 503;
    w.kette.get(kNr(1))!.weg = true;
    await pfaenderHolen(w.u);
    expect((await pfaenderLesen(w.ablage))[0]).toMatchObject({ k: kNr(1), leer: 0, geholt: false });
    w.status = 0;
    expect((await pfaenderHolen(w.u)).geholt).toEqual([kNr(1)]);
  });

  test('Netzfehler bei der Rueckgabe sagt gar nichts: Gezaehlte Tage und eine angenommene Rueckgabe bleiben stehen', async () => {
    const w = welt();
    const alt = { k: K, betrag: P, nach: 0, zuletzt: 0, leer: 3, geholt: true };
    await pfandMerken(w.ablage, K);
    await pfandSetzen(w.ablage, K, alt);
    w.status = 503;
    await pfaenderHolen(w.u);
    // zuletzt einen Tag zurueck: Er ist gleich wieder faellig.
    expect([await pfaenderLesen(w.ablage), w.rueckgaben]).toEqual([[{ ...alt, zuletzt: w.zeit - TAG }], [K]]);
  });

  test('viele Pfaender: je Runde hoechstens PFAENDER_JE_RUNDE Fragen, und jedes kommt dran', async () => {
    const w = welt();
    const alle = Array.from({ length: 2 * PFAENDER_JE_RUNDE + 3 }, (_, i) => kNr(i + 1));
    for (const k of alle) {
      await pfandMerken(w.ablage, k);
      w.kette.set(k, { pfand: P });
    }
    for (let i = 1; i <= 3; i++) {
      w.zeit++;
      await pfaenderHolen(w.u);
      expect(w.fragen).toHaveLength(i * PFAENDER_JE_RUNDE);
    }
    expect(new Set(w.fragen).size).toBe(alle.length);
  });

  test('zwei Runden und ein neues Pfand zugleich: eine Rueckgabe, kein Eintrag geht verloren', async () => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.kette.set(K, { tot: true, pfand: P, nach: w.zeit - 1 });
    for (const i of [1, 2]) w.kette.set(kNr(i), {});
    const r = await Promise.all([pfaenderHolen(w.u), pfandMerken(w.ablage, kNr(1)), pfaenderHolen(w.u), pfandMerken(w.ablage, kNr(2)), pfandMerken(w.ablage, kNr(1))]);
    expect((r[0] as { geholt: string[] }).geholt).toEqual([K]);
    expect([w.rueckgaben, await ks(w)]).toEqual([[K], [kNr(1), kNr(2)]]);
  });
});

describe('Angriffe und Fehler', () => {
  test('ein Knoten verschweigt das Pfand: Das K bleibt PFAND_LEER_TAGE Tage, gefragt wird einmal am Tag', async () => {
    for (const luege of [{ tot: true }, { weg: true }, {}]) {
      const w = welt();
      await pfandMerken(w.ablage, K);
      const echt = { pfand: P, nach: 0 };
      w.kette.set(K, echt);
      await pfaenderHolen(w.u);
      w.kette.set(K, luege);
      w.fragen = [];
      for (let tag = 1; tag < PFAND_LEER_TAGE; tag++) {
        for (let i = 0; i < 3; i++) await pfaenderHolen(w.u);
        expect(w.fragen).toHaveLength(tag);
        w.zeit += TAG;
      }
      // Zeigt es sich wieder, zaehlt es von vorn.
      w.kette.set(K, { tot: true, pfand: P, nach: w.zeit + 5 });
      expect((await pfaenderHolen(w.u)).offen).toMatchObject([{ k: K, leer: 0 }]);
    }
  });

  test('M1: nennt ein Knoten eine Frist in ferner Zukunft, fragt es nach acht Tagen wieder', async () => {
    for (const nach of [Number.MAX_SAFE_INTEGER, 4_000_000_000]) {
      const w = welt();
      await pfandMerken(w.ablage, K);
      const echt = w.zeit + FRIST;
      w.kette.set(K, { tot: true, pfand: P, nach });
      await pfaenderHolen(w.u);
      w.kette.set(K, { tot: true, pfand: P, nach: echt }); // danach wieder ehrlich
      w.fragen = [];
      w.zeit += 8 * TAG;
      await pfaenderHolen(w.u);
      expect(w.fragen).toEqual([]);
      w.zeit++;
      expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
    }
  });

  test('N1: die Liste ist voll, und der Token im Geraet steht nicht darin: Die faelligen kommen trotzdem zurueck, dann ist Platz fuer ihn', async () => {
    const w = welt();
    await imGeraet(w, K, true);
    w.kette.set(K, { pfand: P });
    for (let i = 1; i <= PFAENDER_MAX; i++) {
      await pfandMerken(w.ablage, kNr(i));
      w.kette.set(kNr(i), { tot: true, pfand: P, nach: w.zeit - 1 });
    }
    expect((await pfaenderHolen(w.u)).geholt).toHaveLength(PFAENDER_JE_RUNDE);
    // Erst fordert es alle an, dann vergisst es die ersten, und der Token kommt hinein.
    for (let i = 0; i < PFAENDER_MAX / PFAENDER_JE_RUNDE + 1; i++) await pfaenderHolen(w.u);
    expect([w.rueckgaben.length, (await ks(w)).includes(K)]).toEqual([PFAENDER_MAX, true]);
  });

  test('schreibt die Ablage nicht, ist das ein Fehler und kein "voll"', async () => {
    const w = welt();
    await imGeraet(w, K, true);
    w.ablage.schreiben = async () => { throw new Error('gesperrt'); };
    await expect(pfaenderHolen(w.u)).rejects.toThrow('gesperrt');
  });

  test.each([0, 3])('N4: acht Pfaender, die immer scheitern, halten das neunte nicht auf (%i Tage ohne Pfand)', async (leer) => {
    const w = welt();
    for (let i = 1; i <= PFAENDER_JE_RUNDE + 1; i++) {
      await pfandMerken(w.ablage, kNr(i));
      await pfandSetzen(w.ablage, kNr(i), { k: kNr(i), betrag: P, nach: w.zeit - 1, zuletzt: w.zeit - 2 * TAG, leer, geholt: false });
      if (i <= PFAENDER_JE_RUNDE) w.netz.add(kNr(i));
    }
    const neuntes = kNr(PFAENDER_JE_RUNDE + 1);
    w.kette.set(neuntes, { tot: true, pfand: P, nach: w.zeit - 1 });
    expect((await pfaenderHolen(w.u)).geholt).toEqual([]);
    expect((await pfaenderHolen(w.u)).geholt).toEqual([neuntes]);
    // Kommt das Netz wieder, sind sie gleich dran, und kein Tag hat gezaehlt.
    expect((await pfaenderLesen(w.ablage)).filter((e) => e.k !== neuntes).map((e) => e.leer)).toEqual(Array(PFAENDER_JE_RUNDE).fill(leer));
    w.netz.clear();
    for (let i = 1; i <= PFAENDER_JE_RUNDE; i++) w.kette.set(kNr(i), { tot: true, pfand: P, nach: w.zeit - 1 });
    const jetzt = [...(await pfaenderHolen(w.u)).geholt, ...(await pfaenderHolen(w.u)).geholt];
    expect(jetzt).toHaveLength(PFAENDER_JE_RUNDE);
  });

  test('nur die Regel quanten_s_pfand_unbekannt heisst: kein Pfand mehr', async () => {
    const w = welt();
    w.kette.set(K, {});
    expect(await ipfandZurueck(w.u, K)).toBe(false);
    const echt = w.u.fetchFn;
    for (const error of ['rejected: quanten_s_pfand_frist: quanten_s_pfand_unbekannt', 'quanten_s_pfand_unbekannt', '', 'rejected: quanten_s_pfand_unbekannt_x: y', `${'x'.repeat(300)}rejected: quanten_s_pfand_unbekannt: y`]) {
      w.u.fetchFn = (async () => ({ ok: false, status: 409, text: async () => JSON.stringify({ error }) })) as unknown as typeof fetch;
      expect(await art(ipfandZurueck(w.u, K))).toBe('kette');
    }
    w.u.fetchFn = (async () => ({ ok: false, status: 503, text: async () => 'rejected: quanten_s_pfand_unbekannt: x' })) as unknown as typeof fetch;
    expect(await art(ipfandZurueck(w.u, K))).toBe('netz');
    w.u.fetchFn = echt;
  });

  test('ist wirklich keines (mehr) da, vergisst es das K nach PFAND_LEER_TAGE Tagen', async () => {
    for (const stand of [undefined, { tot: true }]) {
      const w = welt();
      await pfandMerken(w.ablage, K);
      if (stand) w.kette.set(K, stand);
      for (let tag = 0; tag < PFAND_LEER_TAGE; tag++) {
        expect(await ks(w)).toEqual([K]);
        await pfaenderHolen(w.u);
        w.zeit += TAG;
      }
      expect(await ks(w)).toEqual([]);
    }
  });

  test('lebt der Token noch ohne Pfand (die Bindung steht aus), zaehlt kein Tag', async () => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.kette.set(K, {});
    for (let tag = 0; tag < 2 * PFAND_LEER_TAGE; tag++) {
      await pfaenderHolen(w.u);
      w.zeit += TAG;
    }
    expect(await ks(w)).toEqual([K]);
  });

  test('ging die Uhr vor und stimmt wieder, wartet es nicht bis dahin', async () => {
    const w = welt();
    await pfandMerken(w.ablage, K);
    w.zeit += 1000 * TAG;
    await pfaenderHolen(w.u);
    w.zeit -= 1000 * TAG;
    w.kette.set(K, { tot: true, pfand: P, nach: w.zeit - 1 });
    expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
  });

  test('beschaedigte Liste: Jedes K, das noch zu finden ist, bleibt', async () => {
    const w = welt();
    for (const i of [1, 2, 3]) await pfandMerken(w.ablage, kNr(i));
    const gut = w.ablage.m.get(PFAENDER)!;
    const l = JSON.parse(gut);
    const falsch = [gut.slice(0, -3), `[${gut}`, JSON.stringify([...l, l[0]]), JSON.stringify([{ ...l[0], betrag: -1 }, l[1], l[2]]), JSON.stringify([{ ...l[0], leer: 'x' }, l[1], l[2]]), JSON.stringify([l[0].k, l[1], l[2]]), JSON.stringify([...l, null])];
    for (const f of falsch) {
      w.ablage.m.set(PFAENDER, f);
      // Betraege und Zeiten daraus gelten nicht: Die Kette wird neu gefragt.
      expect(await pfaenderLesen(w.ablage)).toEqual([1, 2, 3].map((i) => ({ k: kNr(i), betrag: 0, nach: 0, zuletzt: 0, leer: 0, geholt: false })));
      await pfandMerken(w.ablage, K);
      expect([await ks(w), JSON.parse(w.ablage.m.get(PFAENDER)!).length]).toEqual([[kNr(1), kNr(2), kNr(3), K], 4]);
    }
    for (const f of ['', 'x', 'null', '{}', '7', 'ab'.repeat(33)]) {
      w.ablage.m.set(PFAENDER, f);
      expect(await ks(w)).toEqual([]);
    }
    // Uebergross: begrenzt gelesen, hoechstens PFAENDER_MAX Eintraege.
    w.ablage.m.set(PFAENDER, Array.from({ length: 20 * PFAENDER_MAX }, (_, i) => kNr(i)).join(','));
    expect(await ks(w)).toHaveLength(PFAENDER_MAX);
  });

  test('voll, ohne Ablage oder mit einer, die nicht schreibt: Merken wirft, und alles Gemerkte bleibt', async () => {
    const w = welt();
    for (let i = 0; i < PFAENDER_MAX; i++) await pfandMerken(w.ablage, kNr(i));
    expect(await art(pfandMerken(w.ablage, K))).toBe('reihenfolge');
    await pfandMerken(w.ablage, kNr(7)); // steht schon da
    expect(await ks(w)).toHaveLength(PFAENDER_MAX);
    expect(await art(pfandMerken(undefined, K))).toBe('geraet');
    for (const k of ['', 'xyz', K.toUpperCase(), K + 'a']) expect(await art(pfandMerken(w.ablage, k))).toBe('eingabe');
    await pfandSetzen(w.ablage, kNr(7), null);
    await expect(pfandMerken({ ...w.ablage, schreiben: async () => { throw new Error('voll'); } }, K)).rejects.toThrow('voll');
    await pfandMerken(w.ablage, K); // Ein Fehler haelt das naechste nicht auf.
    expect((await ks(w)).includes(K)).toBe(true);
    // Was nicht mehr in der Liste steht, kommt durch eine spaete Antwort nicht zurueck.
    await pfandSetzen(w.ablage, kNr(7), { k: kNr(7), betrag: 1, nach: 1, zuletzt: 1, leer: 0, geholt: false });
    expect((await ks(w)).includes(kNr(7))).toBe(false);
  });
});

describe('vergessen (Nr. 223)', () => {
  test('ein beendeter Token laesst sich vergessen; sein Pfand bleibt gemerkt und kommt zurueck', async () => {
    const w = welt();
    await imGeraet(w, K, true);
    const nach = w.zeit + FRIST;
    w.kette.set(K, { tot: true, pfand: P, nach });
    await vergessen(w.u);
    expect([await zustandAnzeigen(w.u), await ks(w)]).toEqual([null, [K]]);
    await neu(w.u, 64, 2, [stelle('31'), stelle('32')]); // das Geraet ist frei
    w.zeit = nach + 1;
    w.kette.get(K)!.weg = true;
    expect((await pfaenderHolen(w.u)).geholt).toEqual([K]);
  });

  test('kennt der Knoten den Token nicht mehr, bleibt sein K ebenso gemerkt; ohne Bindung gab es kein Pfand', async () => {
    for (const gebunden of [true, false]) {
      const w = welt();
      await imGeraet(w, K, gebunden);
      await vergessen(w.u);
      expect([await zustandAnzeigen(w.u), await ks(w)]).toEqual([null, gebunden ? [K] : []]);
    }
  });

  test('nur tot: true heisst beendet; jede andere Angabe schuetzt den Token weiter', async () => {
    const w = welt();
    await imGeraet(w, K, true);
    for (const tot of [undefined, false, 1, 'true', null]) {
      w.kette.set(K, { tot } as Token);
      w.u.fetchFn = (async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ k: K, tot }) })) as unknown as typeof fetch;
      expect(await art(vergessen(w.u))).toBe('reihenfolge');
      expect(await art(vergessen(w.u, { verlorenAufraeumen: true }))).toBe('reihenfolge');
    }
    expect((await zustandLesen(w.u))?.k).toBe(K);
  });

  // Nr. 222: Der Token steht noch auf der Kette, aber der Schluessel der Inhaberin ist weg.
  test('ohne Schluessel der Inhaberin raeumt vergessen einen lebenden Token nur mit seinem K; sein Pfand bleibt gemerkt', async () => {
    for (const weg of ['fehlt', 'nicht lesbar'] as const) {
      const w = welt();
      await imGeraet(w, K, true);
      w.kette.set(K, { tot: false, pfand: P } as unknown as Token);
      // Mit Schluessel bleibt er in jedem Fall.
      expect(await art(vergessen(w.u, { tokenAufgeben: K, verlorenAufraeumen: true }))).toBe('reihenfolge');
      const lesen = w.u.speicher.lesen;
      w.u.speicher.lesen = async (n) => {
        if (n !== SCHLUESSEL) return lesen(n);
        throw new Error('Abfrage abgebrochen');
      };
      await expect(vergessen(w.u, { tokenAufgeben: K })).rejects.toThrow('Abfrage abgebrochen');
      w.u.speicher.lesen = async (n) => {
        if (n !== SCHLUESSEL) return lesen(n);
        if (weg === 'fehlt') return null;
        throw new Error(SCHLUESSEL_WEG);
      };
      for (const opt of [undefined, { verlorenAufraeumen: true }, { tokenAufgeben: 'cd'.repeat(32) }, { tokenAufgeben: '' }]) expect(await art(vergessen(w.u, opt))).toBe('reihenfolge');
      expect((await zustandLesen(w.u))?.k).toBe(K);
      await vergessen(w.u, { tokenAufgeben: K });
      expect([await zustandAnzeigen(w.u), await ks(w)]).toEqual([null, [K]]);
    }
  });

  test('laesst sich das Pfand nicht merken, bleibt der Token im Geraet', async () => {
    const w = welt();
    await imGeraet(w, K, true);
    w.kette.set(K, { tot: true, pfand: P, nach: 1 });
    const { schreiben } = w.ablage;
    w.ablage.schreiben = async (k, v, g) => { if (k === PFAENDER) throw new Error('voll'); return schreiben(k, v, g); };
    await expect(vergessen(w.u)).rejects.toThrow('voll');
    expect((await zustandLesen(w.u))?.k).toBe(K);
  });
});
