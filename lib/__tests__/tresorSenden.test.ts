// Senden aus dem Tresor (lib/tresorSenden.ts): die Pruefung vor Bestaetigung
// und Biometrie und die Texte zu den Meldungen -- mit den Missbrauchsfaellen.
import { pruefeSenden, tresorFehler } from '../tresorSenden';

const ALT = '0x' + '11'.repeat(20);
const TRESOR = '0x' + '22'.repeat(20);
const AN = '0x' + 'ab'.repeat(20);
const MENSCH = { art: 'mensch', guthaben: 0, aktiv: true, gebuehrenfrei_rest_monat: 0 };

describe('Pruefung vor dem Senden aus dem Tresor', () => {
  const basis = { an: AN, betrag: '10', eigene: [ALT, TRESOR], guthaben: 100, konto: null };

  it('Gutfall: Betrag in Wei, Gebuehr wie die Kette, Adresse klein', () => {
    const p = pruefeSenden({ ...basis, an: '  0x' + 'AB'.repeat(20) + ' ', betrag: '10,5' });
    expect(p).toEqual({ ok: true, an: AN, wei: 10_500_000_000_000_000_000n, betrag: 10.5, gebuehr: 0.0105 });
  });
  it('Missbrauch: kaputte Adresse, an sich selbst (Tresor oder klassische Adresse, jede Schreibweise)', () => {
    for (const an of ['', '0x123', AN + '00', 'ab'.repeat(20), '0x' + 'zz'.repeat(20)]) expect(pruefeSenden({ ...basis, an })).toEqual({ ok: false, fehler: 'adresse' });
    expect(pruefeSenden({ ...basis, an: '0x' + '22'.repeat(20).toUpperCase() })).toEqual({ ok: false, fehler: 'selbst' });
    expect(pruefeSenden({ ...basis, an: ALT })).toEqual({ ok: false, fehler: 'selbst' });
  });
  it('Missbrauch: Betrag 0, negativ, kein Betrag, Ueberlauf ueber 10^30 Wei', () => {
    for (const betrag of ['', '0', '0.0', '-1', '1e3', 'abc', '.5', '0.0000000000000000001', '1000000000001']) {
      expect(pruefeSenden({ ...basis, guthaben: 1e15, betrag })).toEqual({ ok: false, fehler: 'betrag' });
    }
    expect(pruefeSenden({ ...basis, guthaben: 1e15, betrag: '1000000000000' }).ok).toBe(true);
  });
  it('Missbrauch: mehr als das Guthaben samt Gebuehr', () => {
    expect(pruefeSenden({ ...basis, betrag: '100' })).toEqual({ ok: false, fehler: 'guthaben' });
    expect(pruefeSenden({ ...basis, betrag: '99.9' }).ok).toBe(true);
    expect(pruefeSenden({ ...basis, betrag: '99.91' })).toEqual({ ok: false, fehler: 'guthaben' });
  });
  it('gebuehrenfreier Rest des Menschen zaehlt wie bei der Kette', () => {
    const konto = { ...MENSCH, gebuehrenfrei_rest_monat: 1000 };
    expect(pruefeSenden({ ...basis, betrag: '100', konto })).toMatchObject({ ok: true, gebuehr: 0 });
  });
  it('Stand des Tresors unbekannt: nicht senden', () => {
    expect(pruefeSenden({ ...basis, guthaben: null })).toEqual({ ok: false, fehler: 'netz' });
    expect(pruefeSenden({ ...basis, guthaben: NaN })).toEqual({ ok: false, fehler: 'netz' });
  });
  it('Missbrauch: Kontoauskunft, die keine endliche Gebuehr ergibt, sendet nicht ohne Gebuehr', () => {
    const konto = { ...MENSCH, gebuehrenfrei_rest_monat: 'viel' as unknown as number };
    expect(pruefeSenden({ ...basis, konto })).toEqual({ ok: false, fehler: 'netz' });
  });
});

