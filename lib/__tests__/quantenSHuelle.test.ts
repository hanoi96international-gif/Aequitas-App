// Hülle der Nachrichten über den Briefkasten (lib/quantenSHuelle.ts):
// unterschreiben, dann verschlüsseln; öffnen prüft alles; Zusammensetzer
// begrenzt und gegen Wiederholung.
import { ethers } from 'ethers';
import { INHALT_MAX, ZEIT_SPIEL } from '../briefkasten';
import * as quantenSModul from '../quantenS';
import { QuantenSFehler, adresseVon, eciesVerschluesseln, pubVon, unterschreiben } from '../quantenS';
import {
  ALTER_MAX,
  GESEHEN_MAX,
  OFFEN_BYTES_MAX,
  OFFEN_MAX,
  TEILE_MAX,
  TEIL_NUTZLAST,
  Zusammensetzer,
  einpacken,
  huelleNachricht,
  oeffnen,
  type Teil,
} from '../quantenSHuelle';

const A = '71'.repeat(32); // Absenderin
const B = '72'.repeat(32); // Empfängerin
const C = '73'.repeat(32); // Dritte
const an = (k: string) => ({ adresse: adresseVon(k), pub: pubVon(k) });
const JETZT = 1_795_400_000;

/** Fester Zufall für Tests (nie im Betrieb). */
function festerZufall(saat: string) {
  let n = 0;
  return (len: number) => {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i += 32) {
      const h = ethers.getBytes(ethers.sha256(ethers.toUtf8Bytes(`${saat}|${n++}`)));
      out.set(h.slice(0, Math.min(32, len - i)), i);
    }
    return out;
  };
}

function nutzlast(n: number, saat = 'n'): Uint8Array {
  return festerZufall(saat)(n);
}

const sha = (b: Uint8Array) => ethers.sha256(b).slice(2);

/** Eine Hülle von Hand bauen (für Fälschungen): Felder überschreibbar, Unterschrift von schl. */
function handHuelle(schl: string, empfPub: string, x: Record<string, unknown> = {}, ohneSig = false) {
  const stueck = nutzlast(100);
  const h: Record<string, unknown> = {
    v: 1, art: 'antwort', von: adresseVon(A), an: adresseVon(B), id: 'ab'.repeat(16), zeit: JETZT,
    teil: 0, teile: 1, gesamt: sha(stueck), nutzlast: ethers.hexlify(stueck).slice(2), ...x,
  };
  if (!ohneSig) {
    h.sig = unterschreiben(schl, huelleNachricht(h.art as 'antwort', h.von as string, h.an as string, h.id as string, h.zeit as number,
      h.teil as number, h.teile as number, h.gesamt as string, sha(ethers.getBytes('0x' + h.nutzlast))));
  }
  return eciesVerschluesseln(empfPub, ethers.toUtf8Bytes(JSON.stringify(h)), festerZufall('hand'));
}

