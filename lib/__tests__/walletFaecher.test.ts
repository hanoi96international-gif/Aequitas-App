// Faecher der Wallet (lib/walletFaecher.ts): woraus gesendet und wohin
// empfangen wird, und der Kontostand. Missbrauchsfaelle: Eine Wallet in der
// App mit Tresor sendet nie klassisch, auch wenn der Knoten nicht antwortet;
// ist offen, ob es einen Tresor gibt (noch nicht gelesen, Speicher nicht
// lesbar), sendet und empfaengt der Tab nicht; Werte vom Knoten, die nicht
// passen, zaehlen als unbekannt, nie als 0.
import { empfangsAdresse, gesamt, sendeQuelle, wert, type TresorFach } from '../walletFaecher';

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
