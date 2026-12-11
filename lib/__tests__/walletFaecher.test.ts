// Wallet mit zwei Faechern (lib/walletFaecher.ts): woraus gesendet wird, ein
// Kontostand aus feindlichen Werten, wohin Zahlungen gehen, der Wert des
// Tokens -- mit den Missbrauchsfaellen.
import { empfangsAdresse, gesamt, sendeQuelle, tokenWert, wert } from '../walletFaecher';

const ALT = '0x' + '11'.repeat(20);
const TRESOR = '0x' + '22'.repeat(20);
const AN = '0x' + 'ab'.repeat(20);
const K = 'cd'.repeat(32);

describe('woraus gesendet wird', () => {
  it('eine Wallet in der App mit Tresor sendet nur aus dem Tresor', () => {
    expect(sendeQuelle('local', TRESOR)).toBe('tresor');
  });
  it('klassisch nur WalletConnect und eine App-Wallet ohne Tresor', () => {
    expect(sendeQuelle('walletconnect', TRESOR)).toBe('klassisch');
    expect(sendeQuelle('local', null)).toBe('klassisch');
    expect(sendeQuelle(null, TRESOR)).toBe('klassisch');
  });
});

describe('ein Kontostand', () => {
  it('Werte vom Knoten: nur endliche Zahlen ab 0', () => {
    expect(wert('12.5')).toBe(12.5);
    expect(wert(3)).toBe(3);
    for (const x of ['-1', -1, 'NaN', 'abc', '', ' ', Infinity, null, undefined, {}, [], true]) expect(wert(x)).toBeNull();
  });
  it('Summe der Faecher, die es gibt', () => {
    expect(gesamt({ alt: 10 })).toBe(10);
    expect(gesamt({ alt: 0.1, tresor: 0.2 })).toBe(0.3);
    expect(gesamt({ alt: 1, tresor: 2, token: 3.5 })).toBe(6.5);
  });
  it('ist ein Fach unbekannt oder ein Wert Unsinn, gibt es keine Summe statt einer zu kleinen', () => {
    expect(gesamt({ alt: null, tresor: 5 })).toBeNull();
    expect(gesamt({ alt: 5, tresor: null })).toBeNull();
    expect(gesamt({ alt: 5, tresor: 1, token: null })).toBeNull();
    expect(gesamt({ alt: 5, tresor: -1 })).toBeNull();
    expect(gesamt({ alt: 5, tresor: NaN })).toBeNull();
    expect(gesamt({ alt: Infinity })).toBeNull();
  });
});

describe('wohin Zahlungen gehen', () => {
  it('ins Konto (Tresor)', () => {
    expect(empfangsAdresse(ALT, TRESOR, 'mensch', 'mensch')).toBe(TRESOR);
    expect(empfangsAdresse(ALT, TRESOR, 'frei', 'frei')).toBe(TRESOR);
    expect(empfangsAdresse(ALT, TRESOR)).toBe(TRESOR);
  });
  it('an die alte Adresse, solange das Menschsein dort liegt und der Tresor eine freie Adresse ist', () => {
    expect(empfangsAdresse(ALT, TRESOR, 'mensch', 'frei')).toBe(ALT);
  });
  it('ohne Tresor an die alte Adresse', () => {
    expect(empfangsAdresse(ALT, null, 'mensch', 'mensch')).toBe(ALT);
  });
});

describe('Wert des gehaltenen Tokens', () => {
  const s = { art: 's', k: K, aktiv: true, n: 64, t: 1, v: 1, tol: 10, inhaber: ALT, gebunden: false, gewaehlt: false, fehl: 0, wertMikro: 2_500_000, anmeldung: null, stichprobeNachBindung: false } as const;
  it('lebender Token: sein Wert in AEQ', () => {
    expect(tokenWert({ ok: true, stand: s }, K)).toBe(2.5);
  });
  it('beendet oder der Kette unbekannt: 0', () => {
    expect(tokenWert({ ok: true, stand: { art: 'tot', k: K, aktiv: true, urteil: 'eingeloest' } }, K)).toBe(0);
    expect(tokenWert({ ok: false, grund: 'unbekannt' }, K)).toBe(0);
  });
  it('Missbrauch: Antwort zu einer anderen Kennung, Netzfehler: unbekannt', () => {
    expect(tokenWert({ ok: true, stand: { ...s, k: 'ef'.repeat(32) } }, K)).toBeNull();
    expect(tokenWert({ ok: false, grund: 'netz' }, K)).toBeNull();
    expect(tokenWert({ ok: false, grund: 'eingabe' }, K)).toBeNull();
  });
});
