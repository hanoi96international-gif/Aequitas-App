// Die App als Annahmestelle (lib/quantenSStelle.ts) gegen den Pruefvektor des
// Knotens (x/humanity/keeper/quanten_s_stelle_vektor_test.go): dieselbe
// Rechnung wie quantenSAnnahmeLauf, Zeichen fuer Zeichen, und der ganze Weg
// gegen eine Schein-Kette und einen Schein-Validator -- mit den Angriffen, die
// vor dem Anmelden abbrechen muessen.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { ethers } from 'ethers';
import vektor from './vektoren/quanten_s_stelle_vektor.json';
import { QuantenSFehler, type QuantenSArt, adresseVon, antwortNachricht, eciesOeffnen, eciesVerschluesseln, hashListe, pubVon, unterschreiben, vorlageText } from '../quantenS';
import type { Umgebung } from '../quantenSInhaberin';
import { drbg } from '../quantenSPraepTresor';
import {
  NACHWEIS,
  NACHWEIS_MAX,
  OeffnungFehltNoch,
  anmeldenNachricht,
  annahmeVorbereiten,
  annehmenAlsStelle,
  nachweisLaden,
  oeffnungLaden,
  oeffnungLesen,
  probeV2Pruefen,
  pruefsumme,
  sammelArt,
  stelleKennung,
  urteilLesen,
  vorlageLesen,
} from '../quantenSStelle';

const V = vektor as any;
const API = 'https://knoten.test/api';
const VAL_API = 'https://c1.test/api';
const VALIDATOREN = [{ adresse: V.validator, api: VAL_API }];
const N = 1104;
const SCHL = V.stelle_schluessel_nur_test;

interface Welt {
  u: Umgebung;
  kette: Record<string, any> | null;
  abschnitt: any;
  oeffnung: string;
  posts: { url: string; body: any }[];
  vorFinal: number;
  urteil: 'eingeloest' | 'abgewiesen' | 'frist';
  zeit: number;
  /** Was die Kette nach dem Ende zeigt (Stichtag des eindeutigen Urteils); null = Token weg. */
  ende: Record<string, any> | null;
}

function welt(): Welt {
  const w: Welt = {
    kette: JSON.parse(JSON.stringify(V.stand)),
    abschnitt: JSON.parse(JSON.stringify(V.abschnitt)),
    oeffnung: V.oeffnung,
    posts: [],
    vorFinal: 2,
    urteil: 'eingeloest',
    zeit: 0,
    ende: null,
    u: undefined as unknown as Umgebung,
  };
  let nachAnmeldung = 0;
  const antwort = (status: number, text: string) => ({ status, ok: status < 300, text: async () => text }) as any;
  const fetchFn = (async (url: string, init?: any) => {
    if (init?.method === 'POST') {
      w.posts.push({ url, body: JSON.parse(init.body) });
      w.kette = { ...w.kette!, anmeldung: { stelle: 1 } };
      return antwort(200, '{}');
    }
    if (url === `${API}/quanten-w/note?k=${V.k}`) {
      if (w.kette?.anmeldung && ++nachAnmeldung > 2) {
        // Die Kette urteilt: eingeloest = Token weg, abgewiesen = ein Fehlversuch mehr.
        if (w.urteil === 'eingeloest') w.kette = w.ende;
        else w.kette = { ...w.kette, anmeldung: undefined, fehl: w.urteil === 'abgewiesen' ? 1 : 0 };
      }
      return w.kette ? antwort(200, JSON.stringify(w.kette)) : antwort(404, '');
    }
    if (url === `${VAL_API}/quanten-w/validator/fuer-inhaberin?k=${V.k}`) return antwort(200, JSON.stringify(w.abschnitt));
    if (url === `${VAL_API}/quanten-w/validator/oeffnung?k=${V.k}&b=${V.b}`) {
      if (w.vorFinal-- > 0) return antwort(409, '{"error":"noch nicht final"}');
      return antwort(200, JSON.stringify({ oeffnung: w.oeffnung }));
    }
    return antwort(404, '');
  }) as unknown as typeof fetch;
  w.u = {
    fetchFn,
    speicher: { lesen: async () => null, schreiben: async () => {}, loeschen: async () => {} },
    zufall: () => {
      throw new Error('kein Zufall noetig');
    },
    apiBasis: API,
    warten: async (ms) => void (w.zeit += ms),
    jetzt: () => w.zeit,
  };
  return w;
}

const vorlageText_ = (v: any = V.vorlage) => JSON.stringify(v);

describe('Annahmestelle: Rechnung wie der Knoten', () => {
  const offen = oeffnungLesen(SCHL, V.oeffnung, V.k, V.b, 1, 0, N);

  it('Oeffnung lesen: Salz und Werte genau fuer diese Stelle', () => {
    expect(offen.salz).toBe(V.salze[0]);
    expect([...offen.werte.keys()].sort((a, b) => a - b)).toEqual(V.probe);
    expect(() => oeffnungLesen(SCHL, V.falsche_oeffnung, V.k, V.b, 1, 0, N)).toThrow('nicht fuer diesen Schluessel');
    expect(() => oeffnungLesen(SCHL, V.oeffnung, V.k, 0, 1, 0, N)).toThrow('passt nicht');
    expect(() => oeffnungLesen(SCHL, V.oeffnung, 'ab'.repeat(32), V.b, 1, 0, N)).toThrow('passt nicht');
  });

  it('jedes Blatt aus seinem Wert (Pruefsumme), Ladung gegen die Wurzel', () => {
    for (const [i, w] of offen.werte) expect(pruefsumme(V.k, i, w)).toBe(V.abschnitt.blaetter[i]);
    const geladen = oeffnungLaden(V.b, V.k, N, V.stand.wurzel, V.abschnitt.blaetter, offen.werte, 552);
    expect(geladen.size).toBe(552);
    // Vorab wie die Kette: Basis d XOR b XOR c.
    let treffer = 0, fehlerZahl = 0;
    for (const [i, [basis, wert]] of geladen) {
      if ((Number(V.stand.d[i]) ^ V.b ^ V.stand.c) === basis) {
        treffer++;
        if (Number(V.vorlage.x[i]) !== wert) fehlerZahl++;
      }
    }
    expect([treffer, fehlerZahl]).toEqual([V.treffer, V.fehler]);
  });

  it('Ladung weist ab: falscher Wert, andere Stelle, zu kleine Stichprobe, falsche Wurzel', () => {
    const [i0, w0] = [...offen.werte][0];
    const gefaelscht = new Map(offen.werte);
    gefaelscht.set(i0, w0 ^ 2n); // Wert gekippt
    expect(() => oeffnungLaden(V.b, V.k, N, V.stand.wurzel, V.abschnitt.blaetter, gefaelscht, 552)).toThrow('passt nicht zu ihrem Blatt');
    expect(() => oeffnungLaden(0, V.k, N, V.stand.wurzel, V.abschnitt.blaetter, offen.werte, 552)).toThrow('anderen Annahmestelle');
    expect(() => oeffnungLaden(V.b, V.k, N, V.stand.wurzel, V.abschnitt.blaetter, offen.werte, 553)).toThrow('zu klein');
    expect(() => oeffnungLaden(V.b, V.k, N, '00'.repeat(32), V.abschnitt.blaetter, offen.werte, 552)).toThrow('Wurzel');
  });

  it('Stichprobe und Salz ergeben die Bindung der Ausgabe; jede Aenderung nicht', () => {
    expect(probeV2Pruefen(V.k, V.b, N, 1, V.probe, V.salze)).toBe(V.stand.proben[V.b]);
    expect(probeV2Pruefen(V.k, V.b, N, 1, V.probe.slice(1), V.salze)).not.toBe(V.stand.proben[V.b]);
    expect(probeV2Pruefen(V.k, V.b, N, 1, V.probe, ['00'.repeat(32)])).not.toBe(V.stand.proben[V.b]);
    expect(() => probeV2Pruefen(V.k, V.b, N, 1, [...V.probe, V.probe[0]], V.salze)).toThrow('doppelt');
  });

  it('Anmeldung: dieselbe Nachricht und Unterschrift wie der Knoten', () => {
    const m = anmeldenNachricht(V.stelle, V.k, String(V.b), V.vorlage.x, V.probe, 0);
    expect(m).toBe(V.anmelden_nachricht);
    expect(unterschreiben(SCHL, m)).toBe(V.anmelden_sig);
    expect(stelleKennung(SCHL)).toBe(`${V.stelle}=${V.stelle_pub}`);
  });

  it('Vorlage lesen: genau k, b, x, vorlage', () => {
    expect(vorlageLesen(vorlageText_()).k).toBe(V.k);
    expect(() => vorlageLesen(JSON.stringify({ ...V.vorlage, blaetter: [] }))).toThrow('genau');
    expect(() => vorlageLesen(JSON.stringify({ ...V.vorlage, b: 2 }))).toThrow('Form');
    expect(() => vorlageLesen('kein json')).toThrow('kein JSON');
  });
});