describe('einpacken und öffnen', () => {
  it('bringt eine kleine Nachricht in einem Brief an', () => {
    const n = nutzlast(500);
    const briefe = einpacken(A, an(B), 'antwort', n, JETZT, festerZufall('a'));
    expect(briefe).toHaveLength(1);
    const t = oeffnen(B, briefe[0], JETZT + 10);
    expect(t.von).toBe(adresseVon(A));
    expect(t.pub).toBe(pubVon(A));
    const z = new Zusammensetzer();
    const m = z.hinzu(t, JETZT + 10);
    expect(m && ethers.hexlify(m.nutzlast)).toBe(ethers.hexlify(n));
    expect(m?.art).toBe('antwort');
  });

  it('zerlegt große Nachrichten und setzt sie in jeder Reihenfolge zusammen', () => {
    const n = nutzlast(2 * TEIL_NUTZLAST + 123);
    const briefe = einpacken(A, an(B), 'buendel', n, JETZT, festerZufall('b'));
    expect(briefe).toHaveLength(3);
    const z = new Zusammensetzer();
    expect(z.hinzu(oeffnen(B, briefe[2], JETZT), JETZT)).toBeNull();
    expect(z.hinzu(oeffnen(B, briefe[0], JETZT), JETZT)).toBeNull();
    const m = z.hinzu(oeffnen(B, briefe[1], JETZT), JETZT);
    expect(m && ethers.hexlify(m.nutzlast)).toBe(ethers.hexlify(n));
    expect(z.stand()).toEqual({ offen: 0, bytes: 0, gesehen: 1 });
  });

  it('ein voller Teil passt in einen Brief', () => {
    const briefe = einpacken(A, an(B), 'auftrag', nutzlast(TEIL_NUTZLAST), JETZT, festerZufall('c'));
    expect(briefe[0].length / 2).toBeLessThanOrEqual(INHALT_MAX);
  });

  // Eine Vorlage (Bezahlen) passt in einen Brief. Mehrteilig hielte eine unfertige das Quittieren auf.
  it('eine Vorlage hat genau einen Teil: beim Einpacken und beim Öffnen', () => {
    const [ganz] = einpacken(A, an(B), 'vorlage', nutzlast(TEIL_NUTZLAST), JETZT, festerZufall('v'));
    expect(oeffnen(B, ganz, JETZT)).toMatchObject({ art: 'vorlage', teile: 1 });
    expect(() => einpacken(A, an(B), 'vorlage', nutzlast(TEIL_NUTZLAST + 1), JETZT, festerZufall('v'))).toThrow('höchstens');
    expect(() => oeffnen(B, handHuelle(A, pubVon(B), { art: 'vorlage', teile: 2, nutzlast: 'ab'.repeat(TEIL_NUTZLAST) }), JETZT)).toThrow('Hülle: Teil');
  });

  it('packt nicht ein: leer, zu groß, unbekannte Art, falscher Schlüssel des Empfängers', () => {
    expect(() => einpacken(A, an(B), 'antwort', new Uint8Array(0), JETZT, festerZufall('d'))).toThrow('leer');
    expect(() => einpacken(A, an(B), 'antwort', new Uint8Array(TEILE_MAX * TEIL_NUTZLAST + 1), JETZT, festerZufall('d'))).toThrow('höchstens');
    expect(() => einpacken(A, an(B), 'x' as 'antwort', nutzlast(1), JETZT, festerZufall('d'))).toThrow('Art');
    expect(() => einpacken(A, { adresse: adresseVon(B), pub: pubVon(C) }, 'antwort', nutzlast(1), JETZT, festerZufall('d'))).toThrow('Adresse');
  });
});

