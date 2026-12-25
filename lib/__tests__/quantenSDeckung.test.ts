/**
 * lib/quantenSDeckung.ts: Deckung und Pfand eines Tokens vom Konto der Wallet,
 * der Fehlbetrag aus ihrem Tresor. Geprueft werden Rechnung, Grenzen und dass bei
 * unlesbaren oder falschen Antworten kein Plan entsteht.
 */
import { ABWARTEN_MS, ABWARTEN_VERSUCHE, AUSKUNFT_FRIST_MS, bedarfFuer, deckungAbwarten, deckungPlanen, kontostandAus, pfandFuer, pfandPlanen, zielFuer, type DeckungWege } from '../quantenSDeckung';
import { QuantenSFehler } from '../quantenS';
import type { WirtschaftKonto } from '../ueberweisung';

const WALLET = '0x' + 'a'.repeat(40);
const TRESOR = '0x' + 'b'.repeat(40);
const FREI: WirtschaftKonto = { art: 'mensch', guthaben: 0, aktiv: true, gleichgewicht: true };
const MIT_GEBUEHR: WirtschaftKonto = { art: 'frei', guthaben: 0, aktiv: true };

function wege(o: { wallet?: number | null; tresor?: number | null; adresse?: string | null; konto?: WirtschaftKonto | Error } = {}) {
  const gefragt: string[] = [];
  const w: DeckungWege = {
    guthaben: async (a) => {
      gefragt.push(a);
      if (a === WALLET) return o.wallet === undefined ? 0 : o.wallet;
      return o.tresor === undefined ? 0 : o.tresor;
    },
    tresor: async () => (o.adresse === undefined ? TRESOR : o.adresse),
    konto: async (a) => {
      if (a !== TRESOR) throw new Error('Gebuehr nicht fuer den Absender gefragt');
      if (o.konto instanceof Error) throw o.konto;
      return o.konto ?? FREI;
    },
  };
  return { w, gefragt };
}

async function grund(p: Promise<unknown>): Promise<{ text: string; art: unknown }> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(QuantenSFehler);
    return { text: (e as QuantenSFehler).message, art: (e as QuantenSFehler).art };
  }
  throw new Error('kein Fehler');
}

describe('Pfand und Bedarf', () => {
  test('Pfand wie im Knoten (TestQuantenSIPfand_Hoehe), auch bei krummen Betraegen', () => {
    for (const [d, soll] of [[1_000_000, 1_100_000], [1_000_001, 1_100_002], [99, 109], [100, 110], [1, 2]]) expect([d, pfandFuer(d)]).toEqual([d, soll]);
    expect(pfandFuer(4_000_000_000_000_001)).toBe(4_400_000_000_000_002);
  });
  test('Bedarf: Deckung und Pfand zusammen', () => expect(bedarfFuer(1_000_001)).toBe(2_100_003));
  test('Ziel: Bedarf und ein Tausendstel, aufgerundet', () => {
    expect(zielFuer(1_000_001)).toBe(2_100_003 + 2_101);
    expect(zielFuer(1_000_000)).toBe(2_100_000 + 2_100);
  });
  test('das Ziel deckt den Bedarf auch nach zwei Tagesrunden der Umlaufabgabe (0,5 % im Monat)', () => {
    const rate = 0.005 / 30;
    for (const d of [1_000_000, 5_000_000, 999_999_999]) expect(zielFuer(d) * (1 - rate) ** 2).toBeGreaterThan(bedarfFuer(d));
  });
});

// Deckung 5 AEQ braucht 5 + 5,5 = 10,5 AEQ auf der Wallet, dazu 0,0105 Reserve.
const D = 5_000_000;
const BEDARF = 10_500_000;
const ZIEL = 10_510_500;