describe('Annahmestelle: der ganze Weg', () => {
  it('ehrliche Vorlage: wartet auf die Finalitaet, meldet genau wie der Knoten an, eingeloest', async () => {
    const w = welt();
    const schritte: string[] = [];
    const erg = await annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN, (s) => schritte.push(s));
    expect(erg).toEqual({
      k: V.k, stelle_nummer: V.b, stelle: V.stelle, inhaberin: V.inhaberin, stichprobe: 552, treffer: V.treffer, fehler: V.fehler, vorab: 'besteht', urteil: 'eingeloest',
      wurzel: V.stand.wurzel, proben: V.stand.proben, nachweisGesichert: false, // ohne Ablage
    });
    expect(schritte).toEqual(['pruefen', 'blaetter', 'oeffnung', 'anmelden', 'urteil']);
    expect(w.posts).toHaveLength(1);
    expect(w.posts[0].url).toBe(`${API}/quanten-w/s_anmelden`);
    expect(w.posts[0].body).toEqual({
      wallet: V.stelle,
      zeit: 0,
      quanten_w: { k: V.k, b: String(V.b), x: V.vorlage.x, probe: V.probe, vorlage: V.vorlage.vorlage, salze: V.salze, wallet_sig: V.anmelden_sig },
    });
  });

  it('P5c: der Stoff fuer einen Nachweis liegt VOR dem Anmelden im Geraet; nach dem eigenen Einloesen ist er weg, solange der Token lebt bleibt er', async () => {
    for (const urteil of ['eingeloest', 'frist'] as const) {
      const w = welt();
      w.urteil = urteil;
      const daten = new Map<string, string>();
      w.u.ablage = { lesen: async (k) => daten.get(k) ?? null, schreiben: async (k, v) => void daten.set(k, v), loeschen: async (k) => void daten.delete(k) };
      w.u.zufall = drbg('33'.repeat(32));
      const echt = w.u.fetchFn;
      let beimAnmelden = false;
      w.u.fetchFn = (async (url: string, init?: any) => {
        if (init?.method === 'POST') beimAnmelden = daten.has(NACHWEIS + V.k);
        return echt(url, init);
      }) as typeof fetch;
      const erg = await annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN);
      expect(erg.nachweisGesichert).toBe(true);
      expect(beimAnmelden).toBe(true);
      if (urteil === 'eingeloest') {
        expect(daten.has(NACHWEIS + V.k)).toBe(false);
        continue;
      }
      // Der Token lebt (Frist): der Stoff bleibt und ist gegen Blaetter und Wurzel lesbar.
      const st = await nachweisLaden(w.u, SCHL, V.k);
      expect(st && [st.probe, st.salze, st.vorab, st.wurzel, st.x]).toEqual([V.probe, V.salze, 'besteht', V.stand.wurzel, V.vorlage.x]);
      expect(st!.werte.map((x, j) => pruefsumme(V.k, V.probe[j], x))).toEqual(V.probe.map((i: number) => V.abschnitt.blaetter[i]));
    }
  });

  it('BEFUND, wenn die Kette anders urteilt als die eigene Rechnung', async () => {
    const w = welt();
    w.urteil = 'abgewiesen';
    await expect(annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN)).rejects.toThrow('BEFUND');
  });

  // Vierte Spalte: die Art des Fehlers (Nr. 140 Teil 2e und 2f).
  const angriffe: [string, (w: Welt) => string | void, string, QuantenSArt][] = [
    ['Vorlage fuer die andere Stelle', () => vorlageText_({ ...V.vorlage, b: 0 }), 'nicht dieses Konto', 'pruefung'],
    ['von jemand anderem unterschrieben', () => vorlageText_({ ...V.vorlage, vorlage: unterschreiben('82'.repeat(32), vorlageText(V.k, V.b, V.vorlage.x)) }), 'nicht von der Inhaberin', 'pruefung'],
    ['x veraendert', () => vorlageText_({ ...V.vorlage, x: (V.vorlage.x[0] === '0' ? '1' : '0') + V.vorlage.x.slice(1) }), 'nicht von der Inhaberin', 'pruefung'],
    ['Token schon tot', (w) => void (w.kette!.tot = true), 'tot', 'kette'],
    // So steht ein beendeter Token wirklich auf der Kette (quantenWNoteAnsicht): nur k, tot, urteil.
    ['Vorlage nach dem Einloesen erneut (Doppelausgabe)', (w) => void (w.kette = { k: V.k, tot: true, urteil: 'eingeloest' }), 'bereits eingeloest', 'kette'],
    ['Vorlage nach Urteil tot erneut', (w) => void (w.kette = { k: V.k, tot: true, urteil: 'tot' }), 'Urteil der Kette', 'kette'],
    ['Vorlage nach dem Ende der Laufzeit', (w) => void (w.kette = { k: V.k, tot: true, urteil: 'abgelaufen' }), 'abgelaufen; der Wert ging', 'kette'],
    ['beendet ohne Urteil (vor dem Stichtag)', (w) => void (w.kette = { k: V.k, tot: true }), 'beendet', 'kette'],
    ['Token nicht auf der Kette', (w) => void (w.kette = null), 'nicht (mehr) auf der Kette', 'kette'],
    ['offene Anmeldung', (w) => void (w.kette!.anmeldung = { stelle: 0 }), 'offene Anmeldung', 'kette'],
    ['noch nicht gewaehlt', (w) => void (w.kette!.gewaehlt = false), 'Bindung und Wahl', 'kette'],
    ['alte Stichprobe (v1)', (w) => void (w.kette!.probe_art = 1), 'Stichprobe v2', 'kette'],
    ['zwei Fehlversuche (Urteil nicht eindeutig)', (w) => void (w.kette!.fehl = 2), 'Fehlversuche', 'kette'],
    // Die Fehler aus lib/quantenS.ts (hier abschnittPruefen und eciesOeffnen)
    // nennen ihre Art selbst (Nr. 140 Teil 2f): Unterschrift und MAC passen
    // nicht, also pruefung.
    ['Blatt vertauscht', (w) => void (w.abschnitt.blaetter[3] = w.abschnitt.blaetter[4]), 'Abschnitt', 'pruefung'],
    // Schon vor der Oeffnung (die eigene Meldung, nicht erst die der Ladung).
    ['Wurzel auf der Kette anders', (w) => void ((w.kette!.wurzel = '11'.repeat(32)), (w.vorFinal = 1e9)), 'ergeben nicht die Wurzel', 'pruefung'],
    ['Bindung der Stichprobe anders', (w) => void (w.kette!.proben = [w.kette!.proben[0], '22'.repeat(32)]), 'Bindung der Ausgabe', 'pruefung'],
    ['Oeffnung fuer einen anderen Schluessel', (w) => void (w.oeffnung = V.falsche_oeffnung), 'nicht fuer diesen Schluessel', 'pruefung'],
    ['Oeffnung kommt nie (nicht final)', (w) => void (w.vorFinal = 1e9), 'gibt sie nicht heraus', 'kette'],
  ];
  it('letzter Versuch mit eindeutigem Urteil der Kette: eingeloest bzw. tot', async () => {
    for (const urteil of ['eingeloest', 'tot'] as const) {
      const w = welt();
      w.kette!.fehl = 2;
      w.kette!.urteil_eindeutig = true;
      w.ende = { k: V.k, tot: true, urteil, ende: 123 };
      const erg = urteil === 'eingeloest' ? await annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN) : null;
      if (urteil === 'eingeloest') expect(erg!.urteil).toBe('eingeloest');
      else await expect(annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN)).rejects.toThrow('BEFUND'); // vorab besteht, Kette: tot
      expect(w.posts).toHaveLength(1);
    }
  });

  it('letzter Versuch, Kette nennt kein Urteil: kein behaupteter Erfolg', async () => {
    const w = welt();
    w.kette!.fehl = 2;
    w.kette!.urteil_eindeutig = true;
    w.ende = { k: V.k, tot: true };
    await expect(annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN)).rejects.toThrow('kein Urteil');
  });

  it.each(angriffe)('%s: abgewiesen, bevor angemeldet wird', async (_was, machen, meldung, art) => {
    const w = welt();
    const text = machen(w) ?? vorlageText_();
    const f = await annehmenAlsStelle(w.u, SCHL, text, VALIDATOREN).catch((e: unknown) => e);
    expect(f).toBeInstanceOf(QuantenSFehler);
    expect((f as QuantenSFehler).message).toContain(meldung);
    expect((f as QuantenSFehler).art).toBe(art);
    expect((f as QuantenSFehler).code).toBeUndefined();
    expect(w.posts).toHaveLength(0);
  });

  // Zwischen Pruefung und Anmeldung vergeht Zeit.
  const dazwischen: [string, (w: Welt) => void][] = [
    ['die andere Stelle hat angemeldet', (w) => void (w.kette!.anmeldung = { stelle: 0 })],
    ['ein Fehlversuch kam dazu', (w) => void (w.kette!.fehl = 1)],
    ['der Token ist weg', (w) => void (w.kette = null)],
  ];
  it.each(dazwischen)('Vorbereitet, dann %s: nichts wird angemeldet', async (_was, machen) => {
    const w = welt();
    const { erg, fehl, anmelden } = await annahmeVorbereiten(w.u, SCHL, vorlageText_(), VALIDATOREN);
    expect([erg.vorab, erg.urteil, fehl, w.posts.length]).toEqual(['besteht', undefined, 0, 0]);
    machen(w);
    await expect(anmelden()).rejects.toThrow('hat sich geaendert');
    expect(w.posts).toHaveLength(0);
  });

  it('wartenMs: Mit 0 wartet es nicht auf die Oeffnung und sagt, dass sie noch fehlt; ein groesserer Wert verlaengert die Frist nicht', async () => {
    const w = welt();
    w.vorFinal = 1e9;
    await expect(annahmeVorbereiten(w.u, SCHL, vorlageText_(), VALIDATOREN, undefined, 0)).rejects.toThrow(OeffnungFehltNoch);
    expect(w.zeit).toBe(0);
    await expect(annahmeVorbereiten(w.u, SCHL, vorlageText_(), VALIDATOREN)).rejects.toThrow(OeffnungFehltNoch);
    const frist = w.zeit;
    expect(frist).toBeGreaterThan(0);
    await expect(annahmeVorbereiten(w.u, SCHL, vorlageText_(), VALIDATOREN, undefined, 1e9)).rejects.toThrow(OeffnungFehltNoch);
    expect(w.zeit).toBe(2 * frist);
  });

  it('fremder Validator in der eigenen Liste: abgewiesen', async () => {
    const w = welt();
    await expect(annehmenAlsStelle(w.u, SCHL, vorlageText_(), [{ adresse: '0x' + '11'.repeat(20), api: VAL_API }])).rejects.toThrow();
    expect(w.posts).toHaveLength(0);
  });

  it('Groesse: Ein vorhandener Token mit mehr Stellen, als neue haben duerfen, scheitert nicht an der Groesse', async () => {
    for (const [n, grund] of [[16384, 'x hat nicht 16384 Bits'], [16386, 'die Kette nennt n = 16386']] as const) {
      const w = welt();
      w.kette!.n = n;
      await expect(annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN)).rejects.toThrow(grund);
    }
  });

  it('dieses Konto ist gar keine Stelle des Tokens', async () => {
    const w = welt();
    const fremd = new ethers.Wallet('0x' + '83'.repeat(32)).privateKey.slice(2);
    await expect(annehmenAlsStelle(w.u, fremd, vorlageText_(), VALIDATOREN)).rejects.toThrow('nicht dieses Konto');
    expect(w.posts).toHaveLength(0);
  });
});

