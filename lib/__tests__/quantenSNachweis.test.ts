// Der Nachweis nach dem Ende (lib/quantenSNachweis.ts) gegen den Pruefvektor
// des Knotens: dieselbe Nachricht, dieselbe Unterschrift, derselbe Bericht wie
// quantenSNachweisePruefen -- und jede Faelschung faellt auf.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import vektor from './vektoren/quanten_s_stelle_vektor.json';
import { QuantenSFehler, unterschreiben } from '../quantenS';
import type { Umgebung } from '../quantenSInhaberin';
import { nachweisAbwarten, nachweisLesen, nachweisNachricht, nachweisePruefen, type Nachweis } from '../quantenSNachweis';

const V = vektor as any;
const VAL = [V.validator];
const WURZEL = V.stand.wurzel;
const PROBEN = V.stand.proben;
// K, die nicht die Form eines Tokens haben: leer, keine Hexziffern, zu kurz, zu lang, Grossbuchstaben.
const FALSCHE_K: string[] = ['', 'zz'.repeat(32), V.k.slice(1), V.k + '0', V.k.toUpperCase() + '0', V.k.toUpperCase()];
const kopie = (): Nachweis => JSON.parse(JSON.stringify(V.nachweis));
const VAL_SCHL = '61'.repeat(32); // nur Test (wie im Vektor)

describe('Nachweis nach dem Ende: wie der Knoten', () => {
  it('Unterschrift ueber dieselbe Nachricht, Bericht genau wie im Knoten', () => {
    const n = nachweisLesen(kopie());
    expect(unterschreiben(VAL_SCHL, nachweisNachricht(n))).toBe(V.nachweis.sig);
    expect(nachweisePruefen(V.k, VAL, [n], WURZEL, PROBEN)).toEqual(V.nachweis_bericht);
  });

  it('ohne Soll nur in sich geprueft und so gekennzeichnet', () => {
    expect(nachweisePruefen(V.k, VAL, [kopie()], null, null).wurzel_gegen).toBe('');
  });

  const neu = (n: Nachweis) => ({ ...n, sig: unterschreiben(VAL_SCHL, nachweisNachricht(n)) });
  const faelle: [string, (n: Nachweis) => Nachweis, string][] = [
    ['Wert veraendert', (n) => ({ ...n, werte: ['4', ...n.werte.slice(1)] }), 'nicht von Validator'],
    ['Wert veraendert, neu unterschrieben', (n) => neu({ ...n, werte: ['4', ...n.werte.slice(1)] }), 'nicht die Wurzel'],
    ['Salz veraendert, neu unterschrieben', (n) => neu({ ...n, salze: [n.salze[0], 'ab'.repeat(32)] }), 'Proben'],
    ['fremde Unterschrift', (n) => ({ ...n, sig: unterschreiben('62'.repeat(32), nachweisNachricht(n)) }), 'nicht von Validator'],
    ['x zu kurz, neu unterschrieben', (n) => neu({ ...n, x_inhaberin: n.x_inhaberin.slice(1) }), 'Laengen'],
    ['Bindung zu kurz, neu unterschrieben', (n) => neu({ ...n, d: n.d!.slice(1) }), 'Bindung oder Wahl'],
    ['anderes K', (n) => ({ ...n, k: 'ab'.repeat(32) }), 'passen nicht'],
  ];
  it.each(faelle)('%s: abgewiesen', (_w, machen, meldung) => {
    expect(() => nachweisePruefen(V.k, VAL, [machen(kopie())], WURZEL, PROBEN)).toThrow(meldung);
  });

  it('BEFUND: der Validator erfindet eine stimmige andere Praeparation', () => {
    // In sich stimmig (Wurzel und Proben passend neu), aber nicht die der Ausgabe.
    const n = kopie();
    const anders = { ...n, werte: n.werte.map((w, i) => (i === 0 ? (BigInt('0x' + w) ^ 2n).toString(16) : w)) };
    const ohne = (() => {
      try {
        nachweisePruefen(V.k, VAL, [neu(anders)], null, null);
        return '';
      } catch (e: any) {
        return e.message;
      }
    })();
    expect(ohne).toContain('nicht die Wurzel'); // selbst die eigene Wurzel passt nicht mehr
    expect(() => nachweisePruefen(V.k, VAL, [kopie()], '00'.repeat(32), PROBEN)).toThrow('BEFUND');
    expect(() => nachweisePruefen(V.k, VAL, [kopie()], WURZEL, [PROBEN[1], PROBEN[0]])).toThrow('BEFUND');
  });

  it('auch ohne Soll: Salze, die nicht die eigenen Proben ergeben, fallen auf', () => {
    const n = kopie();
    expect(() => nachweisePruefen(V.k, VAL, [neu({ ...n, salze: ['cd'.repeat(32), n.salze[1]] })], null, null)).toThrow('die der Validator nennt');
  });

  it('streng gelesen: unbekanntes Feld oder fehlende Pflicht', () => {
    expect(() => nachweisLesen({ ...kopie(), extra: 1 })).toThrow('Felder');
    const { sig: _s, ...ohneSig } = kopie();
    expect(() => nachweisLesen(ohneSig)).toThrow('Felder');
  });

  it('nachweisAbwarten: fragt nach, bis der Validator offenlegt, dann gegen die Kette', async () => {
    let anfragen = 0;
    let zeit = 0;
    const u: Umgebung = {
      fetchFn: (async () => {
        anfragen++;
        return anfragen < 3
          ? ({ status: 404, ok: false, text: async () => '{"error":"kein Nachweis"}' } as any)
          : ({ status: 200, ok: true, text: async () => JSON.stringify(V.nachweis) } as any);
      }) as any,
      speicher: { lesen: async () => null, schreiben: async () => {}, loeschen: async () => {} },
      zufall: () => new Uint8Array(0),
      apiBasis: 'https://knoten.test/api',
      warten: async (ms) => void (zeit += ms),
      jetzt: () => zeit,
    };
    const ber = await nachweisAbwarten(u, V.k, [{ adresse: V.validator, api: 'https://c1.test/api' }], WURZEL, PROBEN, 60_000);
    expect(ber.wurzel_gegen).toBe('kette');
    expect([ber.treffer_stelle, ber.fehler_stelle]).toEqual([V.treffer, V.fehler]);
    anfragen = -1e9; // nie offengelegt
    zeit = 0;
    await expect(nachweisAbwarten(u, V.k, [{ adresse: V.validator, api: 'https://c1.test/api' }], WURZEL, PROBEN, 30_000)).rejects.toThrow('legt (noch) nicht offen');
  });
});