describe('öffnen weist ab', () => {
  const zuB = pubVon(B);

  it('was an jemand anderen ging (nicht entschlüsselbar)', () => {
    const [brief] = einpacken(A, an(C), 'antwort', nutzlast(10), JETZT, festerZufall('e'));
    expect(() => oeffnen(B, brief, JETZT)).toThrow();
  });

  it('weitergereicht: C packt eine Hülle an C für B neu ein', () => {
    // Die Unterschrift von A nennt C als Empfänger; B erkennt das.
    expect(() => oeffnen(B, handHuelle(A, zuB, { an: adresseVon(C) }), JETZT)).toThrow('nicht an mich');
  });

  it.each([
    ['fremde Unterschrift (C gibt sich als A aus)', () => handHuelle(C, zuB), 'Unterschrift'],
    ['Nutzlast nach der Unterschrift verändert', () => handHuelleMitTausch(nutzlast(100, 'anders')), 'Unterschrift'],
    ['unbekannte Art', () => handHuelle(A, zuB, { art: 'geld' }), 'Art'],
    ['Version 2', () => handHuelle(A, zuB, { v: 2 }), 'Version'],
    ['fremdes Feld', () => handHuelle(A, zuB, { extra: 1 }), 'Felder'],
    ['Zeit zu alt', () => handHuelle(A, zuB, { zeit: JETZT - ALTER_MAX - 1 }), 'Zeit'],
    ['Zeit in der Zukunft', () => handHuelle(A, zuB, { zeit: JETZT + 301 }), 'Zeit'],
    ['Teil hinter der Teilezahl', () => handHuelle(A, zuB, { teil: 1, teile: 1 }), 'Teil'],
    ['zu viele Teile (voller Teil, sonst alles gültig)', () => handHuelle(A, zuB, { teile: TEILE_MAX + 1, nutzlast: 'ab'.repeat(TEIL_NUTZLAST) }), 'Teil'],
    ['genau TEILE_MAX Teile gehen bis zur Unterschrift', () => handHuelle(C, zuB, { teile: TEILE_MAX, nutzlast: 'ab'.repeat(TEIL_NUTZLAST) }), 'Unterschrift'],
    ['kurzer Teil vor dem letzten', () => handHuelle(A, zuB, { teil: 0, teile: 2 }), 'Teilgröße'],
    ['Nutzlast groß geschrieben', () => handHuelle(A, zuB, { nutzlast: 'AB' }), 'Nutzlast'],
    ['id zu kurz', () => handHuelle(A, zuB, { id: 'ab' }), 'id'],
    ['ohne Unterschrift', () => handHuelle(A, zuB, {}, true), 'Felder'],
  ])('%s', (_n, bau, grund) => {
    expect(() => oeffnen(B, bau(), JETZT)).toThrow(grund);
  });

  it('kein Hex oder zu groß', () => {
    expect(() => oeffnen(B, 'zz', JETZT)).toThrow('Form');
    expect(() => oeffnen(B, 'ab'.repeat(INHALT_MAX + 1), JETZT)).toThrow('Form');
  });
});

/** Unterschrift über die alte Nutzlast, danach die Nutzlast getauscht. */
function handHuelleMitTausch(neu: Uint8Array) {
  const alt = nutzlast(100);
  const h = {
    v: 1, art: 'antwort', von: adresseVon(A), an: adresseVon(B), id: 'cd'.repeat(16), zeit: JETZT, teil: 0, teile: 1,
    gesamt: sha(alt), nutzlast: ethers.hexlify(neu).slice(2),
    sig: unterschreiben(A, huelleNachricht('antwort', adresseVon(A), adresseVon(B), 'cd'.repeat(16), JETZT, 0, 1, sha(alt), sha(alt))),
  };
  return eciesVerschluesseln(pubVon(B), ethers.toUtf8Bytes(JSON.stringify(h)), festerZufall('tausch'));
}

