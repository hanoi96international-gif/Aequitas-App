// Faecher der Wallet (lib/walletFaecher.ts): woraus gesendet und wohin
// empfangen wird, und der Kontostand. Missbrauchsfaelle: Eine Wallet in der
// App mit Tresor sendet nie klassisch, auch wenn der Knoten nicht antwortet;
// ist offen, ob es einen Tresor gibt (noch nicht gelesen, Speicher nicht
// lesbar), sendet und empfaengt der Tab nicht; Werte vom Knoten, die nicht
// passen, zaehlen als unbekannt, nie als 0.
import { empfangsAdresse, gesamt, sendeQuelle, tokenFachLaden, tokenTeil, tokenWert, wert, type TresorFach } from '../walletFaecher';
import type { QuantenWErgebnis, QuantenWStand } from '../quantenW';

const ALT = '0x' + '11'.repeat(20);
const TRESOR = '0x' + '22'.repeat(20);
const DA: TresorFach = { art: 'da', adresse: TRESOR };
const KEINER: TresorFach = { art: 'keiner' };
const LAEDT: TresorFach = { art: 'laedt' };
const UNLESBAR: TresorFach = { art: 'unlesbar' };

describe('sendeQuelle', () => {
  it('eine Wallet in der App mit Tresor sendet aus dem Tresor', () => {
    expect(sendeQuelle('local', DA)).toBe('tresor');
  });
  it('eine Wallet in der App ohne Tresor sendet klassisch', () => {
    expect(sendeQuelle('local', KEINER)).toBe('klassisch');
  });
  it('Missbrauch: solange offen ist, ob es einen Tresor gibt, sendet der Tab nicht', () => {
    expect(sendeQuelle('local', LAEDT)).toBe('keine');
    expect(sendeQuelle('local', UNLESBAR)).toBe('keine');
  });
  it('WalletConnect sendet klassisch, was der Tab auch ueber einen Tresor weiss', () => {
    for (const t of [DA, KEINER, LAEDT, UNLESBAR]) expect(sendeQuelle('walletconnect', t)).toBe('klassisch');
  });
  it('ohne Wallet sendet der Tab nicht', () => {
    for (const m of ['none', null, undefined, 'unsinn']) expect(sendeQuelle(m, DA)).toBe('keine');
  });
});

describe('empfangsAdresse', () => {
  it('ins Konto (Tresor), auch wenn die Kontoart unbekannt ist', () => {
    expect(empfangsAdresse('local', ALT, DA)).toBe(TRESOR);
    expect(empfangsAdresse('local', ALT, DA, 'mensch', 'mensch')).toBe(TRESOR);
    expect(empfangsAdresse('local', ALT, DA, undefined, 'frei')).toBe(TRESOR);
    expect(empfangsAdresse('local', ALT, DA, 'frei', 'frei')).toBe(TRESOR);
  });
  it('an die alte Adresse, solange das Menschsein dort liegt und der Tresor eine freie Adresse ist', () => {
    expect(empfangsAdresse('local', ALT, DA, 'mensch', 'frei')).toBe(ALT);
  });
  it('ohne Tresor und mit WalletConnect an die alte Adresse', () => {
    expect(empfangsAdresse('local', ALT, KEINER)).toBe(ALT);
    expect(empfangsAdresse('walletconnect', ALT, DA)).toBe(ALT);
    expect(empfangsAdresse('walletconnect', ALT, UNLESBAR)).toBe(ALT);
  });
  it('Missbrauch: solange offen ist, ob es einen Tresor gibt, keine Adresse', () => {
    expect(empfangsAdresse('local', ALT, LAEDT)).toBeNull();
    expect(empfangsAdresse('local', ALT, UNLESBAR)).toBeNull();
    expect(empfangsAdresse('local', ALT, UNLESBAR, 'mensch', 'frei')).toBeNull();
  });
  it('ohne Wallet keine Adresse', () => {
    expect(empfangsAdresse('local', null, DA)).toBeNull();
    expect(empfangsAdresse('walletconnect', '', KEINER)).toBeNull();
  });
  it('Missbrauch: ohne bekannten Modus keine Adresse, auch mit alter Adresse und ohne Tresor', () => {
    for (const modus of ['none', null, undefined, 'LOCAL', 'unsinn']) {
      for (const tresor of [KEINER, DA, LAEDT, UNLESBAR]) {
        expect(empfangsAdresse(modus, ALT, tresor)).toBeNull();
        expect(empfangsAdresse(modus, ALT, tresor, 'mensch', 'frei')).toBeNull();
      }
    }
  });
});

