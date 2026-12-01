/**
 * lib/mitbestimmung.ts: Nachrichten Byte fuer Byte wie die Kette
 * (mitbestimmung.go), Text wie normText, und die Missbrauchsfaelle: fremde
 * Unterschrift, Wahl ausserhalb der Spanne, kaputte Antworten des Knotens.
 * Die Pruefvektoren stammen aus dem Go-Code (01.12.2026).
 */
import { ethers } from 'ethers';
import {
  abstimmen, anteile, frageFormGueltig, frageID, frageLesen, frageStellen, frageStellenNachricht,
  frageUnterstuetzenNachricht, istAktiv, normFrageText, standLesen, stimmeNachricht, stimmenLesen,
  textHash, unterstuetzen, wahlGueltig, type Frage,
} from '../mitbestimmung';
import type { AequitasSigner } from '../signer';

const VON = '0x00000000000000000000000000000000000000a1';
const TITEL = 'Haltegebühr senken?';
const TEXT = 'Von 0,5 auf 0,4 % – im Monat. 😀';

function unterzeichner(w = ethers.Wallet.createRandom()): AequitasSigner & { w: ethers.HDNodeWallet | ethers.Wallet } {
  return {
    w,
    address: w.address,
    kind: 'local',
    signMessage: (m: string) => w.signMessage(m),
    signTypedData: async () => { throw new Error('nicht gebraucht'); },
    sendTransaction: async () => { throw new Error('nicht gebraucht'); },
  };
}

describe('Pruefvektoren aus der Kette', () => {
  it('Text-Hash und Fragen-ID wie mitbestimmung.go', () => {
    expect(textHash(TEXT)).toBe('3ac224d3ef40f540340fd1f76e00f765463e3faa94abad57532b12992b78e7c4');
    expect(frageID(VON, TITEL, TEXT, 'zahl', 0, 100, 14, 1800000000)).toBe('81731c03ef5f53a4b14e93a279c9be6b');
  });

  it('Nachrichten Zeichen fuer Zeichen', () => {
    expect(frageStellenNachricht(VON, 'T', '', 'janein', 0, 0, 7, 5)).toBe(
      'Aequitas: Frage stellen\nVon: ' + VON + '\nTitel: T\nText-Hash: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\nArt: janein\nSpanne: 0-0\nTage: 7\nZeit: 5',
    );
    expect(frageUnterstuetzenNachricht('ab'.repeat(16), VON, 9)).toBe(
      `Aequitas: Frage unterstuetzen\nFrage: ${'ab'.repeat(16)}\nMensch: ${VON}\nZeit: 9`,
    );
    expect(stimmeNachricht('ab'.repeat(16), VON, 'ja', 9)).toBe(
      `Aequitas: Stimme (oeffentlich)\nFrage: ${'ab'.repeat(16)}\nMensch: ${VON}\nWahl: ja\nZeit: 9`,
    );
  });

  it('normText wie Go: Steuerzeichen und | werden Leerzeichen, Go-Leerraum an den Enden weg, BOM bleibt', () => {
    expect(normFrageText('  \tA|b\x7fc\u0085 ', 120)).toBe('A b c');
    expect(normFrageText('﻿X ', 120)).toBe('﻿X');
    expect(normFrageText('äöü😀xyz', 4)).toBe('äöü😀');
    // Go liefert nach dem Kuerzen "ab " -- die Kette verlangt aber
    // text == normText(text); die App geht bis zum Fixpunkt.
    expect(normFrageText('ab   cd', 3)).toBe('ab');
    expect(normFrageText('x\ud800y', 10)).toBe('x�y');
    for (const s of ['ab   cd', '  a  ', 'z'.repeat(130), 'äöü😀xyz']) {
      const n = normFrageText(s, 120);
      expect(normFrageText(n, 120)).toBe(n);
    }
  });
});