describe('Zusammensetzer', () => {
  const teil = (x: Partial<Teil> = {}): Teil => {
    const stueck = x.stueck ?? new Uint8Array([1, 2, 3]);
    return { art: 'antwort', von: adresseVon(A), pub: pubVon(A), id: 'ef'.repeat(16), zeit: JETZT, teil: 0, teile: 1, gesamt: sha(stueck), stueck, ...x };
  };

  it('weist eine Wiederholung ab, auch nach einem Neustart', () => {
    const z = new Zusammensetzer();
    expect(z.hinzu(teil(), JETZT)).not.toBeNull();
    expect(() => z.hinzu(teil(), JETZT)).toThrow('schon erhalten');
    const neu = new Zusammensetzer(z.gesehenListe());
    expect(() => neu.hinzu(teil(), JETZT)).toThrow('schon erhalten');
  });

  it('vergisst erst nach ALTER_MAX (dann weist oeffnen ab)', () => {
    const z = new Zusammensetzer();
    z.hinzu(teil(), JETZT);
    z.aufraeumen(JETZT + ALTER_MAX);
    expect(z.stand().gesehen).toBe(1);
    z.aufraeumen(JETZT + ALTER_MAX + 1);
    expect(z.stand().gesehen).toBe(0);
  });

  it('dieselbe Kennung eines anderen Absenders ist eine andere Nachricht', () => {
    const z = new Zusammensetzer();
    z.hinzu(teil(), JETZT);
    expect(z.hinzu(teil({ von: adresseVon(C) }), JETZT)).not.toBeNull();
  });

  it('weist doppelte und widersprüchliche Teile ab', () => {
    const z = new Zusammensetzer();
    const g = '11'.repeat(32);
    expect(z.hinzu(teil({ teile: 2, gesamt: g }), JETZT)).toBeNull();
    expect(() => z.hinzu(teil({ teile: 2, gesamt: g }), JETZT)).toThrow('doppelt');
    expect(() => z.hinzu(teil({ teil: 1, teile: 3, gesamt: g }), JETZT)).toThrow('passt nicht');
    expect(() => z.hinzu(teil({ teil: 1, teile: 2, gesamt: '22'.repeat(32) }), JETZT)).toThrow('passt nicht');
    expect(() => z.hinzu(teil({ teil: 1, teile: 2, gesamt: g, art: 'auftrag' }), JETZT)).toThrow('passt nicht');
  });

  it('prüft am Ende den Gesamt-Hash', () => {
    const z = new Zusammensetzer();
    expect(() => z.hinzu(teil({ gesamt: '33'.repeat(32) }), JETZT)).toThrow('Gesamt-Hash');
    expect(z.stand().offen).toBe(0);
  });

  it('begrenzt unfertige Nachrichten', () => {
    const z = new Zusammensetzer();
    for (let i = 0; i < OFFEN_MAX; i++) z.hinzu(teil({ id: i.toString(16).padStart(32, '0'), teile: 2 }), JETZT);
    expect(() => z.hinzu(teil({ id: 'ff'.repeat(16), teile: 2 }), JETZT)).toThrow('unfertige');
  });

  it('begrenzt die Byte in unfertigen Nachrichten', () => {
    const z = new Zusammensetzer();
    const gross = new Uint8Array(TEIL_NUTZLAST);
    let i = 0;
    expect(() => {
      // je Kennung nur TEILE_MAX - 1 Teile: keine Nachricht wird fertig.
      for (; i < OFFEN_BYTES_MAX / TEIL_NUTZLAST + 1; i++) {
        z.hinzu(teil({ teil: i % (TEILE_MAX - 1), teile: TEILE_MAX, stueck: gross, id: Math.floor(i / (TEILE_MAX - 1)).toString(16).padStart(32, '0'), gesamt: '44'.repeat(32) }), JETZT);
      }
    }).toThrow('Byte');
    expect(z.stand().bytes).toBeLessThanOrEqual(OFFEN_BYTES_MAX);
  });

  it('weist ab, wenn die Liste der erledigten Kennungen voll ist (nie vergessen)', () => {
    const voll: [string, number][] = Array.from({ length: GESEHEN_MAX }, (_, i) => [`${adresseVon(C)}|${i.toString(16).padStart(32, '0')}`, JETZT]);
    const z = new Zusammensetzer(voll);
    expect(() => z.hinzu(teil(), JETZT)).toThrow('erledigte');
    expect(z.stand().gesehen).toBe(GESEHEN_MAX);
  });

  it('liest keine kaputte gespeicherte Liste', () => {
    expect(() => new Zusammensetzer([['x', 1]])).toThrow('Form');
    expect(() => new Zusammensetzer(Array.from({ length: GESEHEN_MAX + 1 }, () => [`${adresseVon(C)}|${'00'.repeat(16)}`, 1] as [string, number]))).toThrow('zu lang');
    // Missbrauch: Die Liste kommt aus dem Speicher des Geraets und wird wie
    // eine Eingabe von aussen geprueft. Ein gueltiger Schluessel mit einem
    // dritten Teil, ein Eintrag ohne Zeit, keine Liste oder ein Eintrag, der
    // keine Liste ist: immer 'Form' (ein QuantenSFehler, kein TypeError).
    const k = `${adresseVon(C)}|${'00'.repeat(16)}`;
    expect(new Zusammensetzer([[k, 1]]).stand().gesehen).toBe(1);
    for (const kaputt of [[[k, 1, 2]], [[k]], [[k, 1], [k, 1, 'x']], null, 5, '', 'ab', {}, { length: 1 }, [null], [5], ['ab'], [{ 0: k, 1: 1, length: 2 }]]) {
      let fehlerArt = '';
      try {
        new Zusammensetzer(kaputt as unknown as [string, number][]);
      } catch (e) {
        fehlerArt = e instanceof QuantenSFehler ? e.message : `kein QuantenSFehler: ${String(e)}`;
      }
      expect([JSON.stringify(kaputt), fehlerArt]).toEqual([JSON.stringify(kaputt), 'gespeicherte Liste: Form']);
    }
  });
});

