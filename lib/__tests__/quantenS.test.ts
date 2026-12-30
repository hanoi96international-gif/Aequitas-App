// Die App als Inhaberin (lib/quantenS.ts) gegen den Pruefvektor des Knotens
// (aequitas x/humanity/keeper/quanten_s_inhaberin_vektor_test.go): dieselben
// Nachrichten, dieselben Unterschriften, dasselbe x aus denselben Chiffraten.
import vektor from './vektoren/quanten_s_inhaberin_vektor.json';
import {
  abschnitt,
  abschnittPruefen,
  annehmen,
  antwortNachricht,
  adresseVon,
  binden,
  bindenNachricht,
  bitsZuHex,
  basenVerschluesseln,
  eciesOeffnen,
  eciesVerschluesseln,
  WALLET_MELDUNG_MAX,
  fehlerMeldung,
  fuerInhaberinOeffnen,
  hashListe,
  hexZuBits,
  kanonisch,
  kNote,
  knotenText,
  merkleWurzel,
  mitArt,
  probeHashV2,
  pubVon,
  QuantenSFehler,
  unterschreiben,
  unterschriftVon,
  vorlageText,
  wahlNachricht,
  bestuende,
  type PaketAbschnitt,
  type QuantenSArt,
} from '../quantenS';
import { NETZ_FEHLT_IN_WALLET, NETZ_NICHT_FREIGEGEBEN } from '../signer';

const V = vektor as any;
const schl: string = V.inhaberin_schluessel_nur_test;
const abschnitte: PaketAbschnitt[] = V.abschnitte.map((a: any) => a.abschnitt);
const validatoren: string[] = V.abschnitte.map((a: any) => a.validator);
const kopie = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// Nr. 140 Teil 2f: Art, Code und Meldung des geworfenen Fehlers; ein fremder
// Fehler oder keiner faellt auf. Die Meldung legt die Pruefung fest, an der
// der Fehler entstand.
type Ergebnis = { art: unknown; code: unknown; meldung: string };
const fehlerVon = (f: () => unknown): Ergebnis => {
  try {
    f();
  } catch (e) {
    return e instanceof QuantenSFehler ? { art: e.art, code: e.code, meldung: e.message } : { art: 'kein QuantenSFehler', code: undefined, meldung: String(e) };
  }
  return { art: 'kein Fehler', code: undefined, meldung: '' };
};
const erwartet = (art: QuantenSArt | undefined, meldung: string): Ergebnis => ({ art, code: undefined, meldung });

describe('quantenS: wie der Knoten', () => {
  test('Schluessel, Adresse, oeffentlicher Schluessel', () => {
    expect(V.chain_id).toBe(1926);
    expect(adresseVon(schl)).toBe(V.inhaberin);
    expect(pubVon(schl)).toBe(V.inhaberin_pub);
  });

  test('Abschnitte, Blatt-Hash, Nachricht und Unterschrift jedes Validators', () => {
    V.abschnitte.forEach((a: any, i: number) => {
      const ab = a.abschnitt;
      expect(abschnitt(V.n, V.v, i + 1)).toEqual({ von: ab.von, bis: ab.bis });
      expect(hashListe(ab.blaetter)).toBe(a.blaetter_hash);
      expect(antwortNachricht(V.k, ab.x, ab.von, ab.bis, hashListe(ab.blaetter), ab.fuer_inhaberin, ab.buendel_hash, ab.buendel_sig_hash, ab.teile, ab.zaehlung)).toBe(a.nachricht);
      expect(unterschriftVon(a.nachricht, ab.sig, a.validator)).toBe(true);
      expect(() => abschnittPruefen(ab, V.k, V.n, V.v, i + 1, a.validator)).not.toThrow();
    });
  });

  test('x aus fuer_inhaberin (ECIES wie go-ethereum)', () => {
    let x = '';
    V.abschnitte.forEach((a: any) => {
      x += fuerInhaberinOeffnen(schl, a.abschnitt.fuer_inhaberin, V.k, a.abschnitt.von, a.abschnitt.bis);
      expect(fuerInhaberinOeffnen(schl, a.abschnitt.fuer_inhaberin, V.k, a.abschnitt.von, a.abschnitt.bis)).toBe(a.x);
    });
    expect(x).toBe(V.x);
  });

  test('Wurzel und Proben', () => {
    const blaetter = abschnitte.flatMap((a) => a.blaetter);
    expect(merkleWurzel(blaetter)).toBe(V.wurzel);
    for (let s = 0; s < 2; s++) {
      expect(probeHashV2(V.k, s, abschnitte.map((a) => a.teile![s]))).toBe(V.proben[s]);
    }
  });

  test('Bindung, Wahl, Vorlage: dieselben Nachrichten und Unterschriften', () => {
    expect(binden(V.y, V.z)).toBe(V.d);
    expect(bindenNachricht(V.inhaberin, V.k, V.d)).toBe(V.binden_nachricht);
    expect(unterschreiben(schl, V.binden_nachricht)).toBe(V.binden_sig);
    expect(V.c).toBe(String(V.stelle ^ V.z));
    expect(wahlNachricht(V.inhaberin, V.k, V.c)).toBe(V.wahl_nachricht);
    expect(unterschreiben(schl, V.wahl_nachricht)).toBe(V.wahl_sig);
    expect(vorlageText(V.k, V.stelle, V.x)).toBe(V.vorlage_text);
    expect(unterschreiben(schl, V.vorlage_text)).toBe(V.vorlage.vorlage);
    expect(V.vorlage).toEqual({ k: V.k, b: V.stelle, x: V.x, vorlage: V.vorlage.vorlage });
  });

  test('Bits kompakt (SecureStore: hoechstens 2048 Byte je Wert)', () => {
    for (const bits of ['', '1', '0101', '10110', V.x, '1'.repeat(1104)]) {
      expect(hexZuBits(bitsZuHex(bits), bits.length)).toBe(bits);
    }
    expect(bitsZuHex('1'.repeat(1104)).length).toBe(276);
    expect(() => hexZuBits('f', 1)).toThrow(QuantenSFehler); // Rest muss 0 sein
    expect(() => hexZuBits('0', 5)).toThrow(QuantenSFehler); // Laenge
    expect(() => hexZuBits('g', 4)).toThrow(QuantenSFehler);
  });

  test('Tabelle und Urteil wie im Knoten', () => {
    expect(kNote(2, 1, 1)).toBe(552);
    expect(kNote(2, 3, 4)).toBe(1760);
    expect(kNote(4, 3, 4)).toBe(5200);
    expect(kNote(7, 1, 1)).toBe(0);
    expect(bestuende(100, 2, 2)).toBe(true);
    expect(bestuende(100, 3, 2)).toBe(false);
    expect(bestuende(3, 0, 2)).toBe(false); // weniger als 4 Treffer: unentschieden
  });
});