describe('deckungPlanen', () => {
  test('reicht die Wallet genau, kommt nichts aus dem Tresor, und er wird nicht gefragt', async () => {
    const { w, gefragt } = wege({ wallet: 10.5105, tresor: 100 });
    expect(await deckungPlanen(w, WALLET.toUpperCase().replace('0X', '0x'), D)).toEqual({ ausgeber: WALLET, deckung: D, bedarf: BEDARF, ziel: ZIEL, ausTresor: null });
    expect(gefragt).toEqual([WALLET]);
  });

  test('sonst genau der Fehlbetrag, in Mikro-AEQ und in der Einheit der Ueberweisung', async () => {
    const p = await deckungPlanen(wege({ wallet: 1.25, tresor: 100 }).w, WALLET, D);
    expect(p).toMatchObject({ deckung: D, bedarf: BEDARF, ziel: ZIEL });
    expect(p.ausTresor).toEqual({ von: TRESOR, mikro: 9_260_500, wei: 9_260_500_000_000_000_000n, gebuehr: 0 });
  });

  test('liegt nur die Deckung auf der Wallet, fehlt das Pfand: Es kommt mit aus dem Tresor', async () => {
    expect((await deckungPlanen(wege({ wallet: 5, tresor: 100 }).w, WALLET, D)).ausTresor?.mikro).toBe(5_510_500);
    expect((await grund(deckungPlanen(wege({ wallet: 5, tresor: 0 }).w, WALLET, D))).art).toBe('kette');
  });

  test('ein Mikro-AEQ zu wenig ist zu wenig; die Kommazahl des Knotens rundet nichts weg', async () => {
    expect((await deckungPlanen(wege({ wallet: 10.510499, tresor: 1 }).w, WALLET, D)).ausTresor?.mikro).toBe(1);
    // 2,01 mal 10^6 ergibt als Kommazahl 2009999,99...: Abgerundet fehlte ein Mikro-AEQ.
    expect(Math.floor(2.01 * 1_000_000)).toBe(2_009_999);
    expect((await deckungPlanen(wege({ wallet: 2.01, tresor: 10 }).w, WALLET, 1_000_000)).ausTresor?.mikro).toBe(92_100);
  });

  test('die Gebuehr kommt obendrauf und muss im Tresor liegen', async () => {
    const gut = await deckungPlanen(wege({ wallet: 0.5105, tresor: 10.01, konto: MIT_GEBUEHR }).w, WALLET, D);
    expect(gut.ausTresor).toMatchObject({ mikro: 10_000_000, gebuehr: 10_000 });
    expect((await grund(deckungPlanen(wege({ wallet: 0.5, tresor: 10.009999, konto: MIT_GEBUEHR }).w, WALLET, D))).art).toBe('kette');
  });

  test('reicht beides zusammen nicht oder gibt es keinen Tresor: kein Plan', async () => {
    expect((await grund(deckungPlanen(wege({ wallet: 1, tresor: 9.499999 }).w, WALLET, D))).art).toBe('kette');
    expect((await grund(deckungPlanen(wege({ wallet: 1, tresor: 100, adresse: null }).w, WALLET, D))).art).toBe('kette');
  });

  // N1 der Pruefung von #247
  test('die Reserve ist keine Bedingung: Fehlt nur sie, geht es ohne sie', async () => {
    const bedarf = { ausgeber: WALLET, deckung: D, bedarf: BEDARF };
    // Kein Tresor, oder er gibt sie nicht her: Der Plan nimmt, was da ist.
    for (const o of [{ wallet: 10.5, adresse: null }, { wallet: 10.5, tresor: 0.010499 }, { wallet: 10.505, tresor: 0 }]) {
      expect(await deckungPlanen(wege(o).w, WALLET, D)).toEqual({ ...bedarf, ziel: o.wallet * 1_000_000, ausTresor: null });
    }
    expect((await deckungPlanen(wege({ wallet: 10.5, tresor: 0.0105 }).w, WALLET, D)).ausTresor?.mikro).toBe(10_500);
    // Der Tresor reicht genau bis zum Bedarf, auch mit Gebuehr.
    expect(await deckungPlanen(wege({ wallet: 1, tresor: 9.5 }).w, WALLET, D)).toMatchObject({ ...bedarf, ziel: BEDARF, ausTresor: { mikro: 9_500_000 } });
    expect(await deckungPlanen(wege({ wallet: 0.5, tresor: 10.01, konto: MIT_GEBUEHR }).w, WALLET, D)).toMatchObject({ ziel: BEDARF, ausTresor: { mikro: 10_000_000, gebuehr: 10_000 } });
    // Ein Mikro-AEQ unter dem Bedarf bleibt zu wenig.
    expect((await grund(deckungPlanen(wege({ wallet: 10.499999, adresse: null }).w, WALLET, D))).art).toBe('kette');
    expect((await grund(deckungPlanen(wege({ wallet: 10.499999, tresor: 0 }).w, WALLET, D))).art).toBe('kette');
  });

  // N7 der Pruefung von #248
  test('fehlt nur die Reserve, haelt ein unlesbarer Tresor den Plan nicht auf; fehlt mehr, schon', async () => {
    const ohne = { ausgeber: WALLET, deckung: D, bedarf: BEDARF, ziel: BEDARF, ausTresor: null };
    const wirft = async () => { throw new Error('weg'); };
    const kaputt = (wallet: number): DeckungWege[] => [
      wege({ wallet, tresor: null }).w,
      wege({ wallet, tresor: NaN }).w,
      wege({ wallet, tresor: 100, konto: new Error('weg') }).w,
      wege({ wallet, tresor: 100, adresse: 'x' }).w,
      { ...wege({ wallet, tresor: 100 }).w, tresor: wirft },
    ];
    for (const w of kaputt(10.5)) expect(await deckungPlanen(w, WALLET, D)).toEqual(ohne);
    for (const w of kaputt(10.499999)) await expect(deckungPlanen(w, WALLET, D)).rejects.toThrow();
  });

  test('unlesbare Auskunft: kein Plan, auch wenn der Tresor voll waere', async () => {
    expect(await grund(deckungPlanen(wege({ wallet: null, tresor: 100 }).w, WALLET, D))).toEqual({ text: 'Guthaben nicht lesbar', art: 'netz' });
    expect((await grund(deckungPlanen(wege({ wallet: 1, tresor: null }).w, WALLET, D))).art).toBe('netz');
    expect((await grund(deckungPlanen(wege({ wallet: 1, tresor: 100, konto: new Error('weg') }).w, WALLET, D))).art).toBe('netz');
    const wirft: DeckungWege = { ...wege().w, guthaben: async () => { throw new Error('Netz'); } };
    expect((await grund(deckungPlanen(wirft, WALLET, D))).art).toBe('netz');
  });

  test.each([NaN, Infinity, -1, 1e300])('Guthaben %p des Knotens gibt keinen Plan', async (g) => {
    expect((await grund(deckungPlanen(wege({ wallet: g, tresor: 100 }).w, WALLET, D))).art).toBe('antwort');
    expect((await grund(deckungPlanen(wege({ wallet: 1, tresor: g }).w, WALLET, D))).art).toBe('antwort');
  });

  test('eine Gebuehr, die keine Zahl ergibt, gibt keinen Plan', async () => {
    const kaputt = { ...MIT_GEBUEHR, art: 'mensch', gebuehrenfrei_rest_monat: 'viel' as unknown as number };
    expect((await grund(deckungPlanen(wege({ wallet: 0, tresor: 100, konto: kaputt }).w, WALLET, D))).art).toBe('antwort');
  });

  test('falscher Betrag, falsche Wallet, falscher Tresor', async () => {
    for (const d of [0, -1, 999_999, 1_000_000.5, NaN, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
      const { w, gefragt } = wege({ wallet: 100 });
      expect((await grund(deckungPlanen(w, WALLET, d))).art).toBe('eingabe');
      expect(gefragt).toEqual([]);
    }
    expect((await grund(deckungPlanen(wege().w, '0x12', D))).art).toBe('eingabe');
    // Der Tresor darf nie die Wallet selbst sein: Das Senden braechte nichts dazu.
    expect((await grund(deckungPlanen(wege({ wallet: 1, tresor: 100, adresse: WALLET }).w, WALLET, D))).art).toBe('geraet');
    expect((await grund(deckungPlanen(wege({ wallet: 1, tresor: 100, adresse: 'x' }).w, WALLET, D))).art).toBe('geraet');
  });
});

describe('pfandPlanen: der Token ist schon ausgegeben', () => {
  const PFAND = pfandFuer(D);
  test('nur noch das Pfand mit Reserve, nicht noch einmal die Deckung', async () => {
    expect(await pfandPlanen(wege({ wallet: 5.5055 }).w, WALLET, D)).toEqual({ ausgeber: WALLET, deckung: D, bedarf: PFAND, ziel: PFAND + 5_500, ausTresor: null });
    const p = await pfandPlanen(wege({ wallet: 1, tresor: 100 }).w, WALLET, D);
    expect(p).toMatchObject({ bedarf: PFAND, ziel: PFAND + 5_500, ausTresor: { von: TRESOR, mikro: PFAND + 5_500 - 1_000_000 } });
    expect(p.ausTresor!.wei).toBe(BigInt(p.ausTresor!.mikro) * 10n ** 12n);
  });

  test('gibt der Tresor die Reserve nicht her, genau das Pfand; ein Mikro-AEQ weniger, und es gibt keinen Plan', async () => {
    expect(await pfandPlanen(wege({ wallet: 5.499999, tresor: 0.000001 }).w, WALLET, D)).toMatchObject({ ziel: PFAND, ausTresor: { mikro: 1 } });
    expect((await grund(pfandPlanen(wege({ wallet: 5.499998, tresor: 0.000001 }).w, WALLET, D))).art).toBe('kette');
    expect((await grund(pfandPlanen(wege({ wallet: 5.499999, adresse: null }).w, WALLET, D))).art).toBe('kette');
    expect(await pfandPlanen(wege({ wallet: 5.5, adresse: null }).w, WALLET, D)).toMatchObject({ ziel: PFAND, ausTresor: null });
  });

  test('dieselben Pruefungen wie deckungPlanen', async () => {
    for (const d of [0, 1.5, NaN, -1, Number.MAX_SAFE_INTEGER]) expect((await grund(pfandPlanen(wege().w, WALLET, d))).art).toBe('eingabe');
    expect((await grund(pfandPlanen(wege().w, '0x12', D))).art).toBe('eingabe');
    expect((await grund(pfandPlanen(wege({ wallet: null }).w, WALLET, D))).art).toBe('netz');
  });

  test('deckungAbwarten wartet dann nur auf das Pfand', async () => {
    const plan = await pfandPlanen(wege({ wallet: 1, tresor: 100 }).w, WALLET, D);
    expect(await deckungAbwarten(wege({ wallet: 5.5 }).w, plan, async () => {})).toBe(true);
    expect(await deckungAbwarten(wege({ wallet: 5.499999 }).w, plan, async () => {})).toBe(false);
  });
});

describe('deckungAbwarten', () => {
  const plan = { ausgeber: WALLET, deckung: D, bedarf: BEDARF, ziel: ZIEL, ausTresor: null };

  test('wartet, bis es reicht; ein Lesefehler dazwischen beendet nichts', async () => {
    // Es wartet auf den Bedarf, nicht auf die Reserve (N2 der Pruefung von #247).
    const staende: (number | null)[] = [5, null, 10.499999, 10.5];
    const pausen: number[] = [];
    const w: DeckungWege = { ...wege().w, guthaben: async () => staende.shift()! };
    expect(await deckungAbwarten(w, plan, async (ms) => void pausen.push(ms))).toBe(true);
    expect(pausen).toEqual([ABWARTEN_MS, ABWARTEN_MS, ABWARTEN_MS]);
  });

  test('hoert nach ABWARTEN_VERSUCHE auf und meldet false', async () => {
    let n = 0;
    const w: DeckungWege = { ...wege().w, guthaben: async () => { n++; return 5; } };
    expect(await deckungAbwarten(w, plan, async () => {})).toBe(false);
    expect(n).toBe(ABWARTEN_VERSUCHE);
  });
});

// MISSBRAUCH: Ein Knoten haelt die Verbindung offen und antwortet nie.
describe('keine Antwort', () => {
  beforeEach(() => void jest.useFakeTimers());
  afterEach(() => void jest.useRealTimers());
  const nie = () => new Promise<never>(() => {});

  test('Guthaben oder Gebuehr: nach der Frist kein Plan', async () => {
    for (const w of [{ ...wege().w, guthaben: nie }, { ...wege({ wallet: 1, tresor: 100 }).w, konto: nie }]) {
      const p = grund(deckungPlanen(w, WALLET, D));
      await jest.advanceTimersByTimeAsync(AUSKUNFT_FRIST_MS);
      expect((await p).art).toBe('netz');
    }
  });

  test('Tresor des Geraets: Fehlt nur die Reserve, plant es nach der Frist ohne ihn; fehlt mehr, gibt es keinen Plan', async () => {
    const plan = deckungPlanen({ ...wege({ wallet: 10.5 }).w, tresor: nie }, WALLET, D);
    await jest.advanceTimersByTimeAsync(AUSKUNFT_FRIST_MS);
    expect(await plan).toMatchObject({ ziel: BEDARF, ausTresor: null });
    const p = grund(deckungPlanen({ ...wege({ wallet: 1 }).w, tresor: nie }, WALLET, D));
    await jest.advanceTimersByTimeAsync(AUSKUNFT_FRIST_MS);
    expect((await p).art).toBe('geraet');
  });

  test('deckungAbwarten endet trotzdem', async () => {
    const plan = { ausgeber: WALLET, deckung: D, bedarf: BEDARF, ziel: ZIEL, ausTresor: null };
    const p = deckungAbwarten({ ...wege().w, guthaben: nie }, plan, async () => {});
    await jest.advanceTimersByTimeAsync(ABWARTEN_VERSUCHE * AUSKUNFT_FRIST_MS);
    expect(await p).toBe(false);
  });

  test('nach einer Antwort laeuft keine Uhr weiter', async () => {
    await deckungPlanen(wege({ wallet: 1, tresor: 100 }).w, WALLET, D);
    expect(jest.getTimerCount()).toBe(0);
  });
});

test('kontostandAus: Mikro-AEQ, und ein Lesefehler ist nie 0', async () => {
  expect(await kontostandAus(wege({ wallet: 0.29 }).w)(` ${WALLET} `)).toBe(290_000);
  expect((await grund(kontostandAus(wege({ wallet: null }).w)(WALLET))).art).toBe('netz');
});