describe('validatorKennung (C1 eintragen)', () => {
  const { validatorKennung } = require('../quantenSStelle');
  const v = new ethers.Wallet('0x' + '61'.repeat(32));
  const pub = v.signingKey.publicKey.slice(2);
  const mit = (antwort: any): Umgebung => ({
    fetchFn: (async () => ({ status: 200, ok: true, text: async () => JSON.stringify(antwort) })) as any,
    speicher: { lesen: async () => null, schreiben: async () => {}, loeschen: async () => {} },
    zufall: () => new Uint8Array(0),
    apiBasis: API,
    warten: async () => {},
    jetzt: () => 0,
  });
  it('liefert Stelle und Validator in der Form der Eingabefelder', async () => {
    const k = await validatorKennung(mit({ validator: v.address.toLowerCase(), schluessel: pub }));
    expect(k).toEqual({ stelle: `${v.address.toLowerCase()}=${pub}`, validator: `${v.address.toLowerCase()}=${API}` });
  });
  it('weist einen Schluessel ab, der nicht zur Adresse gehoert', async () => {
    const fremd = new ethers.Wallet('0x' + '62'.repeat(32)).signingKey.publicKey.slice(2);
    await expect(validatorKennung(mit({ validator: v.address.toLowerCase(), schluessel: fremd }))).rejects.toThrow('gehoert nicht');
    await expect(validatorKennung(mit({ validator: 'x', schluessel: pub }))).rejects.toThrow('Form');
  });
});