describe('quantenS: Missbrauch', () => {
  test('Chiffrat fuer einen anderen Schluessel, veraendert oder ohne Form', () => {
    expect(() => fuerInhaberinOeffnen(schl, V.falsch_fuer_inhaberin, V.k, 0, 5)).toThrow('nicht fuer diesen Schluessel');
    const c: string = abschnitte[0].fuer_inhaberin;
    const kippen = (i: number) => c.slice(0, i) + (c[i] === '0' ? '1' : '0') + c.slice(i + 1);
    expect(() => eciesOeffnen(schl, kippen(200))).toThrow(QuantenSFehler); // Chiffrat
    expect(() => eciesOeffnen(schl, kippen(c.length - 3))).toThrow(QuantenSFehler); // Tag
    expect(() => eciesOeffnen(schl, kippen(10))).toThrow(QuantenSFehler); // R
    expect(() => eciesOeffnen(schl, 'zz')).toThrow(QuantenSFehler);
    expect(() => eciesOeffnen(schl, '04')).toThrow(QuantenSFehler);
    // Richtiger Schluessel, aber anderes K oder anderer Abschnitt.
    expect(() => fuerInhaberinOeffnen(schl, c, '0'.repeat(64), 0, 5)).toThrow('passt nicht');
    expect(() => fuerInhaberinOeffnen(schl, c, V.k, 0, 4)).toThrow('passt nicht');
  });

  test('Abschnitt: fremder Validator, veraendertes Blatt, Teil, Zaehlung, Form', () => {
    const fall = (f: (a: any) => void, validator = validatoren[0]) => {
      const a = kopie(abschnitte[0]);
      f(a);
      return () => abschnittPruefen(a, V.k, V.n, V.v, 1, validator);
    };
    expect(fall(() => {}, validatoren[1])).toThrow('nicht von Validator 1');
    expect(fall((a) => (a.blaetter[0] = 'ab'.repeat(32)))).toThrow('nicht von Validator 1');
    expect(fall((a) => (a.teile[0] = 'cd'.repeat(32)))).toThrow('nicht von Validator 1');
    expect(fall((a) => (a.zaehlung[1][0] += 1))).toThrow('nicht von Validator 1');
    expect(fall((a) => (a.fuer_inhaberin = V.falsch_fuer_inhaberin))).toThrow('nicht von Validator 1');
    expect(fall((a) => (a.sig = a.sig.slice(0, -2) + '00'))).toThrow('nicht von Validator 1');
    expect(fall((a) => (a.x = 2))).toThrow('nicht die Form');
    expect(fall((a) => a.blaetter.pop())).toThrow('nicht die Form');
    expect(fall((a) => (a.buendel_hash = 'xx'))).toThrow('nicht die Form');
  });

  test('Unterschrift: nur kanonische Form', () => {
    const sig: string = V.binden_sig;
    expect(unterschriftVon(V.binden_nachricht, sig, V.inhaberin)).toBe(true);
    expect(unterschriftVon(V.binden_nachricht, sig.toUpperCase().replace('0X', '0x'), V.inhaberin)).toBe(false);
    expect(unterschriftVon(V.binden_nachricht, sig.slice(0, -2) + '01', V.inhaberin)).toBe(false);
    expect(unterschriftVon(V.binden_nachricht + 'x', sig, V.inhaberin)).toBe(false);
    expect(unterschriftVon(V.binden_nachricht, sig, validatoren[0])).toBe(false);
    // Gespiegelt (s' = N - s, v umgedreht): der Knoten weist sie ab (homestead).
    // ethers 6.17 auch ("non-canonical s"); die App prueft es zusaetzlich selbst
    // wie der Knoten, unabhaengig von der Bibliothek.
    const N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
    const s2 = (N - BigInt('0x' + sig.slice(66, 130))).toString(16).padStart(64, '0');
    const gespiegelt = sig.slice(0, 66) + s2 + (sig.endsWith('1b') ? '1c' : '1b');
    expect(() => require('ethers').ethers.verifyMessage(V.binden_nachricht, gespiegelt)).toThrow('non-canonical s');
    expect(kanonisch(gespiegelt)).toBe(false);
    expect(unterschriftVon(V.binden_nachricht, gespiegelt, V.inhaberin)).toBe(false);
    expect(kanonisch('0x' + '0'.repeat(64) + sig.slice(66))).toBe(false); // r = 0
    expect(kanonisch(sig)).toBe(true);
  });
});