describe('wert', () => {
  it('endliche Zahlen ab 0, auch als Text', () => {
    expect(wert(0)).toBe(0);
    expect(wert(12.5)).toBe(12.5);
    expect(wert('7')).toBe(7);
  });
  it('Missbrauch: was nicht passt, ist unbekannt, nie 0', () => {
    for (const x of [null, undefined, NaN, Infinity, -1, '', ' ', 'abc', '-3', {}, [], true]) expect(wert(x)).toBeNull();
  });
});

describe('gesamt', () => {
  it('summiert die Faecher, die es gibt', () => {
    expect(gesamt([10, undefined])).toBe(10);
    expect(gesamt([10, 2.5])).toBe(12.5);
    expect(gesamt([0.1, 0.2])).toBe(0.3);
    expect(gesamt([])).toBe(0);
  });
  it('Missbrauch: ist ein Fach unbekannt, gibt es keine Summe statt einer zu kleinen', () => {
    expect(gesamt([10, null])).toBeNull();
    expect(gesamt([null, undefined])).toBeNull();
    expect(gesamt([10, NaN])).toBeNull();
    expect(gesamt([10, -1])).toBeNull();
    expect(gesamt([10, Infinity])).toBeNull();
  });
});

const K = 'ab'.repeat(32);
// Die beiden Annahmestellen des Tokens, wie Zustand und Kette sie nennen.
const ST: [string, string] = ['0x' + '3a'.repeat(20), '0x' + '3b'.repeat(20)];
function sStand(wertMikro: number, k = K, stellen: [string, string] | null = ST): QuantenWErgebnis {
  return {
    ok: true,
    stand: {
      art: 's', k, aktiv: true, n: 8, t: 2, v: 3, tol: 10, inhaber: ALT, gebunden: true, gewaehlt: false,
      fehl: 0, wertMikro, stellen, anmeldung: null, stichprobeNachBindung: true,
    } as QuantenWStand,
  };
}

describe('tokenWert', () => {
  it('Wert eines Tokens der Variante S, in AEQ', () => {
    expect(tokenWert(sStand(12_500_000), K, ST)).toBe(12.5);
    expect(tokenWert(sStand(0), K, ST)).toBe(0);
  });
  it('die Kennung wird wie beim Abfragen klein geschrieben verglichen', () => {
    expect(tokenWert(sStand(1_000_000), K.toUpperCase(), ST)).toBe(1);
  });
  it('ein toter Token (eingeloest oder erloschen) ist 0 wert', () => {
    for (const urteil of ['eingeloest', 'tot', null] as const) {
      expect(tokenWert({ ok: true, stand: { art: 'tot', k: K, aktiv: true, urteil } }, K, ST)).toBe(0);
    }
  });
  it('Missbrauch: eine Antwort zu einer anderen Kennung zaehlt nicht', () => {
    expect(tokenWert(sStand(5_000_000, 'cd'.repeat(32)), K, ST)).toBeNull();
    expect(tokenWert({ ok: true, stand: { art: 'tot', k: 'cd'.repeat(32), aktiv: true, urteil: 'eingeloest' } }, K, ST)).toBeNull();
  });
  it('Missbrauch: eine Note statt eines Tokens zaehlt nicht', () => {
    const note = {
      ok: true,
      stand: { art: 'w', k: K, aktiv: true, n: 8, t: 2, v: 3, tol: 10, kNote: 1, frei: 8, fehl: 0, gesperrt: false, wertMikro: 9_000_000, anfrage: null },
    } as QuantenWErgebnis;
    expect(tokenWert(note, K, ST)).toBeNull();
  });
  it('kein Netz, falsche Eingabe und eine unbekannte Kennung: unbekannt, nie 0', () => {
    for (const grund of ['netz', 'eingabe', 'unbekannt'] as const) expect(tokenWert({ ok: false, grund }, K, ST)).toBeNull();
  });
  it('Missbrauch: ein Token mit anderen Annahmestellen als im Geraet zaehlt nicht', () => {
    const fremd: [string, string] = ['0x' + '41'.repeat(20), ST[1]];
    expect(tokenWert(sStand(7_000_000, K, fremd), K, ST)).toBeNull();
    // Dieselben Stellen in anderer Reihenfolge sind ein anderer Token.
    expect(tokenWert(sStand(7_000_000, K, [ST[1], ST[0]]), K, ST)).toBeNull();
    // Nennt die Kette keine Stellen, ist der Wert unbekannt.
    expect(tokenWert(sStand(7_000_000, K, null), K, ST)).toBeNull();
    // Ohne zwei Stellen im Geraet ebenso.
    expect(tokenWert(sStand(7_000_000), K, [ST[0]])).toBeNull();
    expect(tokenWert(sStand(7_000_000), K, [])).toBeNull();
  });
  it('die Stellen im Geraet werden klein geschrieben verglichen', () => {
    expect(tokenWert(sStand(7_000_000), K, ['0x' + '3A'.repeat(20), ' ' + ST[1]])).toBe(7);
  });
  it('Missbrauch: ein unmoeglicher Wert zaehlt als unbekannt', () => {
    expect(tokenWert(sStand(-1), K, ST)).toBeNull();
    expect(tokenWert(sStand(Number.NaN), K, ST)).toBeNull();
    expect(tokenWert(sStand(Number.POSITIVE_INFINITY), K, ST)).toBeNull();
  });
});