describe('Nr. 140 Teil 2b: Arten der Fehler beim Nachweis', () => {
  const neu = (n: Nachweis) => ({ ...n, sig: unterschreiben(VAL_SCHL, nachweisNachricht(n)) });
  function artVon(f: () => unknown): { art: string | undefined; meldung: string } {
    try {
      f();
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return { art: `kein QuantenSFehler: ${String(e)}`, meldung: '' };
      return { art: e.art, meldung: e.message };
    }
    return { art: 'kein Fehler', meldung: '' };
  }
  async function artVonAsync(p: Promise<unknown>): Promise<{ art: string | undefined; meldung: string }> {
    try {
      await p;
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return { art: `kein QuantenSFehler: ${String(e)}`, meldung: '' };
      return { art: e.art, meldung: e.message };
    }
    return { art: 'kein Fehler', meldung: '' };
  }

  // Felder mit dem falschen Typ. Ohne Pruefung der Typen warf das Pruefen
  // danach einen TypeError (etwa x_inhaberin null: .length auf null) oder
  // rechnete mit einem Wert, der kein Text ist.
  const falscheTypen: [string, Record<string, unknown>][] = [
    ['x_inhaberin null', { x_inhaberin: null }],
    ['proben ein Text', { proben: 'ab' }],
    ['validatoren null', { validatoren: null }],
    ['werte mit einer Zahl', { werte: [1] }],
    ['salze mit null', { salze: [null, 'aa'.repeat(32)] }],
    ['n als Text', { n: '200' }],
    ['zeit als Kommazahl', { zeit: 1.5 }],
    ['wurzel als Zahl', { wurzel: 5 }],
    ['sig als Liste', { sig: ['x'] }],
    ['d als Zahl', { d: 5 }],
    ['c als Text', { c: '0' }],
    ['stelle als Text', { stelle: 'x' }],
  ];
  it.each(falscheTypen)('Missbrauch: %s ist ein Fehler der Art antwort, kein TypeError', (_w, aenderung) => {
    expect(artVon(() => nachweisLesen({ ...kopie(), ...aenderung }))).toEqual({ art: 'antwort', meldung: 'Nachweis: Typen' });
  });

  it('d, c und stelle duerfen fehlen oder null sein', () => {
    const { d: _d, c: _c, ...ohne } = kopie();
    expect(() => nachweisLesen(ohne)).not.toThrow();
    expect(() => nachweisLesen({ ...kopie(), d: null, c: null, stelle: null })).not.toThrow();
  });

  it('Form, Unterschrift, Wurzel und BEFUND: jede Stelle mit ihrer Art', () => {
    const n = kopie();
    expect(artVon(() => nachweisLesen(null))).toEqual({ art: 'antwort', meldung: 'Nachweis: kein Objekt' });
    expect(artVon(() => nachweisLesen({ ...n, extra: 1 }))).toEqual({ art: 'antwort', meldung: 'Nachweis: Felder' });
    expect(artVon(() => nachweisePruefen(V.k, [], [], null, null))).toEqual({ art: 'eingabe', meldung: '0 Nachweise fuer 0 Validatoren' });
    // K gibt der Aufrufer (eingabe), n kommt aus der Antwort (antwort); N2 der Pruefung von #216.
    // Grossbuchstaben in genau 64 Zeichen sind ebenso falsch (N3 der Nachpruefung).
    expect(V.k.toUpperCase()).toHaveLength(64);
    expect(V.k.toUpperCase()).not.toBe(V.k);
    for (const k of FALSCHE_K) {
      expect(artVon(() => nachweisePruefen(k, VAL, [n], null, null))).toEqual({ art: 'eingabe', meldung: 'K hat nicht die Form eines Tokens' });
    }
    for (const nFalsch of [1, 16385, 2.5]) {
      expect(artVon(() => nachweisePruefen(V.k, VAL, [{ ...n, n: nFalsch }], null, null))).toEqual({ art: 'antwort', meldung: 'Nachweis: n ausserhalb von 2 bis 16384' });
    }
    expect(artVon(() => nachweisePruefen(V.k, VAL, [{ ...n, sig: unterschreiben('62'.repeat(32), nachweisNachricht(n)) }], null, null)).art).toBe('pruefung');
    expect(artVon(() => nachweisePruefen(V.k, VAL, [{ ...n, k: 'ab'.repeat(32) }], null, null)).art).toBe('pruefung');
    expect(artVon(() => nachweisePruefen(V.k, VAL, [neu({ ...n, x_inhaberin: n.x_inhaberin.slice(1) })], null, null))).toEqual({ art: 'antwort', meldung: 'Nachweis 1: Laengen' });
    expect(artVon(() => nachweisePruefen(V.k, VAL, [neu({ ...n, werte: ['f'.repeat(33), ...n.werte.slice(1)] })], null, null))).toEqual({ art: 'antwort', meldung: 'Nachweis 1: Wert 0' });
    expect(artVon(() => nachweisePruefen(V.k, VAL, [neu({ ...n, werte: ['4', ...n.werte.slice(1)] })], null, null)).art).toBe('pruefung');
    expect(artVon(() => nachweisePruefen(V.k, VAL, [n], '00'.repeat(32), PROBEN)).art).toBe('pruefung');
    expect(artVon(() => nachweisePruefen(V.k, VAL, [n], WURZEL, [PROBEN[1], PROBEN[0]])).art).toBe('pruefung');
  });

  // Ein Validator, der immer dieselbe Antwort gibt; die Uhr laeuft mit jedem Warten.
  function umgebung(antwort: () => Promise<{ status: number; text: string }>): Umgebung {
    let zeit = 0;
    return {
      fetchFn: (async () => {
        const a = await antwort();
        return { status: a.status, ok: a.status >= 200 && a.status < 300, text: async () => a.text } as any;
      }) as any,
      speicher: { lesen: async () => null, schreiben: async () => {}, loeschen: async () => {} },
      zufall: () => new Uint8Array(0),
      apiBasis: 'https://knoten.test/api',
      warten: async (ms) => void (zeit += ms),
      jetzt: () => zeit,
    };
  }
  const abwarten = (u: Umgebung) => nachweisAbwarten(u, V.k, [{ adresse: V.validator, api: 'https://c1.test/api' }], WURZEL, PROBEN, 30_000);

  it('Missbrauch: ein K ohne die Form eines Tokens scheitert vor der ersten Anfrage (Art eingabe)', async () => {
    for (const k of FALSCHE_K) {
      let anfragen = 0;
      const u = umgebung(async () => {
        anfragen++;
        return { status: 200, text: JSON.stringify(V.nachweis) };
      });
      expect(await artVonAsync(nachweisAbwarten(u, k, [{ adresse: V.validator, api: 'https://c1.test/api' }], WURZEL, PROBEN, 30_000))).toEqual({
        art: 'eingabe',
        meldung: 'K hat nicht die Form eines Tokens',
      });
      expect(anfragen).toBe(0);
      // auch ohne Validatoren wird K zuerst geprueft
      expect(await artVonAsync(nachweisAbwarten(u, k, [], WURZEL, PROBEN, 30_000))).toEqual({ art: 'eingabe', meldung: 'K hat nicht die Form eines Tokens' });
    }
  });

  it('Missbrauch: ein Validator mit falschen Typen im Nachweis -- am Ende der Fehler der Art antwort, kein TypeError', async () => {
    const u = umgebung(async () => ({ status: 200, text: JSON.stringify({ ...V.nachweis, x_inhaberin: null }) }));
    expect(await artVonAsync(abwarten(u))).toEqual({ art: 'antwort', meldung: 'Nachweis: Typen' });
  });

  it('laeuft die Zeit ab, kommt der Grund des letzten Versuchs; nur ohne Fehler „legt (noch) nicht offen“', async () => {
    expect(await artVonAsync(abwarten(umgebung(async () => ({ status: 404, text: '{"error":"kein Nachweis"}' }))))).toEqual({
      art: 'kette',
      meldung: 'Nachweis: der Validator legt (noch) nicht offen',
    });
    expect(await artVonAsync(abwarten(umgebung(async () => ({ status: 503, text: '{}' }))))).toEqual({ art: 'netz', meldung: 'HTTP 503' });
    // Eine andere Antwort ohne Fehler als 200 und 404 heisst nicht „legt nicht offen“ (H2 der Pruefung von #216).
    for (const status of [201, 204, 299]) {
      expect(await artVonAsync(abwarten(umgebung(async () => ({ status, text: JSON.stringify(V.nachweis) }))))).toEqual({ art: 'antwort', meldung: `Nachweis: HTTP ${status} statt 200 oder 404` });
    }
    expect(await artVonAsync(abwarten(umgebung(async () => ({ status: 200, text: 'kein json' }))))).toEqual({ art: 'antwort', meldung: 'Antwort nicht lesbar (kein JSON)' });
    expect(
      await artVonAsync(
        abwarten(
          umgebung(async () => {
            throw new Error('offline');
          }),
        ),
      ),
    ).toEqual({ art: 'netz', meldung: 'Netz oder Antwort nicht lesbar' });
    // Erst ein Fehler, dann nur noch 404: es zaehlt der letzte Versuch.
    let anfragen = 0;
    const erst503 = umgebung(async () => (++anfragen === 1 ? { status: 503, text: '{}' } : { status: 404, text: '{}' }));
    expect((await artVonAsync(abwarten(erst503))).art).toBe('kette');
    // Erst 404, zuletzt ein Fehler: dessen Art.
    anfragen = 0;
    const zuletzt409 = umgebung(async () => (++anfragen < 3 ? { status: 404, text: '{}' } : { status: 409, text: '{}' }));
    expect(await artVonAsync(abwarten(zuletzt409))).toEqual({ art: 'kette', meldung: 'HTTP 409' });
  });
});