describe('quantenS: annehmen gegen die Kette', () => {
  const bestellung = {
    n: V.n,
    basen: [V.y.slice(0, 5), V.y.slice(5)],
    inhaberin: V.inhaberin,
    inhaberin_schluessel: V.inhaberin_pub,
    stellen: [
      { adresse: '0x' + '1'.repeat(40), schluessel: '' },
      { adresse: '0x' + '2'.repeat(40), schluessel: '' },
    ] as any,
  };
  const stand = () =>
    ({
      k: V.k, art: 's', n: V.n, t: 1, v: V.v, tol: 2, inhaber: V.inhaberin, stellen: [bestellung.stellen[0].adresse, bestellung.stellen[1].adresse],
      gebunden: false, gewaehlt: false, fehl: 0, probe_art: 2, wurzel: V.wurzel, proben: V.proben,
    }) as Record<string, unknown>;
  const lauf = (o: Partial<Parameters<typeof annehmen>[0]> = {}) =>
    annehmen({ schluessel: schl, bestellung, validatoren, K: V.k, stand: stand(), abschnitte: kopie(abschnitte), ...o });

  // Ein Validator unterschreibt seinen (veraenderten) Abschnitt selbst --
  // nur mit den Test-Schluesseln des Vektors moeglich.
  const neuUnterschrieben = (i: number, f: (a: PaketAbschnitt) => void): PaketAbschnitt[] => {
    const ab = kopie(abschnitte);
    f(ab[i]);
    const a = ab[i];
    a.sig = unterschreiben(
      V.abschnitte[i].validator_schluessel_nur_test,
      antwortNachricht(V.k, a.x, a.von, a.bis, hashListe(a.blaetter), a.fuer_inhaberin, a.buendel_hash, a.buendel_sig_hash, a.teile, a.zaehlung, a.basen_hash),
    );
    return ab;
  };

  test('Gutfall: x wie im Vektor, Zaehlungen je Stelle', () => {
    const erg = lauf();
    expect(erg.x).toBe(V.x);
    expect(erg.treffer).toEqual([3 + 4, 2 + 3]);
    expect(erg.fehler).toEqual([0, 0]);
  });

  test('vom Validator unterschrieben, aber die ehrliche Vorlage bestuende nicht', () => {
    const ab = neuUnterschrieben(1, (a) => (a.zaehlung![1] = [a.zaehlung![1][0], 2]));
    expect(() => lauf({ abschnitte: ab })).toThrow('BEFUND: nach den Zaehlungen der Validatoren bestuende die ehrliche Vorlage an Stelle 1 nicht');
  });

  test('vom Validator unterschrieben, aber Blatt, Teil oder Form passen nicht zur Kette', () => {
    expect(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.blaetter[2] = 'ef'.repeat(32))) })).toThrow('ergeben nicht die Wurzel');
    expect(() => lauf({ abschnitte: neuUnterschrieben(1, (a) => (a.teile![0] = '12'.repeat(32))) })).toThrow('Probe 0 passt nicht');
    expect(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.teile = null)) })).toThrow('Teil-Hashes oder Zaehlung fehlen');
    expect(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.zaehlung![0] = [6, 0])) })).toThrow('Teil-Hash oder Zaehlung'); // mehr Treffer als Stellen
    expect(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.zaehlung![0] = [2, 3])) })).toThrow('Teil-Hash oder Zaehlung'); // mehr Fehler als Treffer
    // Ein fremdes Chiffrat (fuer einen anderen Schluessel), vom Validator unterschrieben.
    expect(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.fuer_inhaberin = V.falsch_fuer_inhaberin)) })).toThrow('nicht fuer diesen Schluessel');
  });

  test('Abweichungen der Kette', () => {
    const mit = (f: (s: Record<string, unknown>) => void) => {
      const s = stand();
      f(s);
      return () => lauf({ stand: s });
    };
    expect(() => lauf({ stand: null })).toThrow('nicht auf der Kette');
    expect(mit((s) => (s.probe_art = undefined))).toThrow('Stichprobe v2');
    expect(mit((s) => (s.inhaber = validatoren[0]))).toThrow('jemand anderem');
    expect(mit((s) => (s.n = 12))).toThrow('n oder v');
    expect(mit((s) => (s.v = 3))).toThrow('n oder v');
    expect(mit((s) => (s.t = 3))).toThrow('Schwelle');
    expect(mit((s) => (s.tol = 7))).toThrow('Schwelle');
    expect(mit((s) => (s.stellen = [bestellung.stellen[1].adresse, bestellung.stellen[0].adresse]))).toThrow('Annahmestellen');
    expect(mit((s) => (s.wurzel = '00'.repeat(32)))).toThrow('Wurzel');
    expect(mit((s) => (s.proben = [V.proben[1], V.proben[0]]))).toThrow('Probe 0');
    expect(mit((s) => (s.gebunden = true))).toThrow('BEFUND');
    expect(mit((s) => (s.fehl = 1))).toThrow('BEFUND');
    expect(mit((s) => (s.tot = true))).toThrow('tot');
  });

  test('Eingaben der App', () => {
    expect(() => lauf({ K: 'kein K' })).toThrow('K');
    expect(() => lauf({ validatoren: [validatoren[0]] })).toThrow('n oder v');
    expect(() => lauf({ validatoren: [validatoren[1], validatoren[0]] })).toThrow('nicht von Validator 1');
    expect(() => lauf({ schluessel: '52'.repeat(32) })).toThrow('gehoert nicht zur Bestellung');
    expect(() => lauf({ abschnitte: kopie(abschnitte).slice(0, 1) })).toThrow('1 Abschnitte fuer 2');
  });

  test('Nr. 140 Teil 2f: jeder Fehler von annehmen nennt seine Art', () => {
    const mit = (f: (s: Record<string, unknown>) => void) => {
      const s = stand();
      f(s);
      return () => lauf({ stand: s });
    };
    // kette: der Stand auf der Kette laesst die Annahme nicht zu.
    expect(fehlerVon(() => lauf({ stand: null }))).toEqual(erwartet('kette', 'der Token steht nicht auf der Kette'));
    expect(fehlerVon(mit((s) => (s.probe_art = undefined)))).toEqual(erwartet('kette', 'auf der Kette kein Token mit Stichprobe v2'));
    expect(fehlerVon(mit((s) => (s.inhaber = validatoren[0])))).toEqual(erwartet('kette', 'auf der Kette gehoert der Token jemand anderem'));
    expect(fehlerVon(mit((s) => (s.tot = true)))).toEqual(erwartet('kette', 'der Token ist tot'));
    expect(fehlerVon(mit((s) => (s.gebunden = true)))).toEqual(erwartet('kette', 'BEFUND: der Token ist schon gebunden oder angemeldet, bevor die Inhaberin ihn angenommen hat'));
    // pruefung: Kette, Bestellung und Abschnitte passen nicht zusammen.
    expect(fehlerVon(mit((s) => (s.n = 12)))).toEqual(erwartet('pruefung', 'n oder v auf der Kette weichen ab'));
    expect(fehlerVon(mit((s) => (s.stellen = [bestellung.stellen[1].adresse, bestellung.stellen[0].adresse])))).toEqual(erwartet('pruefung', 'die Annahmestellen auf der Kette weichen von der Bestellung ab'));
    expect(fehlerVon(mit((s) => (s.wurzel = '00'.repeat(32))))).toEqual(erwartet('pruefung', 'die Blaetter ergeben nicht die Wurzel auf der Kette'));
    expect(fehlerVon(mit((s) => (s.proben = [V.proben[1], V.proben[0]])))).toEqual(erwartet('pruefung', 'Probe 0 passt nicht zu den Teil-Hashes der Validatoren'));
    expect(fehlerVon(() => lauf({ abschnitte: neuUnterschrieben(1, (a) => (a.zaehlung![1] = [a.zaehlung![1][0], 2])) }))).toEqual(erwartet('pruefung', 'BEFUND: nach den Zaehlungen der Validatoren bestuende die ehrliche Vorlage an Stelle 1 nicht'));
    expect(fehlerVon(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.fuer_inhaberin = V.falsch_fuer_inhaberin)) }))).toEqual(erwartet('pruefung', 'nicht fuer diesen Schluessel'));
    expect(fehlerVon(() => lauf({ validatoren: [validatoren[1], validatoren[0]] }))).toEqual(erwartet('pruefung', 'Abschnitt 1 ist nicht von Validator 1 unterschrieben'));
    // Die Bestellung nennt die Basen im Klartext; der Validator unterschreibt
    // den Hash eines Chiffrats, das die Inhaberin ihm nie schickte.
    expect(fehlerVon(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.basen_hash = '11'.repeat(32))) }))).toEqual(erwartet('pruefung', 'BEFUND: Validator 1 hat nicht in den eigenen Basen praepariert (Chiffrat getauscht)'));
    // antwort: der Stand oder ein Abschnitt hat nicht die erwartete Form,
    // auch ein Blatt oder Teil-Hash, den der Validator so unterschrieben hat.
    // Das Blatt prueft schon abschnittPruefen, vor merkleWurzel; die
    // Teil-Hashes prueft v2Pruefen, vor probeHashV2.
    expect(fehlerVon(mit((s) => (s.t = 3)))).toEqual(erwartet('antwort', 'Schwelle oder Toleranz'));
    expect(fehlerVon(mit((s) => (s.wurzel = 'xx')))).toEqual(erwartet('antwort', 'Wurzel oder Proben'));
    expect(fehlerVon(() => lauf({ abschnitte: kopie(abschnitte).slice(0, 1) }))).toEqual(erwartet('antwort', '1 Abschnitte fuer 2 Validatoren'));
    expect(fehlerVon(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.teile = null)) }))).toEqual(erwartet('antwort', 'Teil-Hashes oder Zaehlung fehlen'));
    expect(fehlerVon(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.zaehlung![0] = [6, 0])) }))).toEqual(erwartet('antwort', 'Teil-Hash oder Zaehlung'));
    expect(fehlerVon(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.blaetter[2] = 'zz')) }))).toEqual(erwartet('antwort', 'Abschnitt 1 hat nicht die Form'));
    expect(fehlerVon(() => lauf({ abschnitte: neuUnterschrieben(0, (a) => (a.teile![0] = 'zz')) }))).toEqual(erwartet('antwort', 'Teil-Hash oder Zaehlung'));
    // eingabe: K und die Liste der Validatoren kommen aus der App.
    expect(fehlerVon(() => lauf({ K: 'kein K' }))).toEqual(erwartet('eingabe', 'K'));
    expect(fehlerVon(() => lauf({ validatoren: ['x'] }))).toEqual(erwartet('eingabe', 'Validatoren'));
    // geraet: der Schluessel im Geraet gehoert nicht zur Bestellung.
    expect(fehlerVon(() => lauf({ schluessel: '52'.repeat(32) }))).toEqual(erwartet('geraet', 'Schluessel gehoert nicht zur Bestellung'));
  });
});

describe('N1 der Pruefung von #226: kein Text eines Validators in der Meldung', () => {
  // Ein einzelnes Surrogat kann ethers nicht in UTF-8 wandeln; die Meldung
  // seines Fehlers enthielt den ganzen Text.
  const MARKE = 'BOESE_MARKE boese.test';
  const N_STELLEN = abschnitte[abschnitte.length - 1].bis;
  const FELDER = Object.keys(abschnitte[0]) as (keyof PaketAbschnitt)[];

  test('jedes Feld des Abschnitts mit fremdem Text, auch unterschrieben, ergibt eine feste Meldung', () => {
    expect(FELDER).toEqual(expect.arrayContaining(['blaetter', 'fuer_inhaberin', 'buendel_hash', 'buendel_sig_hash', 'teile', 'zaehlung', 'sig']));
    const werte = [MARKE, MARKE + '\ud800', [MARKE + '\ud800'], [[MARKE, MARKE]], { [MARKE]: 1 }, null, 4711, [null], [[null, 1]]];
    for (const feld of [...FELDER, 'basen_hash'] as (keyof PaketAbschnitt)[]) {
      for (const wert of werte) {
        const ab = { ...kopie(abschnitte[0]), [feld]: wert } as PaketAbschnitt;
        const e = fehlerVon(() => abschnittPruefen(ab, V.k, N_STELLEN, 2, 1, validatoren[0]));
        const wo = `${feld} = ${JSON.stringify(wert)}: ${e.meldung}`;
        // Fehlende Teil-Hashes oder Zaehlungen aendern nur die Nachricht.
        const form = !(wert === null && (feld === 'teile' || feld === 'zaehlung')) && !(feld === 'teile' && Array.isArray(wert) && typeof wert[0] === 'string') && !(feld === 'sig' && typeof wert === 'string');
        expect([wo, e.art, e.meldung]).toEqual(form
          ? [wo, 'antwort', 'Abschnitt 1 hat nicht die Form']
          : [wo, 'pruefung', 'Abschnitt 1 ist nicht von Validator 1 unterschrieben']);
      }
    }
  });

  test('ein Blatt oder das Chiffrat mit fremdem Text neben gueltigen Werten', () => {
    for (const f of [
      (a: PaketAbschnitt) => (a.blaetter[1] = MARKE + '\ud800'),
      (a: PaketAbschnitt) => (a.blaetter[1] = a.blaetter[1].toUpperCase() + '\n'),
      (a: PaketAbschnitt) => ((a.blaetter as unknown[])[1] = [a.blaetter[1]]),
      (a: PaketAbschnitt) => (a.fuer_inhaberin += '\ud800'),
      (a: PaketAbschnitt) => (a.fuer_inhaberin += '\n'),
      (a: PaketAbschnitt) => (a.fuer_inhaberin = ''),
      // H2 der Nachpruefung: eine Zaehlung ist genau ein Paar.
      (a: PaketAbschnitt) => ((a.zaehlung as unknown[])[0] = [...a.zaehlung![0], 0]),
      (a: PaketAbschnitt) => ((a.zaehlung as unknown[])[0] = [a.zaehlung![0][0]]),
    ]) {
      const ab = kopie(abschnitte[0]);
      f(ab);
      expect(fehlerVon(() => abschnittPruefen(ab, V.k, N_STELLEN, 2, 1, validatoren[0]))).toEqual(erwartet('antwort', 'Abschnitt 1 hat nicht die Form'));
    }
    expect(() => abschnittPruefen(kopie(abschnitte[0]), V.k, N_STELLEN, 2, 1, validatoren[0])).not.toThrow();
  });
});