describe('Pruefungen wie die Kette', () => {
  it('Form der Frage', () => {
    expect(frageFormGueltig('janein', 0, 0, 7)).toBe(true);
    expect(frageFormGueltig('janein', 0, 1, 7)).toBe(false);
    expect(frageFormGueltig('zahl', 5, 5, 7)).toBe(false);
    expect(frageFormGueltig('zahl', 0, 1_000_001, 7)).toBe(false);
    expect(frageFormGueltig('zahl', 0, 10, 6)).toBe(false);
    expect(frageFormGueltig('zahl', 0, 10, 31)).toBe(false);
    expect(frageFormGueltig('wahl', 0, 0, 7)).toBe(false);
    expect(frageFormGueltig('zahl', 0, NaN, 7)).toBe(false);
  });

  it('Wahl nur in der Spanne und in der Schreibweise der Kette', () => {
    expect(wahlGueltig('janein', 'ja', 0, 0)).toBe(true);
    expect(wahlGueltig('janein', 'vielleicht', 0, 0)).toBe(false);
    expect(wahlGueltig('janein', '5', 0, 0)).toBe(false);
    expect(wahlGueltig('zahl', '5', 0, 10)).toBe(true);
    expect(wahlGueltig('zahl', 'enthaltung', 0, 10)).toBe(true);
    for (const w of ['11', '007', '+5', '1e1', ' 5', '-0', '5.0', 'ja', 'NaN']) {
      expect(wahlGueltig('zahl', w, 0, 10)).toBe(false);
    }
  });
});

describe('Auftraege', () => {
  it('Frage stellen: normalisiert, unterschreibt genau das Gesendete, Unterschrift passt', async () => {
    const s = unterzeichner();
    const gesendet: any[] = [];
    const senden = async (pfad: string, k: Record<string, unknown>) => {
      gesendet.push({ pfad, k });
      return { ok: true, id: 'cd'.repeat(16) };
    };
    const e = await frageStellen(s, { titel: '  Mehr\nKnoten?  ', text: 'a|b', art: 'janein', min: 7, max: 9, tage: 14 }, senden, 1_900_000_000);
    expect(e).toEqual({ ok: true, id: 'cd'.repeat(16) });
    const { pfad, k } = gesendet[0];
    expect(pfad).toBe('/mitbestimmung/frage');
    expect(k).toMatchObject({ wallet: s.address.toLowerCase(), titel: 'Mehr Knoten?', text: 'a b', art: 'janein', min: 0, max: 0, tage: 14, zeit: 1_900_000_000 });
    const msg = frageStellenNachricht(k.wallet, k.titel, k.text, 'janein', 0, 0, 14, 1_900_000_000);
    expect(ethers.verifyMessage(msg, k.sig).toLowerCase()).toBe(s.address.toLowerCase());
  });

  it('Missbrauch: Unterschrift eines fremden Schluessels wird nicht gesendet', async () => {
    const echt = unterzeichner();
    const fremd = ethers.Wallet.createRandom();
    const boese: AequitasSigner = { ...echt, signMessage: (m: string) => fremd.signMessage(m) };
    const senden = jest.fn();
    expect(await unterstuetzen(boese, 'ab'.repeat(16), senden)).toEqual({ ok: false, fehler: 'unterschrift' });
    expect(senden).not.toHaveBeenCalled();
  });

  it('Missbrauch: Wahl ausserhalb der Spanne oder kaputte ID -- nichts wird unterschrieben', async () => {
    const s = unterzeichner();
    const sign = jest.spyOn(s, 'signMessage');
    const senden = jest.fn();
    const f = { id: 'ab'.repeat(16), art: 'zahl', min: 0, max: 10 } as Frage;
    expect(await abstimmen(s, f, '11', senden)).toEqual({ ok: false, fehler: 'form' });
    expect(await abstimmen(s, { ...f, id: 'zz' }, '5', senden)).toEqual({ ok: false, fehler: 'form' });
    expect(await unterstuetzen(s, 'AB'.repeat(16), senden)).toEqual({ ok: false, fehler: 'form' });
    expect(await frageStellen(s, { titel: '   ', text: '', art: 'janein', min: 0, max: 0, tage: 7 }, senden)).toEqual({ ok: false, fehler: 'form' });
    expect(await frageStellen(s, { titel: 'T', text: '', art: 'zahl', min: 0, max: 10, tage: 31 }, senden)).toEqual({ ok: false, fehler: 'form' });
    expect(sign).not.toHaveBeenCalled();
    expect(senden).not.toHaveBeenCalled();
  });

  it('Stimme: unterschriebene Nachricht sagt "oeffentlich", Ablehnung der Kette kommt gekuerzt an', async () => {
    const s = unterzeichner();
    let msg = '';
    const orig = s.signMessage;
    s.signMessage = (m: string) => { msg = m; return orig(m); };
    const f = { id: 'ab'.repeat(16), art: 'janein', min: 0, max: 0 } as Frage;
    const e = await abstimmen(s, f, 'nein', async () => ({ error: 'rejected: mitbestimmung_status: ' + 'x'.repeat(500) }), 77);
    expect(msg).toContain('Stimme (oeffentlich)');
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.fehler.length).toBe(300);
    // {ok:true} ohne gueltige ID gilt nicht als Erfolg
    expect((await abstimmen(s, f, 'ja', async () => ({ ok: true, id: '<script>' }), 78)).ok).toBe(false);
  });
});