describe('Meldungen zum Senden aus dem Tresor', () => {
  it('nur "unklar" sagt, dass die Ueberweisung angekommen sein kann', () => {
    expect(tresorFehler({ meldung: 'unklar' })).toEqual({ key: 'wallet.unklar' });
    expect(tresorFehler({ meldung: 'zeit' })).toEqual({ key: 'wallet.err_zeitueberschreitung' });
    expect(tresorFehler({ meldung: 'abgebrochen' })).toEqual({ key: 'wallet.err_abgebrochen' });
    expect(tresorFehler({ meldung: 'kein_tresor' })).toEqual({ key: 'tresor.keinTresor' });
    expect(tresorFehler({ meldung: 'netz' })).toEqual({ key: 'wallet.err_netz' });
    expect(tresorFehler({ meldung: 'offen_gebucht' })).toEqual({ key: 'tresor.offenGebucht' });
    expect(tresorFehler({ meldung: 'offen_unklar' })).toEqual({ key: 'tresor.offenUnklar' });
    expect(tresorFehler({ meldung: 'speicher' })).toEqual({ key: 'wallet.errUnknown' });
  });
  it('grund zaehlt nur bei "abgelehnt"; eine unbekannte Meldung ist ein unbekannter Fehler', () => {
    expect(tresorFehler({ meldung: 'offen_gebucht', grund: 'transfer failed: insufficient balance' })).toEqual({ key: 'tresor.offenGebucht' });
    expect(tresorFehler({ meldung: 'transfer failed: insufficient balance' })).toEqual({ key: 'wallet.errUnknown' });
    expect(tresorFehler({})).toEqual({ key: 'wallet.errUnknown' });
  });
  it('Ablehnung des Knotens: bekannte Art oder sein Text, gekuerzt', () => {
    const ab = (grund: string) => tresorFehler({ meldung: 'abgelehnt', grund });
    expect(ab('transfer failed: insufficient balance')).toEqual({ key: 'wallet.err_guthaben' });
    expect(ab('recipient is a free address')).toEqual({ key: 'wallet.err_freieAdresseVoll' });
    expect(ab('pq transfers not active yet')).toEqual({ key: 'tresor.fehler', grund: 'pq transfers not active yet' });
    expect(ab('x'.repeat(500)).grund).toHaveLength(120);
    expect(tresorFehler({ meldung: 'abgelehnt' })).toEqual({ key: 'tresor.fehler', grund: '' });
  });
  it('Missbrauch: ein Knoten, dessen Text einer Meldung der App gleicht, bekommt nicht deren Text', () => {
    for (const grund of ['unklar', 'offen_gebucht', 'offen_unklar', 'abgebrochen', 'zeit', 'netz', 'speicher', 'kein_tresor', 'adresse', 'selbst', 'betrag', 'unterschrift', 'abgelehnt']) {
      expect(tresorFehler({ meldung: 'abgelehnt', grund })).toEqual({ key: 'tresor.fehler', grund });
    }
  });
  it('Missbrauch: ein Knoten, der "timeout" oder "user rejected" schreibt, bekommt nicht den Text "nichts gesendet" der Wallet', () => {
    for (const grund of ['context deadline exceeded: timeout', 'user rejected']) {
      expect(tresorFehler({ meldung: 'abgelehnt', grund })).toEqual({ key: 'tresor.fehler', grund });
    }
  });
  it('Missbrauch: ein Knoten, der "network" oder "socket" schreibt, bekommt nicht "keine Verbindung" (er hat geantwortet)', () => {
    for (const grund of ['network unreachable for peer', 'socket hang up', 'ECONNRESET by upstream', 'failed to fetch state']) {
      expect(tresorFehler({ meldung: 'abgelehnt', grund })).toEqual({ key: 'tresor.fehler', grund });
    }
  });
});