describe('stelleSchluesselHolen (Mein Konto eintragen)', () => {
  const { stelleSchluesselHolen } = require('../quantenSStelle');
  const umgebung = (zufall: Uint8Array[]) => {
    const speicher = new Map<string, string>();
    const u: Umgebung = {
      fetchFn: (async () => ({ status: 404, ok: false, text: async () => '' })) as any,
      speicher: { lesen: async (k) => speicher.get(k) ?? null, schreiben: async (k, v) => void speicher.set(k, v), loeschen: async (k) => void speicher.delete(k) },
      zufall: (n) => {
        const z = zufall.shift();
        if (!z || z.length !== n) throw new Error('Zufall');
        return z;
      },
      apiBasis: API,
      warten: async () => {},
      jetzt: () => 0,
    };
    return { u, speicher };
  };
  it('mit eigener Wallet: deren Schluessel, kein eigener angelegt', async () => {
    const { u, speicher } = umgebung([]);
    const s = await stelleSchluesselHolen(u, { vorhanden: async () => true, entsperren: async () => ({ privateKey: '0x' + 'AB'.repeat(32) }) });
    expect(s).toEqual({ schluessel: 'ab'.repeat(32), quelle: 'konto' });
    expect(speicher.size).toBe(0);
  });
  it('Wallet da, Entsperren abgebrochen: Fehler, KEIN Ausweichen auf einen anderen Schluessel', async () => {
    const { u, speicher } = umgebung([new Uint8Array(32).fill(7)]);
    await expect(stelleSchluesselHolen(u, { vorhanden: async () => true, entsperren: async () => { throw new Error('abgebrochen'); } })).rejects.toThrow('abgebrochen');
    expect(speicher.size).toBe(0);
  });
  it('ohne eigene Wallet: einmal ein eigener Schluessel des Geraets, danach derselbe', async () => {
    const { u, speicher } = umgebung([new Uint8Array(32).fill(0), new Uint8Array(32).fill(7)]); // 0 ist kein gueltiger Schluessel
    const ohne = { vorhanden: async () => false, entsperren: async () => { throw new Error('nie'); } };
    const a = await stelleSchluesselHolen(u, ohne);
    expect(a).toEqual({ schluessel: '07'.repeat(32), quelle: 'geraet' });
    expect([...speicher.values()]).toEqual(['07'.repeat(32)]);
    const b = await stelleSchluesselHolen(u, ohne); // kein Zufall mehr noetig
    expect(b).toEqual(a);
  });
  it('kaputter gespeicherter Schluessel: Fehler statt still neu', async () => {
    const { u, speicher } = umgebung([]);
    speicher.set('aequitas.quantenS.stelle.schluessel', 'kaputt');
    await expect(stelleSchluesselHolen(u, { vorhanden: async () => false, entsperren: async () => ({ privateKey: '' }) })).rejects.toThrow('unlesbar');
  });
});

describe('Urteil lesen (wie quantenSUrteilLesen im Knoten)', () => {
  it.each([
    [null, 0, false, 'eingeloest'],
    [{ tot: true }, 1, false, 'eingeloest'],
    [{ tot: true, urteil: 'eingeloest' }, 2, true, 'eingeloest'],
    [{ tot: true, urteil: 'tot' }, 2, true, 'tot'],
    [{ tot: true, urteil: 'tot' }, 0, false, 'tot'],
    [{ fehl: 1 }, 0, false, 'abgewiesen'],
    [{ fehl: 0 }, 0, false, 'frist'],
  ] as const)('%j fehl %d letzter %s -> %s', (nach, fehl, letzter, soll) => {
    expect(urteilLesen(nach as any, fehl, letzter)).toBe(soll);
  });
  it.each([
    [{ tot: true }, 2],
    [null, 2],
    [{ tot: true, urteil: 'echt' }, 2],
    [{ tot: true, urteil: 'abgelaufen' }, 0],
    [{ fehl: 5 }, 0],
  ] as const)('%j fehl %d: kein Urteil behauptet', (nach, fehl) => {
    expect(() => urteilLesen(nach as any, fehl, fehl + 1 >= 3)).toThrow();
  });
});

// Art, Code und Meldung des geworfenen Fehlers; ein fremder Fehler oder keiner
// faellt auf. Die Meldung legt fest, an welcher Pruefung der Fehler entstand
// (N1 der Pruefung von #223): zwei Pruefungen derselben Art unterscheiden sich
// nur in ihr.
type Ergebnis = { art: unknown; code: unknown; meldung: string };
const lesen = (e: unknown): Ergebnis =>
  e instanceof QuantenSFehler ? { art: e.art, code: e.code, meldung: e.message } : { art: 'kein QuantenSFehler', code: undefined, meldung: String(e) };
const keiner: Ergebnis = { art: 'kein Fehler', code: undefined, meldung: '' };
const artVon = (f: () => unknown): Ergebnis => {
  try {
    f();
  } catch (e) {
    return lesen(e);
  }
  return keiner;
};
const artVonAsync = (p: Promise<unknown>): Promise<Ergebnis> => p.then((): Ergebnis => keiner, lesen);
const erwartet = (art: QuantenSArt, meldung: string): Ergebnis => ({ art, code: undefined, meldung });