describe('Antworten des Knotens', () => {
  const gut = {
    id: 'ab'.repeat(16), von: VON, titel: 'T', text: 'x', art: 'janein', min: 0, max: 0, tage: 7, gestellt: 1, unterstuetzer: 3,
    beginn: 2, ende: 3, status: 'laufend', ergebnis: { ja: 2, nein: 1, enthaltung: 1, stimmen: 4 },
  };

  it('nur Fragen in Form', () => {
    expect(frageLesen(gut)?.ergebnis).toEqual({ ja: 2, nein: 1, enthaltung: 1, median: null, stimmen: 4 });
    for (const kaputt of [
      { ...gut, id: 'AB'.repeat(16) }, { ...gut, von: 'jemand' }, { ...gut, status: 'gewonnen' }, { ...gut, art: 'wahl' },
      { ...gut, tage: 99 }, { ...gut, titel: '' }, { ...gut, art: 'zahl', min: 5, max: 5 }, null, 'text',
    ]) {
      expect(frageLesen(kaputt)).toBeNull();
    }
  });

  it('schlafend (aktiv_ab = MaxInt64) ist nicht aktiv; hoechstens 100 Fragen je Seite', () => {
    const d = { aktiv_ab: 9223372036854775807, schwelle: 10, fragen: Array(150).fill(gut), gesamt: 150, seite: 0 };
    const s = standLesen(d)!;
    expect(s.aktivAb).toBe(0);
    expect(istAktiv(s, 2_000_000_000)).toBe(false);
    expect(s.fragen.length).toBe(100);
    expect(istAktiv(standLesen({ ...d, aktiv_ab: 1_800_000_000 }), 1_800_000_000)).toBe(true);
    expect(istAktiv(standLesen({ ...d, aktiv_ab: 1_800_000_001 }), 1_800_000_000)).toBe(false);
    expect(standLesen(null)).toBeNull();
  });

  it('Stimmen: nur gueltige Eintraege, hoechstens 100', () => {
    const st = [{ m: VON, w: 'ja', z: 5 }, { m: 'x', w: 'ja', z: 5 }, { m: VON, w: 'y'.repeat(21), z: 5 }, { m: VON, w: 'nein', z: 1.5 }];
    expect(stimmenLesen({ frage: { stimmen: st } })).toEqual([{ mensch: VON, wahl: 'ja', zeit: 5 }]);
    expect(stimmenLesen({ frage: { stimmen: Array(200).fill(st[0]) } }).length).toBe(100);
  });

  it('Anteile', () => {
    expect(anteile({ ja: 0, nein: 0, enthaltung: 0, median: null, stimmen: 0 })).toEqual({ ja: 0, nein: 0, enthaltung: 0 });
    expect(anteile({ ja: 1, nein: 1, enthaltung: 2, median: null, stimmen: 4 })).toEqual({ ja: 25, nein: 25, enthaltung: 50 });
  });
});