// ------------------------------------------------------------ Nr. 140 Teil 2d: Arten der Fehler der Hülle

describe('Nr. 140 Teil 2d: Arten der Fehler der Hülle', () => {
  function artVon(f: () => unknown): { art: string | undefined; meldung: string } {
    try {
      f();
    } catch (e) {
      if (!(e instanceof QuantenSFehler)) return { art: `kein QuantenSFehler: ${String(e)}`, meldung: '' };
      return { art: e.art, meldung: e.message };
    }
    return { art: 'kein Fehler', meldung: '' };
  }
  const zuB = pubVon(B);
  /** Ein Brief an B mit beliebigem Inhalt (für Hüllen, die kein Objekt sind). */
  const briefMit = (inhalt: Uint8Array) => eciesVerschluesseln(zuB, inhalt, festerZufall('roh'));
  const teilVon = (x: Partial<Teil> = {}): Teil => {
    const stueck = x.stueck ?? new Uint8Array([1, 2, 3]);
    return { art: 'antwort', von: adresseVon(A), pub: pubVon(A), id: 'ef'.repeat(16), zeit: JETZT, teil: 0, teile: 1, gesamt: sha(stueck), stueck, ...x };
  };

  test('einpacken: ein Argument außerhalb seines Bereichs ist eingabe, der Zufall des Geräts geraet', () => {
    const z = festerZufall('2d');
    expect(artVon(() => einpacken(A, an(B), 'antwort', new Uint8Array(0), JETZT, z))).toEqual({ art: 'eingabe', meldung: 'Nutzlast leer' });
    expect(artVon(() => einpacken(A, an(B), 'antwort', new Uint8Array(TEILE_MAX * TEIL_NUTZLAST + 1), JETZT, z))).toEqual({
      art: 'eingabe',
      meldung: `Nutzlast: höchstens ${TEILE_MAX * TEIL_NUTZLAST} Byte`,
    });
    expect(artVon(() => einpacken(A, an(B), 'geld' as 'antwort', nutzlast(1), JETZT, z))).toEqual({ art: 'eingabe', meldung: 'Art' });
    for (const zeit of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect([zeit, artVon(() => einpacken(A, an(B), 'antwort', nutzlast(1), zeit, z))]).toEqual([zeit, { art: 'eingabe', meldung: 'Zeit' }]);
    }
    // Missbrauch: ein Zufall, der zu wenige oder zu viele Byte gibt.
    for (const n of [0, 15, 17]) {
      expect([n, artVon(() => einpacken(A, an(B), 'antwort', nutzlast(1), JETZT, () => new Uint8Array(n)))]).toEqual([n, { art: 'geraet', meldung: 'Zufall' }]);
    }
  });

  test('einpacken: ein Brief über INHALT_MAX ist eingabe (TEIL_NUTZLAST ist so bemessen, dass das nicht vorkommt)', () => {
    const spion = jest.spyOn(quantenSModul, 'eciesVerschluesseln').mockReturnValue('ab'.repeat(INHALT_MAX + 1));
    try {
      expect(artVon(() => einpacken(A, an(B), 'antwort', nutzlast(1), JETZT, festerZufall('2d')))).toEqual({ art: 'eingabe', meldung: 'Brief zu groß' });
    } finally {
      spion.mockRestore();
    }
  });

  test('öffnen: ein Brief oder eine Hülle in falscher Form ist antwort', () => {
    // Gültiges Hex, aber kürzer als ein Chiffrat: der Formfehler kommt aus eciesOeffnen.
    expect(artVon(() => oeffnen(B, '04', JETZT))).toEqual({ art: 'antwort', meldung: 'Chiffrat: zu kurz' });
    for (const brief of ['zz', 'a', '', 'AB', 'ab'.repeat(INHALT_MAX + 1), 5, null]) {
      expect([brief, artVon(() => oeffnen(B, brief as string, JETZT))]).toEqual([brief, { art: 'antwort', meldung: 'Brief: Form' }]);
    }
    // Missbrauch: kein JSON, kein UTF-8 oder kein Objekt nach dem Entschlüsseln.
    expect(artVon(() => oeffnen(B, briefMit(ethers.toUtf8Bytes('kein json')), JETZT))).toEqual({ art: 'antwort', meldung: 'Hülle: kein JSON' });
    expect(artVon(() => oeffnen(B, briefMit(new Uint8Array([0xff, 0xfe])), JETZT))).toEqual({ art: 'antwort', meldung: 'Hülle: kein JSON' });
    for (const roh of ['null', '5', '"x"', '[]', 'true']) {
      expect([roh, artVon(() => oeffnen(B, briefMit(ethers.toUtf8Bytes(roh)), JETZT))]).toEqual([roh, { art: 'antwort', meldung: 'Hülle: Form' }]);
    }
    const faelle: [string, string, Record<string, unknown>, boolean?][] = [
      ['fremdes Feld', 'Hülle: Felder', { extra: 1 }],
      ['ohne Unterschrift', 'Hülle: Felder', {}, true],
      ['Version 2', 'Hülle: Version', { v: 2 }],
      ['unbekannte Art', 'Hülle: Art', { art: 'geld' }],
      ['von ist keine Adresse', 'Hülle: von', { von: 'xyz' }],
      ['id zu kurz', 'Hülle: id', { id: 'ab' }],
      ['Zeit als Text', 'Hülle: Zeit', { zeit: String(JETZT) }],
      ['Zeit 0', 'Hülle: Zeit', { zeit: 0 }],
      ['Zeit negativ', 'Hülle: Zeit', { zeit: -1 }],
      ['Zeit keine ganze Zahl', 'Hülle: Zeit', { zeit: JETZT + 0.5 }],
      ['Teil hinter der Teilezahl', 'Hülle: Teil', { teil: 1, teile: 1 }],
      ['Teilezahl 0', 'Hülle: Teil', { teil: 0, teile: 0 }],
      ['zu viele Teile', 'Hülle: Teil', { teile: TEILE_MAX + 1, nutzlast: 'ab'.repeat(TEIL_NUTZLAST) }],
      ['gesamt groß geschrieben', 'Hülle: gesamt', { gesamt: 'AB'.repeat(32) }],
      ['Nutzlast groß geschrieben', 'Hülle: Nutzlast', { nutzlast: 'AB' }],
      ['Nutzlast größer als ein Teil', 'Hülle: Nutzlast', { nutzlast: 'ab'.repeat(TEIL_NUTZLAST + 1) }],
      ['kurzer Teil vor dem letzten', 'Hülle: Teilgröße', { teil: 0, teile: 2 }],
      ['Unterschrift in falscher Form', 'Hülle: sig', { sig: '0x12' }, true],
    ];
    for (const [name, meldung, x, ohneSig] of faelle) {
      expect([name, artVon(() => oeffnen(B, handHuelle(A, zuB, x, ohneSig), JETZT))]).toEqual([name, { art: 'antwort', meldung }]);
    }
  });

  test('öffnen: eine Hülle, die nicht passt, ist pruefung', () => {
    const faelle: [string, string, () => string][] = [
      ['an C statt an B', 'Hülle: nicht an mich', () => handHuelle(A, zuB, { an: adresseVon(C) })],
      ['älter als ALTER_MAX', 'Hülle: Zeit außerhalb des Fensters', () => handHuelle(A, zuB, { zeit: JETZT - ALTER_MAX - 1 })],
      ['weiter als ZEIT_SPIEL in der Zukunft', 'Hülle: Zeit außerhalb des Fensters', () => handHuelle(A, zuB, { zeit: JETZT + ZEIT_SPIEL + 1 })],
      ['C gibt sich als A aus', 'Hülle: Unterschrift passt nicht zum Absender', () => handHuelle(C, zuB)],
      ['Nutzlast nach der Unterschrift getauscht', 'Hülle: Unterschrift passt nicht zum Absender', () => handHuelleMitTausch(nutzlast(100, 'anders'))],
    ];
    for (const [name, meldung, bau] of faelle) {
      expect([name, artVon(() => oeffnen(B, bau(), JETZT))]).toEqual([name, { art: 'pruefung', meldung }]);
    }
    // Die Ränder des Fensters gelten noch.
    expect(oeffnen(B, handHuelle(A, zuB, { zeit: JETZT - ALTER_MAX }), JETZT).zeit).toBe(JETZT - ALTER_MAX);
    expect(oeffnen(B, handHuelle(A, zuB, { zeit: JETZT + ZEIT_SPIEL }), JETZT).zeit).toBe(JETZT + ZEIT_SPIEL);
  });

  test('öffnen: ein Schlüssel, der nicht zum Absender passt, ist pruefung', () => {
    // unterschriftVon stellt den Schlüssel aus der Unterschrift einmal her;
    // oeffnen danach noch einmal für die Antwort. Liefert die zweite
    // Wiederherstellung den Schlüssel von C, weist oeffnen den Brief ab.
    const brief = handHuelle(A, zuB);
    const echt = ethers.SigningKey.recoverPublicKey;
    let n = 0;
    const spion = jest
      .spyOn(ethers.SigningKey, 'recoverPublicKey')
      .mockImplementation((d, s) => (n++ === 0 ? echt.call(ethers.SigningKey, d, s) : '0x' + pubVon(C)));
    try {
      expect(artVon(() => oeffnen(B, brief, JETZT))).toEqual({ art: 'pruefung', meldung: 'Hülle: Schlüssel des Absenders' });
      expect(n).toBe(2);
    } finally {
      spion.mockRestore();
    }
    expect(oeffnen(B, brief, JETZT).pub).toBe(pubVon(A));
  });

  test('Zusammensetzer: eine beschädigte gespeicherte Liste ist geraet', () => {
    const k = `${adresseVon(C)}|${'00'.repeat(16)}`;
    for (const kaputt of [null, 5, '', {}, { length: 1 }, [null], [['x', 1]], [[1, 2]], [[k]], [[k, 1, 2]], [[k, -1]], [[k, 1.5]], [[k, '1']]]) {
      const erg = artVon(() => new Zusammensetzer(kaputt as unknown as [string, number][]));
      expect([JSON.stringify(kaputt), erg]).toEqual([JSON.stringify(kaputt), { art: 'geraet', meldung: 'gespeicherte Liste: Form' }]);
    }
    const lang = Array.from({ length: GESEHEN_MAX + 1 }, () => [k, 1] as [string, number]);
    expect(artVon(() => new Zusammensetzer(lang))).toEqual({ art: 'geraet', meldung: 'gespeicherte Liste zu lang' });
  });

  test('Zusammensetzer: Wiederholung, Widerspruch und Gesamt-Hash sind pruefung', () => {
    const z = new Zusammensetzer();
    expect(z.hinzu(teilVon(), JETZT)).not.toBeNull();
    expect(artVon(() => z.hinzu(teilVon(), JETZT))).toEqual({ art: 'pruefung', meldung: 'Hülle: schon erhalten' });
    // auch nach einem Neustart mit der gespeicherten Liste
    expect(artVon(() => new Zusammensetzer(z.gesehenListe()).hinzu(teilVon(), JETZT))).toEqual({ art: 'pruefung', meldung: 'Hülle: schon erhalten' });
    const g = '11'.repeat(32);
    const w = new Zusammensetzer();
    expect(w.hinzu(teilVon({ teile: 2, gesamt: g }), JETZT)).toBeNull();
    expect(artVon(() => w.hinzu(teilVon({ teile: 2, gesamt: g }), JETZT))).toEqual({ art: 'pruefung', meldung: 'Hülle: Teil doppelt' });
    const widerspruch: Partial<Teil>[] = [
      { teil: 1, teile: 3, gesamt: g },
      { teil: 1, teile: 2, gesamt: '22'.repeat(32) },
      { teil: 1, teile: 2, gesamt: g, art: 'auftrag' },
      { teil: 1, teile: 2, gesamt: g, zeit: JETZT + 1 },
    ];
    for (const x of widerspruch) {
      expect([x, artVon(() => w.hinzu(teilVon(x), JETZT))]).toEqual([x, { art: 'pruefung', meldung: 'Hülle: Teil passt nicht zu den anderen' }]);
    }
    expect(artVon(() => new Zusammensetzer().hinzu(teilVon({ gesamt: '33'.repeat(32) }), JETZT))).toEqual({ art: 'pruefung', meldung: 'Hülle: Gesamt-Hash passt nicht' });
  });

  test('Zusammensetzer: zu viele Briefe für eine Grenze sind antwort', () => {
    const u = new Zusammensetzer();
    for (let i = 0; i < OFFEN_MAX; i++) u.hinzu(teilVon({ id: i.toString(16).padStart(32, '0'), teile: 2 }), JETZT);
    expect(artVon(() => u.hinzu(teilVon({ id: 'ff'.repeat(16), teile: 2 }), JETZT))).toEqual({ art: 'antwort', meldung: 'zu viele unfertige Nachrichten' });
    const c = adresseVon(C);
    const voll = Array.from({ length: GESEHEN_MAX }, (_, i) => [`${c}|${i.toString(16).padStart(32, '0')}`, JETZT] as [string, number]);
    expect(artVon(() => new Zusammensetzer(voll).hinzu(teilVon(), JETZT))).toEqual({ art: 'antwort', meldung: 'zu viele erledigte Nachrichten' });
    const b = new Zusammensetzer();
    const gross = new Uint8Array(TEIL_NUTZLAST);
    let erg = artVon(() => null);
    // je Kennung nur TEILE_MAX - 1 Teile: keine Nachricht wird fertig.
    for (let i = 0; i <= OFFEN_BYTES_MAX / TEIL_NUTZLAST && erg.art === 'kein Fehler'; i++) {
      const t = teilVon({ teil: i % (TEILE_MAX - 1), teile: TEILE_MAX, stueck: gross, id: Math.floor(i / (TEILE_MAX - 1)).toString(16).padStart(32, '0'), gesamt: '44'.repeat(32) });
      erg = artVon(() => b.hinzu(t, JETZT));
    }
    expect(erg).toEqual({ art: 'antwort', meldung: 'zu viele Byte in unfertigen Nachrichten' });
  });
});