describe('tokenTeil', () => {
  it('ohne angenommenen Token gibt es das Fach nicht', () => {
    expect(tokenTeil({ art: 'leer' })).toBeUndefined();
    expect(tokenTeil({ art: 'bestellt' })).toBeUndefined();
  });
  it('mit Token sein Wert', () => {
    expect(tokenTeil({ art: 'token', k: K, wert: 3 })).toBe(3);
    expect(tokenTeil({ art: 'token', k: K, wert: 0 })).toBe(0);
  });
  it('Missbrauch: nicht gelesen, nicht lesbar oder Wert unbekannt: keine Summe', () => {
    for (const f of [{ art: 'laedt' }, { art: 'unlesbar' }, { art: 'token', k: K, wert: null }] as const) {
      expect(tokenTeil(f)).toBeNull();
      expect(gesamt([1, 2, tokenTeil(f)])).toBeNull();
    }
  });
  it('die Summe aus allen drei Faechern', () => {
    expect(gesamt([1.5, 2, tokenTeil({ art: 'token', k: K, wert: 0.25 })])).toBe(3.75);
    expect(gesamt([1.5, undefined, tokenTeil({ art: 'leer' })])).toBe(1.5);
  });
});

describe('tokenFachLaden', () => {
  const nieGefragt = jest.fn(async () => sStand(1));
  beforeEach(() => nieGefragt.mockClear());
  it('ohne Zustand: keine Bestellung, die Kette wird nicht gefragt', async () => {
    expect(await tokenFachLaden(async () => null, nieGefragt)).toEqual({ art: 'leer' });
    expect(nieGefragt).not.toHaveBeenCalled();
  });
  it('bestellt, noch kein Token angenommen: die Kette wird nicht gefragt', async () => {
    expect(await tokenFachLaden(async () => ({ stellen: ST }), nieGefragt)).toEqual({ art: 'bestellt' });
    expect(await tokenFachLaden(async () => ({ k: '', stellen: ST }), nieGefragt)).toEqual({ art: 'bestellt' });
    expect(nieGefragt).not.toHaveBeenCalled();
  });
  it('mit Token: sein Wert von der Kette, zu seiner Kennung', async () => {
    const stand = jest.fn(async () => sStand(2_000_000));
    expect(await tokenFachLaden(async () => ({ k: K, stellen: ST }), stand)).toEqual({ art: 'token', k: K, wert: 2 });
    expect(stand).toHaveBeenCalledWith(K);
  });
  it('Missbrauch: Zustand im Geraet nicht lesbar: offen, nie "keine Bestellung"', async () => {
    const f = await tokenFachLaden(async () => {
      throw new Error('Zustand im Geraet beschaedigt oder ausgetauscht');
    }, nieGefragt);
    expect(f).toEqual({ art: 'unlesbar' });
    expect(nieGefragt).not.toHaveBeenCalled();
  });
  it('Missbrauch: die Kette antwortet nicht oder die Frist laeuft ab: Wert unbekannt, das Fach bleibt', async () => {
    const f = await tokenFachLaden(async () => ({ k: K, stellen: ST }), async () => {
      throw new Error('frist');
    });
    expect(f).toEqual({ art: 'token', k: K, wert: null });
    expect(gesamt([1, tokenTeil(f)])).toBeNull();
  });
  it('Missbrauch: eine Antwort zu einer anderen Kennung zaehlt nicht', async () => {
    expect(await tokenFachLaden(async () => ({ k: K, stellen: ST }), async () => sStand(9_000_000, 'cd'.repeat(32)))).toEqual({ art: 'token', k: K, wert: null });
  });
  it('Missbrauch: der Zustand nennt andere Annahmestellen als die Kette: Wert unbekannt, keine Summe', async () => {
    const f = await tokenFachLaden(async () => ({ k: K, stellen: ['0x' + '41'.repeat(20), ST[1]] }), async () => sStand(9_000_000));
    expect(f).toEqual({ art: 'token', k: K, wert: null });
    expect(gesamt([1, tokenTeil(f)])).toBeNull();
  });
});