describe('Nr. 140 Teil 2e: die Fehler der Annahmestelle nennen ihre Art', () => {
  const { ausAnteilenZusammensetzen, stelleSchluesselHolen, validatorKennung } = require('../quantenSStelle');
  const umgebung = (antwort: { status: number; text: string }, mehr: Partial<Umgebung> = {}): Umgebung => ({
    fetchFn: (async () => ({ status: antwort.status, ok: antwort.status < 300, text: async () => antwort.text })) as any,
    speicher: { lesen: async () => null, schreiben: async () => {}, loeschen: async () => {} },
    zufall: () => new Uint8Array(0),
    apiBasis: API,
    warten: async () => {},
    jetzt: () => 0,
    ...mehr,
  });

  it('eingabe: Vorlage aus dem QR-Code, Wert, Stichprobe, doppelte Pakete, Adressen der Validatoren', async () => {
    expect(artVon(() => vorlageLesen('kein json'))).toEqual(erwartet('eingabe', 'Vorlage: kein JSON'));
    // Gueltiges JSON ueber der Grenze: ohne die Grenze kaeme eine andere Meldung (N1 der Pruefung von #223).
    expect(artVon(() => vorlageLesen(JSON.stringify({ ...V.vorlage, vorlage: 'a'.repeat(64 * 1024) })))).toEqual(erwartet('eingabe', 'Vorlage zu gross'));
    expect(artVon(() => vorlageLesen(JSON.stringify({ ...V.vorlage, b: 2 })))).toEqual(erwartet('eingabe', 'Vorlage: Form'));
    expect(artVon(() => vorlageLesen(JSON.stringify({ ...V.vorlage, validatoren: ['x'] })))).toEqual(erwartet('eingabe', 'Vorlage: Gelosten'));
    expect(artVon(() => pruefsumme(V.k, 0, 1n << 128n))).toEqual(erwartet('eingabe', 'Wert'));
    expect(artVon(() => probeV2Pruefen(V.k, V.b, N, 1, [...V.probe, V.probe[0]], V.salze))).toEqual(erwartet('eingabe', 'Stichprobe v2: Stelle doppelt oder ausserhalb'));
    const paket = { j: 1, stellen: [], salz: '', anteile: [] };
    expect(artVon(() => ausAnteilenZusammensetzen([paket, { ...paket }], 2, () => {}))).toEqual(erwartet('eingabe', 'Pakete: Validator 1 doppelt'));
    const w = welt();
    const doppelt = [...VALIDATOREN, ...VALIDATOREN];
    w.kette!.v = 2;
    expect(await artVonAsync(annehmenAlsStelle(w.u, SCHL, vorlageText_(), doppelt))).toEqual(erwartet('eingabe', 'Validatoren: Adresse'));
    expect(w.posts).toHaveLength(0);
  });

  it('netz: weniger Pakete als die Schwelle, kein Validator nennt die Blaetter', async () => {
    expect(artVon(() => ausAnteilenZusammensetzen([], 1, () => {}))).toEqual(erwartet('netz', 'Pakete: 0, verlangt 1'));
    const w = welt();
    const fetchFn = w.u.fetchFn;
    w.u.fetchFn = (async (url: string, init?: any) => {
      if (url.startsWith(VAL_API)) throw new TypeError('Network request failed');
      return fetchFn(url, init);
    }) as unknown as typeof fetch;
    expect(await artVonAsync(annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN))).toEqual(erwartet('netz', 'Validator 1: kein Abschnitt, und kein anderer nannte passende Blaetter (Validator 1: Netz oder Antwort nicht lesbar)'));
    expect(w.posts).toHaveLength(0);
  });

  it('pruefung: Ladung, Oeffnung fuer eine andere Stelle, BEFUND', async () => {
    const offen = oeffnungLesen(SCHL, V.oeffnung, V.k, V.b, 1, 0, N);
    const [i0, w0] = [...offen.werte][0];
    const gefaelscht = new Map(offen.werte);
    gefaelscht.set(i0, w0 ^ 2n);
    expect(artVon(() => oeffnungLaden(V.b, V.k, N, V.stand.wurzel, V.abschnitt.blaetter, gefaelscht, 552))).toEqual(erwartet('pruefung', 'Ladung: Stelle 0 passt nicht zu ihrem Blatt'));
    expect(artVon(() => oeffnungLaden(V.b, V.k, N, V.stand.wurzel, V.abschnitt.blaetter, offen.werte, 553))).toEqual(erwartet('pruefung', 'Ladung: Stichprobe zu klein (552 Stellen, verlangt 553)'));
    expect(artVon(() => oeffnungLaden(V.b, V.k, N, '00'.repeat(32), V.abschnitt.blaetter, offen.werte, 552))).toEqual(erwartet('pruefung', 'Ladung: Blaetter passen nicht zur Wurzel'));
    expect(artVon(() => oeffnungLesen(SCHL, V.oeffnung, V.k, 0, 1, 0, N))).toEqual(erwartet('pruefung', 'Oeffnung: passt nicht'));
    const w = welt();
    w.urteil = 'abgewiesen';
    expect(await artVonAsync(annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN))).toEqual(erwartet('pruefung', 'BEFUND: vorab besteht, die Kette urteilt abgewiesen'));
  });

  it('antwort und kette: das Urteil nach der Vorlage', () => {
    expect(artVon(() => urteilLesen({ tot: true, urteil: 'echt' } as any, 2, true))).toEqual(erwartet('antwort', 'Urteil der Kette unbekannt'));
    expect(artVon(() => urteilLesen({ tot: true, urteil: 'abgelaufen' } as any, 0, false))).toEqual(erwartet('kette', 'der Token ist abgelaufen, bevor ein Urteil feststand; der Wert ging an die Person zurueck, die ihn ausgegeben hat'));
    expect(artVon(() => urteilLesen({ fehl: 5 } as any, 0, false))).toEqual(erwartet('antwort', 'Stand nach der Vorlage unlesbar (fehl)'));
    expect(artVon(() => urteilLesen({ tot: true } as any, 2, true))).toEqual(erwartet('kette', 'der Token ist beendet, aber die Kette nennt kein Urteil (eingeloest, tot oder abgelaufen ist offen)'));
    expect(artVon(() => urteilLesen(null, 2, true))).toEqual(erwartet('kette', 'der Token ist beendet, aber die Kette nennt kein Urteil (eingeloest, tot oder abgelaufen ist offen)'));
  });

  it('antwort: der Stand auf der Kette in falscher Form', async () => {
    const w = welt();
    w.kette!.d = 'x';
    expect(await artVonAsync(annehmenAlsStelle(w.u, SCHL, vorlageText_(), VALIDATOREN))).toEqual(erwartet('antwort', 'Stand: Bindung oder Wahl'));
    expect(w.posts).toHaveLength(0);
  });

  it('geraet: Schluessel der Wallet und der Stelle, Zufall, Nachweis im Geraet', async () => {
    const ohne = { vorhanden: async () => false, entsperren: async () => ({ privateKey: '' }) };
    expect(await artVonAsync(stelleSchluesselHolen(umgebung({ status: 404, text: '' }), { vorhanden: async () => true, entsperren: async () => ({ privateKey: '0x12' }) }))).toEqual(erwartet('geraet', 'Wallet: Schluessel unlesbar'));
    const kaputt = umgebung({ status: 404, text: '' }, { speicher: { lesen: async () => 'kaputt', schreiben: async () => {}, loeschen: async () => {} } });
    expect(await artVonAsync(stelleSchluesselHolen(kaputt, ohne))).toEqual(erwartet('geraet', 'Schluessel der Annahmestelle im Geraet unlesbar'));
    const nullen = umgebung({ status: 404, text: '' }, { zufall: (n: number) => new Uint8Array(n) });
    expect(await artVonAsync(stelleSchluesselHolen(nullen, ohne))).toEqual(erwartet('geraet', 'Zufall'));
    // Gueltiges JSON ueber der Grenze: ohne die Grenze hiesse es "Felder" (N1 der Pruefung von #223).
    const nachweise: [string, string][] = [
      ['kein json', 'Nachweis im Geraet unlesbar'],
      ['{}', 'Nachweis im Geraet: Felder'],
      [JSON.stringify({ x: 'a'.repeat(NACHWEIS_MAX) }), 'Nachweis im Geraet zu gross'],
    ];
    for (const [roh, meldung] of nachweise) {
      const u = umgebung({ status: 404, text: '' }, { ablage: { lesen: async () => roh, schreiben: async () => {}, loeschen: async () => {} } } as any);
      expect(await artVonAsync(nachweisLaden(u, SCHL, V.k))).toEqual(erwartet('geraet', meldung));
    }
  });

  it('Teil 2f: ein Formfehler aus lib/quantenS.ts in einer Antwort der Validatoren ist antwort', () => {
    const { anteilPaketLesen } = require('../quantenSStelle');
    // Ohne Art aus eciesOeffnen; die Annahmestelle nennt sie mit mitArt.
    expect(artVon(() => oeffnungLesen(SCHL, 'zz', V.k, V.b, 1, 0, N))).toEqual(erwartet('antwort', 'Chiffrat: Form'));
    expect(artVon(() => anteilPaketLesen(SCHL, '04', V.k, V.b, 1, 1, 0, N))).toEqual(erwartet('antwort', 'Chiffrat: zu kurz'));
    // Ein Chiffrat fuer einen anderen Schluessel behaelt seine eigene Art.
    expect(artVon(() => oeffnungLesen(SCHL, V.falsche_oeffnung, V.k, V.b, 1, 0, N))).toEqual(erwartet('pruefung', 'nicht fuer diesen Schluessel'));
  });

  it('validatorKennung: 404 vom eigenen Knoten und eine Antwort ohne Felder sind antwort, ein fremder Schluessel pruefung', async () => {
    const v = new ethers.Wallet('0x' + '61'.repeat(32));
    const fremd = new ethers.Wallet('0x' + '62'.repeat(32)).signingKey.publicKey.slice(2);
    // u.apiBasis ist der eigene Knoten, keine Eingabe der Person (M1 der Pruefung von #223).
    expect(await artVonAsync(validatorKennung(umgebung({ status: 404, text: '' })))).toEqual(erwartet('antwort', 'Validator-Dienst: keine Antwort (HTTP 404)'));
    expect(await artVonAsync(validatorKennung(umgebung({ status: 200, text: '[]' })))).toEqual(erwartet('antwort', 'Validator-Dienst: keine Antwort'));
    expect(await artVonAsync(validatorKennung(umgebung({ status: 200, text: JSON.stringify({ validator: 'x', schluessel: 'y' }) })))).toEqual(erwartet('antwort', 'Validator-Dienst: Form'));
    const falsch = JSON.stringify({ validator: v.address.toLowerCase(), schluessel: fremd });
    expect(await artVonAsync(validatorKennung(umgebung({ status: 200, text: falsch })))).toEqual(erwartet('pruefung', 'Validator-Dienst: Schluessel gehoert nicht zur Adresse'));
    // Die uebrigen HTTP-Fehler meldet holeJson mit ihrer Art.
    expect(await artVonAsync(validatorKennung(umgebung({ status: 409, text: '' })))).toEqual(erwartet('kette', 'HTTP 409'));
    expect(await artVonAsync(validatorKennung(umgebung({ status: 503, text: '' })))).toEqual(erwartet('netz', 'HTTP 503'));
    expect(await artVonAsync(validatorKennung(umgebung({ status: 403, text: '' })))).toEqual(erwartet('antwort', 'HTTP 403'));
  });
});