describe('N1 der Nachpruefung von #226: Meldung eines gefangenen Fehlers', () => {
  const MARKE = 'BOESE_MARKE boese.test';
  const gefangen = (f: () => unknown): unknown => {
    try {
      f();
    } catch (e) {
      return e;
    }
    throw new Error('kein Fehler');
  };

  const WERT = 'Wert hat nicht die erwartete Form';

  test('eigene Fehler behalten ihre Meldung, fremde zeigen nie den abgelehnten Wert', () => {
    expect(fehlerMeldung(new QuantenSFehler('Größe\n' + 'a'.repeat(300), 'antwort'))).toBe('Größe\n' + 'a'.repeat(300));
    const { ethers } = require('ethers');
    for (const [f, soll] of [
      [() => ethers.toUtf8Bytes(MARKE + '\ud800'), WERT],
      [() => ethers.getBytes(MARKE), WERT],
      // H3 der zweiten Nachpruefung: hier steht der Wert auch in der Kurzfassung.
      [() => ethers.getBigInt(MARKE), WERT],
      [() => ethers.getNumber(MARKE), WERT],
      [() => ethers.toBeHex(MARKE), WERT],
      [() => BigInt(MARKE), 'Daten nicht lesbar'],
      [() => JSON.parse(MARKE), 'Daten nicht lesbar'],
      [() => JSON.parse(`{"${MARKE}":`), 'Daten nicht lesbar'],
    ] as [() => unknown, string][]) {
      const e = gefangen(f);
      expect(fehlerMeldung(e)).toBe(soll);
    }
    // Vorbedingung: roh stuende der Text in der Meldung, bei Zahlen auch in der Kurzfassung.
    expect((gefangen(() => ethers.toUtf8Bytes(MARKE + '\ud800')) as Error).message).toContain(MARKE);
    expect((gefangen(() => ethers.getBigInt(MARKE)) as { shortMessage: string }).shortMessage).toContain(MARKE);
    // Jeder Code, mit dem ethers einen Wert abweist; Netz und Wallet bleiben lesbar.
    for (const code of ['INVALID_ARGUMENT', 'MISSING_ARGUMENT', 'UNEXPECTED_ARGUMENT', 'VALUE_MISMATCH', 'BAD_DATA', 'NUMERIC_FAULT', 'BUFFER_OVERRUN']) {
      expect(fehlerMeldung(ethers.makeError(MARKE, code, {}))).toBe(WERT);
    }
    expect(fehlerMeldung(ethers.makeError('user rejected action', 'ACTION_REJECTED', { reason: MARKE }))).toBe('user rejected action');
    expect(fehlerMeldung(ethers.makeError('request timeout', 'TIMEOUT', { reason: MARKE }))).toBe('request timeout');
  });

  test('Nr. 158: ein Fehler des sicheren Speichers nennt den Namen des Eintrags nicht', () => {
    // Texte aus SecureStoreExceptions.kt (Android) und lib/geraetSpeicher.ts.
    for (const m of [
      "Calling the 'getValueWithKeyAsync' function has failed\n→ Caused by: Could not decrypt the value for key 'aequitas_pq_seed_v1' under keychain 'key_v1'. Caused by: unknown",
      "An error occurred when writing to key: 'aequitas_pq_seed_v1' under keychain: 'key_v1'. Caused by: unknown",
      'Schluesselbund: aequitas_pq_seed_v1 nicht geloescht',
    ]) expect(fehlerMeldung(new Error(m))).toBe('sicherer Speicher: Zugriff gescheitert');
    for (const m of ['Could not Authenticate the user: canceled', 'User has no key', 'Fehler im Schluesselbund: x']) expect(fehlerMeldung(new Error(m))).toBe(m);
  });

  test('Nr. 158: kennt ethers die Ablehnung des Knotens nicht, gilt dessen Text, begrenzt', () => {
    const { ethers } = require('ethers');
    const e = (error: unknown) => ethers.makeError('could not coalesce error', 'UNKNOWN_ERROR', { error, payload: { params: [MARKE] } } as any);
    expect(fehlerMeldung(e({ code: -32000, message: 'server busy\n\u202e' + 'x'.repeat(5000) }))).toBe('server busy  ' + 'x'.repeat(187));
    for (const ohne of [{ code: 1 }, { message: '' }, { message: 5 }, null, undefined]) expect(fehlerMeldung(e(ohne))).toBe('could not coalesce error');
    // Nur bei diesem Code: sonst sagt die Kurzfassung, was war.
    expect(fehlerMeldung({ shortMessage: 'insufficient funds', code: 'INSUFFICIENT_FUNDS', error: { message: 'anderes' } })).toBe('insufficient funds');
  });

  test('anderes bleibt lesbar, in einer Zeile und hoechstens 200 Zeichen', () => {
    expect(fehlerMeldung(new TypeError('Network request failed'))).toBe('Network request failed');
    expect(fehlerMeldung(new Error('a\nb\u202e' + 'c'.repeat(300)))).toBe('a b ' + 'c'.repeat(196));
    expect(fehlerMeldung('kein Error\n')).toBe('kein Error ');
    for (const e of [undefined, null, 5, {}, { message: 5 }, { shortMessage: 5 }]) expect(fehlerMeldung(e)).toBe('');
  });

  test('H5 der zweiten Nachpruefung von #226: die laengste Meldung der Wallet bleibt ganz, eine laengere wird gekuerzt', () => {
    // Zusammengesetzt wie in signer.ts: der Grund der Wallet hat dort hoechstens 160 Zeichen und ein Auslassungszeichen.
    for (const kopf of [NETZ_NICHT_FREIGEGEBEN, NETZ_FEHLT_IN_WALLET]) {
      const lang = `${kopf} (Wallet: ${'g'.repeat(160)}…)`;
      expect(lang.length).toBeGreaterThan(200);
      expect(fehlerMeldung(new Error(lang), WALLET_MELDUNG_MAX)).toBe(lang);
      expect(fehlerMeldung(new Error(lang))).toBe(lang.slice(0, 200));
    }
    expect(WALLET_MELDUNG_MAX).toBe(400);
    for (const e of [new Error('x'.repeat(1000)), 'x'.repeat(1000), { shortMessage: 'x'.repeat(1000) }]) expect(fehlerMeldung(e, WALLET_MELDUNG_MAX)).toBe('x'.repeat(400));
    expect(fehlerMeldung(new Error('a\nb\u202ec'), WALLET_MELDUNG_MAX)).toBe('a b c');
  });

  /** In { ... }: der Rest einer Destrukturierung, auch mit { ... } darin (eine Ebene). */
  const INNEN = '(?:[^{}]|\\{[^{}]*\\})*';
  /**
   * Die Zeilen, die einen gefangenen Fehler selbst zu Text machen: ein Feld mit
   * Text lesen (.message, .shortMessage, .stack, .cause, auch als ['message'] und
   * { message }) oder ihn umwandeln (String(e), JSON.stringify(e), `${e}`,
   * e.toString(), e + '...', auch mit "as"). Die Namen kommen aus catch (e) und
   * .catch((e). Nicht gefunden wird ein Fehler, der erst in eine andere Variable,
   * eine Liste oder eine eigene Funktion geht.
   */
  const rohGelesen = (text: string): string[] => {
    const namen = [...new Set([...text.matchAll(/\bcatch\s*\(\s*\(?\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].join('|').replace(/\$/g, '\\$');
    const feld = '(?:message|shortMessage|stack|cause)';
    const muster = [new RegExp(`\\.${feld}(?![\\w$])`), new RegExp(`\\[\\s*['"\`]${feld}['"\`]\\s*\\]`), new RegExp(`\\{${INNEN}\\b${feld}\\b${INNEN}\\}[\\s}]*=(?!=)`)];
    if (namen) {
      muster.push(
        new RegExp(`\\bString\\([\\s(]*(${namen})(?![\\w$])`),
        new RegExp(`\\bJSON\\s*\\.\\s*stringify\\([^)]*(?<![\\w$.])(${namen})(?![\\w$])`),
        new RegExp(`\\$\\{[\\s(]*(${namen})(?![\\w$(])`),
        new RegExp(`(?<![\\w$.])(${namen})(\\s+as\\s+[\\w$.]+\\s*\\))?\\s*(\\?\\.|\\.)\\s*toString\\b`),
        new RegExp(`(?<![\\w$.])(${namen})\\s*\\+(?!\\+)|\\+\\s*(${namen})(?![\\w$.?(])`),
      );
    }
    return text.split('\n').filter((z) => muster.some((r) => r.test(z))).map((z) => z.trim());
  };

  test('der Suchtest erkennt die ueblichen Schreibweisen', () => {
    for (const z of [
      'zeige(e.message);', 'zeige(e?.message);', "zeige(e['message']);", 'const { message } = e;', 'const { code, message: m } = e as Error;', 'const { info: { x }, message } = e as any;', 'const { message, info: { x } } = e as any;',
      'zeige(String(e));', 'zeige(String(e).slice(0, 200));', 'zeige(String(e ?? 5));', 'zeige(`Fehler: ${e}`);', 'zeige(`${ e }`);', 'zeige(e.toString());', 'zeige(e?.toString());', "zeige(e + '');", "zeige('Fehler: ' + e);",
      'zeige(e.shortMessage);', "zeige((e as any)['shortMessage']);", 'const { shortMessage } = e as any;', 'zeige(e.stack);', 'zeige(String(e.cause));', 'zeige(String((e as Error)));',
      'zeige(JSON.stringify(e));', 'zeige(JSON.stringify({ fehler: e }));', 'zeige(`${e as Error}`);', 'zeige(`${(e as Error)}`);', 'zeige((e as Error).toString());',
    ]) {
      expect([z, rohGelesen(`try { f(); } catch (e) {\n  ${z}\n}`)]).toEqual([z, [z]]);
      expect([z, rohGelesen(`f().catch((e) => {\n  ${z}\n});`)]).toEqual([z, [z]]);
    }
    for (const z of ['zeige(fehlerMeldung(e));', 'throw e;', 'if (e instanceof Error) return;', 'zeige(String(ergebnis));', 'zeige(`${ende}`);', 'a.messages.push(1);', 'summe += wert;', "zeige(t('x') + ende);", 'zeige(`${fehlerMeldung(e)}`);', 'zeige(JSON.stringify(ergebnis));', 'zeige(JSON.stringify({ e2: 1 }));']) {
      expect([z, rohGelesen(`try { f(); } catch (e) {\n  ${z}\n}`)]).toEqual([z, []]);
    }
  });

  // Der ganze Code der App: jeder Ordner mit .ts oder .tsx ausser Tests, Bau und
  // Paketen. Ein neuer Ordner ist damit von selbst dabei.
  const { readFileSync, readdirSync } = require('fs');
  const { join } = require('path');
  const wurzel = join(__dirname, '..', '..');
  const AUSSEN = new Set(['node_modules', '__tests__', 'android', 'ios', 'plugins', 'scripts', 'vendor', 'dist', 'coverage']);
  const appDateien = (o = ''): string[] => (readdirSync(join(wurzel, o), { withFileTypes: true }) as { name: string; isDirectory(): boolean }[]).flatMap((e) => {
    const pfad = o ? `${o}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name.startsWith('.') || AUSSEN.has(e.name) ? [] : appDateien(pfad);
    return /\.[jt]sx?$/.test(e.name) ? [pfad] : [];
  });
  const lies = (d: string): string => readFileSync(join(wurzel, d), 'utf8');

  test('die App macht einen gefangenen Fehler nur an den bekannten Stellen selbst zu Text', () => {
    const dateien = appDateien();
    expect(dateien).toEqual(expect.arrayContaining(['lib/quantenS.ts', 'lib/quantengeld.ts', 'lib/useQuantenSAutomatik.ts', 'app/quanten-token.tsx', 'app/quantengeld.tsx', 'app/quantenschutz.tsx', 'components/QuantenSAutomatik.tsx', 'components/QuantenschutzKarte.tsx', 'app/(tabs)/wallet.tsx', 'contexts/WalletContext.tsx', 'hooks/use-tresor-senden.ts', 'src/domain/registerV8.ts']));
    const stellen = dateien.flatMap((d) => rohGelesen(lies(d)).map((z) => `${d}|${z}`));
    expect(stellen.sort()).toEqual([
      // Vergleich mit einer eigenen Meldung oder Zuordnung zu einem festen Text;
      // der Text des Fehlers erscheint nicht.
      "app/onboarding.tsx|: e?.message === wallet.WALLET_VORHANDEN",
      "app/onboarding.tsx|e?.message === wallet.EINGABE_UNGUELTIG",
      "app/onboarding.tsx|setError(e?.message === wallet.WALLET_VORHANDEN ? t('onboarding.walletVorhanden') : t('common.failedTryAgain'));",
      "app/quanten-token.tsx|if (e instanceof Error && e.message === SCHLUESSEL_WEG) setStelleWeg(true);",
      "app/schluessel-wiederherstellen.tsx|const m = err?.message;",
      "app/tresor.tsx|else if (e?.message === TRESOR_ANDERER) {",
      "app/tresor.tsx|else if (e?.message === TRESOR_ENTFERNT) absage(t('tresor.einrichtenEntfernt'));",
      "app/tresor.tsx|if (e?.message === TRESOR_WARTET) absage(t('tresor.einrichtenWartet'));",
      "app/tresor.tsx|if (begonnen && (e?.message === TRESOR_WARTET || e?.message === TRESOR_ANDERER)) merkeBegonnen(begonnen, false);",
      "app/zwilling.tsx|const m = String(e?.message ?? '');",
      "contexts/WalletContext.tsx|err instanceof Error && err.message === localWallet.ADRESSE_UNLESBAR",
      "lib/globalErrorHandler.ts|if (typeof e?.stack === 'string' && WALLETCONNECT_PFAD.test(e.stack)) return true;",
      "lib/globalErrorHandler.ts|return error instanceof TypeError && e?.message === BEKANNTE_MELDUNG && jetzt < aufbauBis;",
      "lib/ibmQuantum.ts|if (e instanceof IbmFehler && /^Geräte: HTTP 40[13]$/.test(e.message)) continue;",
      "lib/quantenSPraepIbm.ts|if (/^Anmeldung bei IBM: HTTP 4\\d\\d$/.test(String((e as Error)?.message ?? ''))) {",
      "lib/quantenSPraepIbm.ts|const t = String((e as Error)?.message ?? '');",
      "lib/quantenSInhaberin.ts|if (e instanceof Error && e.message === SCHLUESSEL_WEG) return true;",
      "lib/quantenSStelle.ts|if (optionen?.neuAnlegen !== true || !(e instanceof Error) || e.message !== SCHLUESSEL_WEG) throw e;",
      "lib/quantenSZahlung.ts|if (e instanceof Error && e.message === SCHLUESSEL_WEG) neu = e;",
      ...Array(6).fill("lib/signer.ts|const text = String((e as any)?.message ?? e ?? '');"),
      "lib/signer.ts|if (istAbgelehnt(e) || (e as any)?.message === WALLET_ANTWORTET_NICHT) throw e;",
      "lib/signer.ts|return hatCode4902(e) || KETTE_FEHLT.test(String((e as any)?.message ?? e ?? ''));",
      "lib/ueberweisung.ts|const text = [roh?.shortMessage, roh?.message, JSON.stringify(roh?.info ?? '')]",
      "lib/walletconnect.ts|if (istAbgelehnt(e) || (e as any)?.message === WALLET_ANTWORTET_NICHT) throw e;",
      "lib/walletconnect.ts|if (istAbgelehnt(f) || (f as any)?.message === WALLET_ANTWORTET_NICHT || (f instanceof NetzNichtAngelegt && f.voruebergehend)) throw f;",
      // Der Grund des Knotens (apiPost gibt seine Antwort ungeprueft weiter) geht
      // als neuer Fehler weiter; die Seite zeigt ihn mit fehlerMeldung.
      "app/(tabs)/identity.tsx|if (!result.success) throw new Error(result.message || t('identity.registrationFailed'));",
      "app/(tabs)/trade.tsx|if (!d.success) throw new Error(d.message || t('trade.addFailed'));",
      "app/(tabs)/trade.tsx|if (!d.success) throw new Error(d.message || t('trade.removeFailed'));",
      "app/(tabs)/trade.tsx|if (!d.success) throw new Error(d.message || t('trade.swapFailed'));",
      "app/(tabs)/trade.tsx|if (!d.success) throw new Error(d.message || t('wallet.faucetFailed'));",
      "app/(tabs)/wallet.tsx|if (!d.success) throw new Error(d.message || t('wallet.faucetFailed'));",
      // Kein Fehler: die EIP-712-Nachricht der Registrierung.
      "lib/identity.ts|signer.signTypedData(td.domain, td.types, td.message as unknown as Record<string, unknown>),",
      // Die Klasse Gesagt der Seite: Ihr Text kommt aus t(...).
      "app/bezahlen.tsx|if (e instanceof Gesagt) return setFehler({ text: e.message, wallet });",
      // Eigene Fehler (QuantenSFehler) und fehlerMeldung selbst; IBM kuerzt selbst.
      "lib/ibmQuantum.ts|const m = j?.errors?.[0]?.message ?? j?.message ?? j?.error;",
      "lib/quantenS.ts|if (e instanceof QuantenSFehler) return e.message;",
      "lib/quantenS.ts|if (typeof f?.message !== 'string') return '';",
      "lib/quantenS.ts|if (typeof f?.shortMessage === 'string') {",
      "lib/quantenS.ts|return NENNT_EINTRAG.test(f.message) ? 'sicherer Speicher: Zugriff gescheitert' : knotenText(f.message, max);",
      "lib/quantenS.ts|const grund = f.code === 'UNKNOWN_ERROR' ? f.error?.message : undefined;",
      // Vergleicht nur, zeigt nichts: hat Knoten oder Wallet klar abgelehnt?
      "lib/ueberweisung.ts|if (f?.code === 'INSUFFICIENT_FUNDS') return klarerGrund(f.info?.error?.message);",
      "lib/ueberweisung.ts|return f?.code === 'UNKNOWN_ERROR' && klarerGrund(f.error?.message);",
      "lib/ueberweisung.ts|return [4100, 4200, 4902, -32700, -32600, -32601, -32602].includes(f.code) || klarerGrund(f.message);",
      "lib/quantenS.ts|return knotenText(typeof grund === 'string' && grund ? grund : f.shortMessage, max);",
      "lib/quantenS.ts|throw new QuantenSFehler(e.message, art);",
      "lib/quantenSStelle.ts|return { art, text: `Validator ${g.j}: ${g.fehler.message}` };",
      "lib/quantenSStelle.ts|letzter = e.message;",
      "lib/quantenSStelle.ts|fehler(`Oeffnung: Validator ${x} gibt sie nicht: ${runde.map((g) => g.message).join('; ')}`, sammelArt(runde));",
    ].sort());
  });

  test('eine Seite oder ein Hook kuerzt nur dort auf 200 Zeichen, wo keine Meldung der Wallet ankommt', () => {
    const stellen = appDateien().filter((d) => /\.tsx$|^hooks\//.test(d)).flatMap((d) => [...lies(d).matchAll(/fehler(?:Meldung|Angabe)\((\w+)\)/g)].map((m) => `${d}|${m[1]}`));
    expect(stellen.sort()).toEqual([
      'app/(tabs)/identity.tsx|e', // Loeschen beim Coordinator
      'app/(tabs)/wallet.tsx|e', // Entsperren der Wallet dieser App; zeigt nur Fehler des Geraets
      'app/bezahlen.tsx|e', // Ablauf der Zahlung; nur mit der Wallet dieser App
      'app/biometric-capture.tsx|e', // Buergschaft beim Coordinator
      'app/biometric-capture.tsx|proveResult', // Antwort des Knotens
      'app/biometric-capture.tsx|r', // Antwort des Knotens
      'app/coordinator-binden.tsx|e', // Abfrage beim Coordinator
      'app/empfangen.tsx|e', // Ablage im Geraet
      'app/empfangen.tsx|e', // Abfrage des Geraets und eigener Schluessel; nur mit der Wallet dieser App
      'app/quanten-ausgabe.tsx|e',
      'app/quanten-ausgabe.tsx|e',
      'app/quanten-token.tsx|e',
      'app/quantengeld.tsx|e',
      'app/quantengeld.tsx|e',
      'app/quantenschutz.tsx|e', // Fehler der Wallet faengt zusageHinterlegen
      'components/Kasse.tsx|e', // Zahlungslink und Speicher im Geraet
      'hooks/use-zahlung.ts|e', // Eintrag der Zahlung im Geraet
    ].sort());
  });

  test('jede Seite, die eine Ueberweisung aus der Wallet sendet, zeigt den Fehler mit sendeFehlerText', () => {
    const seiten = appDateien().filter((d) => /\.tsx$/.test(d) && /\.sendTransaction\(|await auszahlen\(/.test(lies(d)));
    expect(seiten.sort()).toEqual(['app/tresor.tsx', 'app/unternehmen.tsx']);
    // Vom Senden bis zum ersten catch und dessen erster Zeile.
    for (const d of seiten) expect([d, /(?:\.sendTransaction\(|await auszahlen\()[\s\S]*?\} catch \(e: \w+\) \{\n([^\n]*)/.exec(lies(d))?.[1]]).toEqual([d, expect.stringContaining('sendeFehlerText(e, t)')]);
  });

  /** Die Zeile ohne jeden Aufruf knotenText(...) samt Inhalt. */
  const ohneKnotenText = (z: string): string => {
    for (let i = z.indexOf('knotenText('); i >= 0; i = z.indexOf('knotenText(')) {
      let j = i + 'knotenText('.length;
      for (let tiefe = 1; j < z.length && tiefe > 0; j++) tiefe += z[j] === '(' ? 1 : z[j] === ')' ? -1 : 0;
      z = z.slice(0, i) + z.slice(j);
    }
    return z;
  };
  /**
   * Die Zeilen, die ein Textfeld aus der Antwort eines Dienstes ausserhalb von
   * knotenText lesen: r.error, r['error'], { error } = r. Nur nachgesehen, ob es
   * Text ist (typeof r.error, && r.error ?), zaehlt nicht. Nicht gefunden wird ein
   * Feld mit anderem Namen und eine Antwort, die als Ganzes weitergeht.
   */
  const dienstGelesen = (text: string): string[] => {
    const feld = '(?:error|detail|reason|trust_reasons|challenge_type|challenge_passed)';
    const muster = [new RegExp(`\\.${feld}\\b(?!\\()`), new RegExp(`\\[\\s*['"\`]${feld}['"\`]\\s*\\]`), new RegExp(`\\{${INNEN}\\b${feld}\\b${INNEN}\\}[\\s}]*=(?![=>])`)];
    const rest = (z: string) => ohneKnotenText(z).replace(/typeof [\w$?.]+/g, '').replace(/&&\s*[\w$?.]+\s*\?(?!\.)/g, '?');
    // const {, error, } = r ueber mehrere Zeilen: als eine Zeile gemeldet.
    const mehrzeilig = [...text.matchAll(new RegExp(`\\{${INNEN}\\b${feld}\\b${INNEN}\\}[\\s}]*=(?![=>])[^\\n]*`, 'g'))].map((m) => m[0]).filter((m) => m.includes('\n')).map((m) => m.replace(/\s+/g, ' '));
    return [...text.split('\n').map((z) => z.trim()).filter((z) => !/^(\/\/|\*|\/\*)/.test(z) && !z.includes('console.error') && muster.some((r) => r.test(rest(z)))), ...mehrzeilig];
  };

  test('der Suchtest fuer Antworten erkennt die ueblichen Schreibweisen', () => {
    for (const z of [
      'zeige(r.error);', 'zeige(r?.detail);', "zeige(r['error']);", 'const { error } = r;', 'const { ok, detail: d } = await res.json();', 'const { a: { b }, error } = r;', 'const { error, a: { b } } = r;', 'const { a: { error } } = r;', 'zeige(r.reason);', "zeige(r.trust_reasons.join('; '));", 'zeige(v.challenge_type);',
      'zeige(knotenText(r.detail), r.error);', "zeige(typeof r.error === 'string' ? r.error : '');", "zeige(typeof r.error === 'string' && r.error ? r.error.slice(0, 200) : '');",
    ]) expect([z, dienstGelesen(`  ${z}`)]).toEqual([z, [z]]);
    expect(dienstGelesen('  const {\n    ok,\n    error,\n  } = await res.json();\n')).toEqual(['{ ok, error, } = await res.json();']);
    expect(dienstGelesen('  const x = {\n    ok,\n    error,\n  };\n')).toEqual([]);
    for (const z of [
      'zeige(knotenText(r.error));', 'zeige(knotenText(String(r.votes[0].error), 60));', "zeige(typeof r?.error === 'string' ? knotenText(r.error, 300) : '');", "zeige(typeof r?.error === 'string' && r.error ? knotenText(r.error) : '');",
      '// r.error', 'console.error(r);', 'zeige(r.errors);', 'if (r.ok) return { error: null };',
    ]) expect([z, dienstGelesen(`  ${z}`)]).toEqual([z, []]);
  });

  test('Text eines Dienstes geht nur begrenzt in eine Meldung', () => {
    // Jede Zeile, die das Feld einer Antwort liest, begrenzt es mit knotenText
    // oder steht hier.
    const stellen = appDateien().flatMap((d) => dienstGelesen(lies(d)).map((z) => `${d}|${z}`));
    expect(stellen.sort()).toEqual([
      // Nur ob es das Feld gibt oder welcher feste Wert es ist.
      "app/biometric-capture.tsx|{result?.votes?.[0]?.error ? (",
      'app/biometric-capture.tsx|test-harness debugging" posture as result.votes[0].error',
      "components/Verlauf.tsx|<Text style={S.leer}>{fehler ? t('history.error') : t('history.empty')}</Text>",
      "lib/biometricIdentity.ts|if (body?.detail === 'zwilling_nicht_aktiv') {",
      "lib/biometricIdentity.ts|const gruende = Array.isArray(r.trust_reasons) ? knotenText(r.trust_reasons.join('; ')) : '';",
      "lib/biometricIdentity.ts|if (!body?.nonce || !body?.challenge_type) return null;",
      // Waehlt einen festen Text (challengeInstruction); angezeigt wird es nicht.
      "lib/biometricIdentity.ts|return { nonce: body.nonce, challengeType: body.challenge_type, flashSequence };",
      // Diese oder die naechsten Zeilen begrenzen es (knotenText, vomKnoten, IBM selbst).
      "lib/quantenS.ts|const grund = f.code === 'UNKNOWN_ERROR' ? f.error?.message : undefined;",
      // Vergleicht nur, zeigt nichts (knotenLehntAb).
      "lib/ueberweisung.ts|if (f?.code === 'INSUFFICIENT_FUNDS') return klarerGrund(f.info?.error?.message);",
      "lib/ueberweisung.ts|return f?.code === 'UNKNOWN_ERROR' && klarerGrund(f.error?.message);",
      "lib/ibmQuantum.ts|const m = j?.errors?.[0]?.message ?? j?.message ?? j?.error;",
      "lib/pq.ts|if (typeof j?.error === 'string') t = j.error;",
      "lib/prueferRegister.ts|const t = typeof j?.error === 'string' ? j.error : typeof j?.detail === 'string' ? j.detail : '';",
      "lib/quantenSStelleNachweis.ts|const grund = (j as { error?: unknown } | null)?.error;",
      "lib/quantengeld.ts|const t = typeof j?.error === 'string' ? j.error : typeof j?.detail === 'string' ? j.detail : '';",
    ].sort());
  });
});

describe('H1 der Pruefung von #226: Text des Knotens in einer Meldung', () => {
  test('hoechstens 200 Zeichen, eine Zeile, nichts Unsichtbares', () => {
    expect(knotenText('rejected: quanten_w_form: Größe 5 %')).toBe('rejected: quanten_w_form: Größe 5 %');
    expect(knotenText('a'.repeat(5000))).toBe('a'.repeat(200));
    const zeichen = ['\u0000', '\t', '\n', '\r', '\u001b', '\u007f', '\u0085', '\u200b', '\u200f', '\u2028', '\u2029', '\u202e', '\u2066', '\u2069', '\ufeff'];
    for (const z of zeichen) expect(knotenText(`a${z}b${z}`)).toBe('a b ');
  });

  // Hinweis 2 der Pruefung von #227: Die Liste nannte nur einen Teil. Faellt
  // dieser Test nach einem Update von Node, kennt dessen Unicode neue Zeichen.
  test('jedes Steuer-, Format- und unsichtbare Zeichen und jedes halbe Zeichenpaar wird ein Leerzeichen, kein anderes', () => {
    // Als Text, damit Babel das Muster nicht umschreibt: Es gelten die Klassen von Node.
    const soll = new RegExp('[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}]', 'u');
    const falsch: string[] = [];
    let ersetzt = 0;
    for (let c = 0; c <= 0x10ffff; c++) {
      const z = String.fromCodePoint(c);
      const weg = soll.test(z);
      if (weg) ersetzt++;
      if (knotenText(`a${z}b`) !== (weg ? 'a b' : `a${z}b`)) falsch.push(c.toString(16));
    }
    expect(falsch).toEqual([]);
    expect(ersetzt).toBeGreaterThan(6000);
  });

  test('das Kuerzen halbiert kein Zeichenpaar', () => {
    const emoji = '\u{1f600}';
    expect(knotenText('a'.repeat(199) + emoji + 'b')).toBe('a'.repeat(199) + ' ');
    expect(knotenText('a'.repeat(198) + emoji + 'b')).toBe('a'.repeat(198) + emoji);
    expect(knotenText('a'.repeat(199) + '\u{e0041}')).toBe('a'.repeat(199) + ' ');
    // Vom Absender: umgedrehte und einzelne Haelften neben ganzen Paaren.
    expect(knotenText(`\udc00\ud800${emoji}\ud83d${emoji}\ude00`)).toBe(`  ${emoji} ${emoji} `);
  });
});

describe('Nr. 140 Teil 2f: die Fehler aus lib/quantenS.ts nennen ihre Art', () => {
  const c: string = abschnitte[0].fuer_inhaberin;
  const nullen = (n: number) => new Uint8Array(n);
  const zufall = (n: number) => new Uint8Array(n).fill(7);

  test('mitArt gibt nur einem Fehler dieser Datei ohne Art und ohne Code die Art', () => {
    expect(mitArt('antwort', () => 42)).toBe(42);
    // Ohne mitArt hat ein Formfehler keine Art, mit mitArt die des Aufrufers.
    expect(fehlerVon(() => eciesOeffnen(schl, 'zz'))).toEqual(erwartet(undefined, 'Chiffrat: Form'));
    expect(fehlerVon(() => mitArt('antwort', () => eciesOeffnen(schl, 'zz')))).toEqual(erwartet('antwort', 'Chiffrat: Form'));
    expect(fehlerVon(() => mitArt('geraet', () => merkleWurzel([])))).toEqual(erwartet('geraet', 'keine Blaetter'));
    // Eine Art, die der Fehler schon hat, bleibt.
    expect(fehlerVon(() => mitArt('antwort', () => eciesOeffnen(schl, V.falsch_fuer_inhaberin)))).toEqual(erwartet('pruefung', 'nicht fuer diesen Schluessel'));
    // Ein Fehler mit Code (der Code bringt die Art geraet mit) bleibt, wie er ist.
    expect(fehlerVon(() => mitArt('antwort', () => { throw new QuantenSFehler('Zustand', 'keine_ablage'); }))).toEqual({ art: 'geraet', code: 'keine_ablage', meldung: 'Zustand' });
    // Eine Unterklasse und ein fremder Fehler gehen unveraendert weiter.
    class Unter extends QuantenSFehler {}
    const u = new Unter('unter');
    const t = new TypeError('fremd');
    for (const e of [u, t]) {
      let gefangen: unknown;
      try {
        mitArt('antwort', () => {
          throw e;
        });
      } catch (x) {
        gefangen = x;
      }
      expect(gefangen).toBe(e);
    }
    expect(u.art).toBeUndefined();
  });

  test('Chiffrat: falscher Schluessel pruefung, Form antwort, Inhalt antwort oder pruefung', () => {
    expect(fehlerVon(() => eciesOeffnen(schl, V.falsch_fuer_inhaberin))).toEqual(erwartet('pruefung', 'nicht fuer diesen Schluessel'));
    expect(fehlerVon(() => fuerInhaberinOeffnen(schl, V.falsch_fuer_inhaberin, V.k, 0, 5))).toEqual(erwartet('pruefung', 'nicht fuer diesen Schluessel'));
    expect(fehlerVon(() => fuerInhaberinOeffnen(schl, 'zz', V.k, 0, 5))).toEqual(erwartet('antwort', 'Chiffrat: Form'));
    expect(fehlerVon(() => fuerInhaberinOeffnen(schl, '04', V.k, 0, 5))).toEqual(erwartet('antwort', 'Chiffrat: zu kurz'));
    expect(fehlerVon(() => fuerInhaberinOeffnen(schl, c, '0'.repeat(64), 0, 5))).toEqual(erwartet('pruefung', 'fuer die Inhaberin: passt nicht'));
    const an = (klar: string) => eciesVerschluesseln(pubVon(schl), new TextEncoder().encode(klar), zufall);
    expect(fehlerVon(() => fuerInhaberinOeffnen(schl, an('kein json'), V.k, 0, 5))).toEqual(erwartet('antwort', 'fuer die Inhaberin: kein JSON'));
    const inhalt = JSON.parse(new TextDecoder().decode(eciesOeffnen(schl, c)));
    expect(fehlerVon(() => fuerInhaberinOeffnen(schl, an(JSON.stringify({ ...inhalt, x: '2' })), inhalt.k, inhalt.von, inhalt.bis))).toEqual(erwartet('antwort', 'fuer die Inhaberin: x'));
    expect(fuerInhaberinOeffnen(schl, an(JSON.stringify(inhalt)), inhalt.k, inhalt.von, inhalt.bis)).toBe(inhalt.x);
  });

  test('Abschnitt: Form antwort, Unterschrift pruefung', () => {
    const a = kopie(abschnitte[0]);
    expect(fehlerVon(() => abschnittPruefen(a, V.k, V.n, V.v, 1, validatoren[1]))).toEqual(erwartet('pruefung', 'Abschnitt 1 ist nicht von Validator 1 unterschrieben'));
    a.buendel_hash = 'xx';
    expect(fehlerVon(() => abschnittPruefen(a, V.k, V.n, V.v, 1, validatoren[0]))).toEqual(erwartet('antwort', 'Abschnitt 1 hat nicht die Form'));
  });

  test('Zufall, Bits und Bindung im Geraet: geraet', () => {
    expect(fehlerVon(() => eciesVerschluesseln(pubVon(schl), new Uint8Array(1), nullen))).toEqual(erwartet('geraet', 'Zufall'));
    expect(fehlerVon(() => eciesVerschluesseln(pubVon(schl), new Uint8Array(1), (n) => new Uint8Array(n - 1)))).toEqual(erwartet('geraet', 'Zufall'));
    expect(fehlerVon(() => bitsZuHex('2'))).toEqual(erwartet('geraet', 'Bits'));
    expect(fehlerVon(() => hexZuBits('g', 4))).toEqual(erwartet('geraet', 'Bits: Form'));
    expect(fehlerVon(() => hexZuBits('f', 1))).toEqual(erwartet('geraet', 'Bits: Rest'));
    expect(fehlerVon(() => binden('2', 0))).toEqual(erwartet('geraet', 'Bindung'));
    expect(fehlerVon(() => binden(V.y, 2))).toEqual(erwartet('geraet', 'Bindung'));
  });

  test('Basen: fremder Schluessel pruefung; Zufall, Nummer und Basen geraet; Form des Schluessels ohne Art', () => {
    const pub = V.abschnitte[0].validator_pub ?? pubVon(V.abschnitte[0].validator_schluessel_nur_test);
    const basen = '0'.repeat(abschnitte[0].bis - abschnitte[0].von);
    expect(fehlerVon(() => basenVerschluesseln(pubVon(schl), validatoren, V.n, 1, V.inhaberin, basen, zufall))).toEqual(erwartet('pruefung', 'Validator: Schluessel gehoert nicht zur Adresse'));
    expect(fehlerVon(() => basenVerschluesseln(pub, validatoren, V.n, 1, V.inhaberin, basen, nullen))).toEqual(erwartet('geraet', 'Zufall'));
    // Nummer und Basen berechnet die Inhaberin im Geraet.
    expect(fehlerVon(() => basenVerschluesseln(pub, validatoren, V.n, 0, V.inhaberin, basen, zufall))).toEqual(erwartet('geraet', `Nummer 0 bei ${validatoren.length} Validatoren`));
    expect(fehlerVon(() => basenVerschluesseln(pub, validatoren, V.n, 1, V.inhaberin, basen + '0', zufall))).toEqual(erwartet('geraet', `Basen: ${basen.length} Bits verlangt, nur 0 und 1`));
    expect(fehlerVon(() => basenVerschluesseln(pub, validatoren, V.n, 1, V.inhaberin, '2'.repeat(basen.length), zufall))).toEqual(erwartet('geraet', `Basen: ${basen.length} Bits verlangt, nur 0 und 1`));
    // Die Form des Schluessels haengt von seiner Herkunft ab: die Art nennt der Aufrufer (mitArt).
    expect(fehlerVon(() => basenVerschluesseln('04zz', validatoren, V.n, 1, V.inhaberin, basen, zufall))).toEqual(erwartet(undefined, 'Validator: Form'));
    expect(basenVerschluesseln(pub, validatoren, V.n, 1, V.inhaberin, basen, zufall)).toMatch(/^04[0-9a-f]+$/);
  });
});