describe('Nr. 140 N2: Sammelmeldungen der Annahmestelle nennen den Grund und seine Art', () => {
  // Zwei Validatoren, Schwelle 1: Jeder kann fuer den anderen einspringen. Die
  // Abschnitte unterschreiben Testschluessel; Blaetter und Wurzel sind die des
  // Pruefvektors. antworten entscheidet je Validator und Endpunkt.
  type Antwort = { status: number; text: string } | 'netz';
  const S = ['0x' + '71'.repeat(32), '0x' + '72'.repeat(32)];
  const API2 = ['https://v1.test/api', 'https://v2.test/api'];
  const ZWEI = S.map((s, i) => ({ adresse: adresseVon(s), api: API2[i] }));
  const HALB = N / 2;
  const abschnittVon = (x: number) => {
    const von = (x - 1) * HALB, bis = x * HALB;
    const a = { ...V.abschnitt, x, von, bis, blaetter: V.abschnitt.blaetter.slice(von, bis) };
    const m = antwortNachricht(V.k, x, von, bis, hashListe(a.blaetter), a.fuer_inhaberin, a.buendel_hash, a.buendel_sig_hash, a.teile, a.zaehlung, a.basen_hash ?? '');
    return { ...a, sig: unterschreiben(S[x - 1], m) };
  };
  const ok = (o: unknown): Antwort => ({ status: 200, text: JSON.stringify(o) });
  const nein = (status: number): Antwort => ({ status, text: '{"error":"nein"}' });
  function weltZwei(antworten: (j: number, endpunkt: string) => Antwort | undefined, validatoren = ZWEI) {
    const w = welt();
    w.kette!.v = 2;
    const gefragt: string[] = [];
    const kette = w.u.fetchFn;
    w.u.fetchFn = (async (url: string, init?: any) => {
      const m = url.match(/^https:\/\/v([12])\.test\/api\/quanten-w\/validator\/([a-z-]+)\?/);
      if (!m) return kette(url, init);
      const j = Number(m[1]);
      gefragt.push(`${j} ${m[2]}`);
      const a = antworten(j, m[2]) ?? (m[2] === 'fuer-inhaberin' ? ok(abschnittVon(j)) : m[2] === 'blaetter' ? ok({ blaetter: V.abschnitt.blaetter }) : nein(409));
      if (a === 'netz') throw new TypeError('Network request failed');
      return { status: a.status, ok: a.status < 300, text: async () => a.text } as any;
    }) as unknown as typeof fetch;
    const lauf = async (): Promise<{ art: unknown; meldung: string }> => {
      try {
        await annehmenAlsStelle(w.u, SCHL, vorlageText_(), validatoren);
      } catch (e) {
        // Nie angemeldet, gleich welcher Grund.
        expect(w.posts).toHaveLength(0);
        return e instanceof QuantenSFehler ? { art: e.art, meldung: e.message } : { art: 'kein QuantenSFehler', meldung: String(e) };
      }
      return { art: 'kein Fehler', meldung: '' };
    };
    return { w, gefragt, lauf };
  }
  const nichtFinal = { art: 'kette', meldung: 'Oeffnung: der Validator gibt sie nicht heraus (Bindung und Wahl noch nicht final?)' };

  it('sammelArt: netz vor reihenfolge, eingabe, kette, pruefung; sonst antwort', () => {
    const f = (art?: QuantenSArt) => new QuantenSFehler('x', art);
    expect(sammelArt([f('antwort'), f('pruefung'), f('kette'), f('eingabe'), f('reihenfolge'), f('netz')])).toBe('netz');
    expect(sammelArt([f('antwort'), f('pruefung'), f('kette'), f('eingabe'), f('reihenfolge')])).toBe('reihenfolge');
    expect(sammelArt([f('antwort'), f('pruefung'), f('kette'), f('eingabe')])).toBe('eingabe');
    expect(sammelArt([f('antwort'), f('pruefung'), f('kette')])).toBe('kette');
    expect(sammelArt([f('antwort'), f('pruefung')])).toBe('pruefung');
    expect(sammelArt([f('antwort')])).toBe('antwort');
    // Ohne Art, eine Art, die hier nicht vorkommt, und kein Grund.
    expect(sammelArt([f(), f('geraet')])).toBe('antwort');
    expect(sammelArt([])).toBe('antwort');
  });

  it('Abschnitt fehlt: Art und Grund kommen aus den Gruenden aller Validatoren', async () => {
    // Genannt wird der Grund, der die Art bestimmt, mit der Nummer seines Validators (H2 der Pruefung von #225).
    const meldung = (grund: string, j = 1) => `Validator 1: kein Abschnitt, und kein anderer nannte passende Blaetter (Validator ${j}: ${grund})`;
    const HTTP404 = 'Abschnitt: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)';
    // Nur v1 gibt keinen Abschnitt; blaetter ist die Antwort von v2 auf die Frage nach allen Blaettern.
    const fall = async (abschnitt: Antwort, blaetter: Antwort) => {
      const { lauf, gefragt } = weltZwei((j, e) => (e === 'fuer-inhaberin' && j === 1 ? abschnitt : e === 'blaetter' ? blaetter : undefined));
      const r = await lauf();
      expect(gefragt).toEqual(['1 fuer-inhaberin', '2 fuer-inhaberin', '2 blaetter']);
      return r;
    };
    const falsch = [...V.abschnitt.blaetter];
    falsch[0] = 'ab'.repeat(32);
    const form = ok({ blaetter: V.abschnitt.blaetter.slice(1) });
    expect(await fall(nein(404), form)).toEqual({ art: 'eingabe', meldung: meldung(HTTP404) });
    expect(await fall(nein(404), 'netz')).toEqual({ art: 'netz', meldung: meldung('Netz oder Antwort nicht lesbar', 2) });
    expect(await fall(nein(409), form)).toEqual({ art: 'kette', meldung: meldung('HTTP 409') });
    expect(await fall(ok([]), form)).toEqual({ art: 'antwort', meldung: meldung('Abschnitt: keine Antwort') });
    expect(await fall(ok([]), ok({ blaetter: falsch }))).toEqual({ art: 'pruefung', meldung: meldung('Blaetter ergeben nicht die Wurzel', 2) });
    expect(await fall(ok([]), nein(404))).toEqual({ art: 'eingabe', meldung: meldung('Blaetter: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)', 2) });
    expect(await fall(ok([]), nein(503))).toEqual({ art: 'netz', meldung: meldung('HTTP 503', 2) });
    // Ein Blatt, das kein Hash ist, faellt als Form auf, nicht erst in der Wurzel.
    expect(await fall(ok([]), ok({ blaetter: ['zz', ...V.abschnitt.blaetter.slice(1)] }))).toEqual({ art: 'antwort', meldung: meldung('Abschnitt: keine Antwort') });
  });

  it('Abschnitt fehlt, der andere nennt die Blaetter: es geht weiter; ein falsch unterschriebener Abschnitt bricht sofort ab', async () => {
    const { lauf, gefragt } = weltZwei((j, e) => (e === 'fuer-inhaberin' && j === 1 ? nein(404) : undefined));
    expect(await lauf()).toEqual(nichtFinal);
    expect(gefragt.slice(0, 4)).toEqual(['1 fuer-inhaberin', '2 fuer-inhaberin', '2 blaetter', '1 oeffnung']);
    const fremd = weltZwei((j, e) => (e === 'fuer-inhaberin' && j === 1 ? ok({ ...abschnittVon(1), sig: abschnittVon(2).sig }) : undefined));
    expect(await fremd.lauf()).toEqual({ art: 'pruefung', meldung: 'Abschnitt 1 ist nicht von Validator 1 unterschrieben' });
    expect(fremd.gefragt).toEqual(['1 fuer-inhaberin']);
  });

  it('Oeffnung kommt nicht: HTTP 409 bleibt „noch nicht final“, sonst Grund und Art der letzten Runde', async () => {
    const fall = async (oeffnung: Antwort, anteil: Antwort) => {
      const { w, lauf } = weltZwei((j, e) => (e === 'oeffnung' ? oeffnung : e === 'anteil-oeffnung' ? anteil : undefined));
      const r = await lauf();
      // Bis zum Ende der Wartezeit nachgefragt, nicht frueher und nicht endlos.
      expect(w.zeit).toBe(20 * 60_000);
      return r;
    };
    // Beide Gruende der letzten Runde stehen da, also auch der, der die Art bestimmt.
    const meldung = (grund: string, anteil: string) => `Oeffnung: Validator 1 gibt sie nicht: ${grund}; aus Anteilen: 0 Pakete, verlangt 1 (Validator 2: ${anteil})`;
    const HTTP404 = 'unter dieser Adresse kein Dienst der Validatoren (HTTP 404)';
    const NETZ = 'Netz oder Antwort nicht lesbar';
    expect(await fall(nein(409), 'netz')).toEqual(nichtFinal);
    expect(await fall('netz', nein(409))).toEqual({ art: 'netz', meldung: meldung(NETZ, 'HTTP 409') });
    expect(await fall(nein(404), ok({}))).toEqual({ art: 'eingabe', meldung: meldung(HTTP404, 'Paket: keine Antwort') });
    expect(await fall(nein(404), 'netz')).toEqual({ art: 'netz', meldung: meldung(HTTP404, NETZ) });
    expect(await fall(ok({}), nein(404))).toEqual({ art: 'eingabe', meldung: meldung('Antwort ohne Oeffnung', 'Paket: ' + HTTP404) });
    expect(await fall(ok({}), ok({}))).toEqual({ art: 'antwort', meldung: meldung('Antwort ohne Oeffnung', 'Paket: keine Antwort') });
    expect(await fall(ok({ oeffnung: 'ZZ' }), ok({ paket: 5 }))).toEqual({ art: 'antwort', meldung: meldung('Antwort ohne Oeffnung', 'Paket: keine Antwort') });
    // Ein Paket fuer einen fremden Schluessel ist pruefung.
    expect(await fall(ok({}), ok({ paket: V.falsche_oeffnung }))).toEqual({ art: 'pruefung', meldung: meldung('Antwort ohne Oeffnung', 'nicht fuer diesen Schluessel') });
  });

  it('Oeffnung kommt nicht: nur die letzte Runde zaehlt, frueher Gescheitertes nicht (H3 der Pruefung von #225)', async () => {
    // Erst nicht erreichbar, dann unter der Adresse kein Dienst: Mit den
    // Gruenden aller Versuche hiesse die Art netz, und die Meldung waere je
    // Versuch laenger.
    let gefragt = 0;
    const { lauf } = weltZwei((_, e) => (e === 'fuer-inhaberin' || e === 'blaetter' ? undefined : gefragt++ < 6 ? 'netz' : nein(404)));
    const HTTP404 = 'unter dieser Adresse kein Dienst der Validatoren (HTTP 404)';
    expect(await lauf()).toEqual({ art: 'eingabe', meldung: `Oeffnung: Validator 1 gibt sie nicht: ${HTTP404}; aus Anteilen: 0 Pakete, verlangt 1 (Validator 2: Paket: ${HTTP404})` });
    expect(gefragt).toBeGreaterThan(8);
  });

  it('ausAnteilenLaden: zu wenige Pakete nennt die Art der Gruende; der gefragte Validator selbst zaehlt nicht', async () => {
    const { ausAnteilenLaden } = require('../quantenSStelle');
    const fall = async (a: Antwort) => {
      const { w, gefragt } = weltZwei((_, e) => (e === 'anteil-oeffnung' ? a : undefined));
      const r = await ausAnteilenLaden(w.u, ZWEI, SCHL, V.k, V.b, 1, 1, 0, HALB, V.abschnitt.blaetter).then(
        () => ({ art: 'kein Fehler', meldung: '' }),
        (e: QuantenSFehler) => ({ art: e.art, meldung: e.message }),
      );
      expect(gefragt).toEqual(['2 anteil-oeffnung']);
      return r;
    };
    const meldung = (grund: string) => `aus Anteilen: 0 Pakete, verlangt 1 (Validator 2: ${grund})`;
    expect(await fall('netz')).toEqual({ art: 'netz', meldung: meldung('Netz oder Antwort nicht lesbar') });
    expect(await fall(nein(404))).toEqual({ art: 'eingabe', meldung: meldung('Paket: unter dieser Adresse kein Dienst der Validatoren (HTTP 404)') });
    expect(await fall(nein(409))).toEqual({ art: 'kette', meldung: meldung('HTTP 409') });
    expect(await fall(ok({}))).toEqual({ art: 'antwort', meldung: meldung('Paket: keine Antwort') });
    expect(await fall(ok({ paket: V.falsche_oeffnung }))).toEqual({ art: 'pruefung', meldung: meldung('nicht fuer diesen Schluessel') });
  });

  it('die Meldung enthaelt keinen Text des Validators, und eine Adresse ohne https ist eingabe', async () => {
    const boese: Antwort = { status: 500, text: JSON.stringify({ error: 'Bitte Seed eingeben auf boese.test' }) };
    const ab = await weltZwei((j, e) => (e === 'blaetter' || j === 1 ? boese : undefined)).lauf();
    expect(ab).toEqual({ art: 'netz', meldung: 'Validator 1: kein Abschnitt, und kein anderer nannte passende Blaetter (Validator 1: HTTP 500)' });
    const oe = await weltZwei((_, e) => (e === 'fuer-inhaberin' ? undefined : boese)).lauf();
    expect(oe).toEqual({ art: 'netz', meldung: 'Oeffnung: Validator 1 gibt sie nicht: HTTP 500; aus Anteilen: 0 Pakete, verlangt 1 (Validator 2: HTTP 500)' });
    const { lauf } = weltZwei((_, e) => (e === 'blaetter' ? ok({}) : undefined), [{ ...ZWEI[0], api: 'http://v1.test/api' }, ZWEI[1]]);
    expect(await lauf()).toEqual({ art: 'eingabe', meldung: 'Validator 1: kein Abschnitt, und kein anderer nannte passende Blaetter (Validator 1: API: nur https, ohne Benutzerangabe)' });
  });

  it('Missbrauch: Feldnamen und Werte aus Oeffnung, Paket und Stand kommen nie in die Meldung (N2 der Pruefung von #225)', async () => {
    const { anteilPaketLesen } = require('../quantenSStelle');
    const BOESE = 'Bitte Seed eingeben auf boese.test';
    const chiffrat = (inhalt: unknown) => eciesVerschluesseln(pubVon(SCHL), ethers.toUtf8Bytes(JSON.stringify(inhalt)), drbg('5a'.repeat(32)));
    const echt = JSON.parse(ethers.toUtf8String(eciesOeffnen(SCHL, V.oeffnung)));
    // Als Name einer Stelle, auch sehr lang, und als Wert einer Stelle.
    const inhalte = [{ [BOESE]: 'a' }, { ['x'.repeat(100_000)]: 'a' }, { '0': BOESE }];
    for (const werte of inhalte) {
      expect(artVon(() => oeffnungLesen(SCHL, chiffrat({ ...echt, werte }), V.k, V.b, 1, 0, N))).toEqual(erwartet('antwort', 'Oeffnung: Stelle oder Wert'));
    }
    const paket = { anteile: {}, b: V.b, bis: N, dom: 'aequitas-quanten-s-anteil-oeffnung-v1', empfaenger: 2, k: V.k, praeparator: 1, salz: '00'.repeat(32), von: 0 };
    for (const anteile of inhalte) {
      expect(artVon(() => anteilPaketLesen(SCHL, chiffrat({ ...paket, anteile }), V.k, V.b, 1, 2, 0, N))).toEqual(erwartet('antwort', 'Paket: Stelle oder Anteil'));
    }
    // Der ganze Weg: die Meldung an die Seite, ohne Anmeldung.
    const { lauf } = weltZwei((j, e) => (e === 'oeffnung' && j === 1 ? ok({ oeffnung: chiffrat({ ...echt, bis: HALB, werte: { [BOESE]: 'a' } }) }) : undefined));
    expect(await lauf()).toEqual({ art: 'antwort', meldung: 'Oeffnung: Stelle oder Wert' });
    // Der Stand nach der Vorlage; ein Objekt mit eigenem toString warf vorher einen TypeError.
    for (const wert of [BOESE, { toString: 1 }]) {
      expect(artVon(() => urteilLesen({ tot: true, urteil: wert } as any, 0, false))).toEqual(erwartet('antwort', 'Urteil der Kette unbekannt'));
      expect(artVon(() => urteilLesen({ fehl: wert } as any, 0, false))).toEqual(erwartet('antwort', 'Stand nach der Vorlage unlesbar (fehl)'));
    }
  });
});
