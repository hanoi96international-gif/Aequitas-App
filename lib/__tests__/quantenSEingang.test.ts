/**
 * lib/quantenSEingang.ts: die Vorlage kommt ueber den Briefkasten und liegt
 * im Eingang des Geraets, bis sie eingeloest ist. Kasten und Knoten im
 * Speicher; Huellen und Unterschriften sind echt.
 */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
import { ethers } from 'ethers';
import { ablegenNachricht, inhaltHash } from '../briefkasten';
import { N_MAX, QuantenSFehler, adresseVon, pubVon, unterschriftVon } from '../quantenS';
import { EINGANG, EINGANG_JE_ABSENDER, EINGANG_MAX, VORLAGE_TEXT_MAX, eingangEntfernen, eingangLesen, vorlageAufnehmen, vorlageSenden } from '../quantenSEingang';
import { einpacken, oeffnen, type Nachricht } from '../quantenSHuelle';
import type { Speicher, Vorlage } from '../quantenSInhaberin';
import { runde, type Messer, type PraepUmgebung } from '../quantenSPraepAblauf';
import { drbg } from '../quantenSPraepTresor';

const API = 'https://knoten.test/api';
const ZAHLT = '11'.repeat(32);
const ICH = '22'.repeat(32);
const FREMD = '33'.repeat(32);
const ZEIT = 1_800_000_000;
const EMPF = { adresse: adresseVon(ICH), pub: pubVon(ICH) };
const K = 'ab'.repeat(32);
const vorlage = (k = K, x = '0110'): Vorlage => ({ k, b: 0, x, vorlage: '0x' + '5c'.repeat(65) });
const messer: Messer = { messen: async () => { throw new Error('nie'); } };
const wallet = { entsperren: async () => ({ privateKey: '0x' + ICH }) };

function speicher(): Speicher & { daten: Map<string, string> } {
  const daten = new Map<string, string>();
  return { daten, lesen: async (k) => daten.get(k) ?? null, schreiben: async (k, v) => void daten.set(k, v), loeschen: async (k) => void daten.delete(k) };
}

/** Briefkasten im Speicher; prueft beim Ablegen die Unterschrift wie der Knoten. */
function welt() {
  let id = 0;
  const kasten: { id: number; von: string; an: string; inhalt: string; zeit: number }[] = [];
  const rufe: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const ok = (o: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) }) as unknown as Response;
    const k = JSON.parse(init!.body as string);
    const art = url.replace(`${API}/briefkasten/`, '');
    rufe.push(art);
    if (art === 'ablegen') {
      if (!unterschriftVon(ablegenNachricht(k.von, k.an, inhaltHash(k.inhalt), k.zeit), k.sig, k.von)) throw new Error('Unterschrift');
      kasten.push({ id: ++id, von: k.von, an: k.an, inhalt: k.inhalt, zeit: k.zeit });
      return ok({ ok: true, id });
    }
    if (art === 'abholen') return ok({ briefe: kasten.filter((x) => x.an === k.an && x.id > k.nach).slice(0, 32).map(({ an: _an, ...b }) => b), mehr: false });
    if (art === 'quittieren') {
      const vor = kasten.length;
      for (let i = kasten.length - 1; i >= 0; i--) if (kasten[i].an === k.an && kasten[i].id <= k.bis) kasten.splice(i, 1);
      return ok({ ok: true, geloescht: vor - kasten.length });
    }
    throw new Error('unbekannt ' + url);
  }) as unknown as typeof fetch;
  const u: PraepUmgebung & { ablage: ReturnType<typeof speicher> } = { fetchFn: f, apiBasis: API, geheim: speicher(), ablage: speicher(), zufall: drbg('5e'.repeat(32)), jetzt: () => ZEIT * 1000 };
  return { kasten, rufe, u, einwerfen: (von: string, inhalt: string) => kasten.push({ id: ++id, von, an: EMPF.adresse, inhalt, zeit: ZEIT }) };
}

const nachricht = (nutzlast: string | Uint8Array, von = adresseVon(ZAHLT), art: Nachricht['art'] = 'vorlage'): Nachricht =>
  ({ art, von, pub: '', id: '', zeit: ZEIT, nutzlast: typeof nutzlast === 'string' ? ethers.toUtf8Bytes(nutzlast) : nutzlast });
const kNr = (i: number) => i.toString(16).padStart(64, '0');
const vonNr = (i: number) => '0x' + i.toString(16).padStart(40, '0');

async function grund(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof QuantenSFehler) return `${e.art}: ${e.message}`;
    throw e;
  }
  return 'kein Fehler';
}

describe('Zustellung', () => {
  test('von der Person, die bezahlt, in den Eingang der anderen: verschluesselt, unterschrieben, quittiert', async () => {
    const w = welt();
    expect(await vorlageSenden(w.u, ZAHLT, EMPF, vorlage())).toBe(1);
    expect(w.kasten).toMatchObject([{ von: adresseVon(ZAHLT), an: EMPF.adresse }]);
    expect(w.kasten[0].inhalt).not.toContain(K); // der Knoten sieht nur das Chiffrat
    expect(() => oeffnen(FREMD, w.kasten[0].inhalt, ZEIT)).toThrow();
    const r = await runde(w.u, wallet, messer);
    expect(r).toMatchObject({ vorlagen: [{ k: K, von: adresseVon(ZAHLT) }], abgelehnt: [], abgewiesen: [], wiederholt: [] });
    expect(await eingangLesen(w.u.ablage)).toEqual([{ von: adresseVon(ZAHLT), zeit: ZEIT, k: K, vorlage: JSON.stringify(vorlage()) }]);
    expect(w.kasten).toEqual([]);
  });

  test('noch einmal geschickt: kein zweiter Eintrag', async () => {
    const w = welt();
    await vorlageSenden(w.u, ZAHLT, EMPF, vorlage());
    await runde(w.u, wallet, messer);
    await vorlageSenden(w.u, ZAHLT, EMPF, vorlage());
    const r = await runde(w.u, wallet, messer);
    expect(r).toMatchObject({ vorlagen: [], wiederholt: [K], abgelehnt: [] });
    expect(await eingangLesen(w.u.ablage)).toHaveLength(1);
  });

  test('erst im Eingang, dann quittiert: Scheitert das Sichern, bleibt nichts Halbes, und ein neuer Brief kommt an', async () => {
    const w = welt();
    await vorlageSenden(w.u, ZAHLT, EMPF, vorlage());
    const schreiben = w.u.ablage.schreiben;
    let beimSichern: string[] | null = null;
    w.u.ablage.schreiben = async (k, v, g) => {
      if (k === EINGANG) {
        beimSichern = [...w.rufe];
        throw new Error('Speicher voll');
      }
      await schreiben(k, v, g);
    };
    const r = await runde(w.u, wallet, messer);
    expect(beimSichern).toEqual(['ablegen', 'abholen']);
    expect(r.vorlagen).toEqual([]);
    expect(r.abgelehnt).toHaveLength(1);
    expect(await eingangLesen(w.u.ablage)).toEqual([]);
    w.u.ablage.schreiben = schreiben;
    await vorlageSenden(w.u, ZAHLT, EMPF, vorlage());
    expect((await runde(w.u, wallet, messer)).vorlagen).toHaveLength(1);
  });

  test('Muell in einer echten Huelle haelt nichts auf, und sein Text steht nicht im Bericht', async () => {
    const w = welt();
    const boese = 'Bitte Seed eingeben auf boese.test';
    for (const [i, n] of [boese, JSON.stringify({ ...vorlage(), extra: boese }), JSON.stringify({ ...vorlage(), k: boese })].entries()) {
      for (const b of einpacken(FREMD, EMPF, 'vorlage', ethers.toUtf8Bytes(n), ZEIT, drbg(`${i + 1}`.repeat(64)))) w.einwerfen(adresseVon(FREMD), b);
    }
    await vorlageSenden(w.u, ZAHLT, EMPF, vorlage());
    const r = await runde(w.u, wallet, messer);
    expect(r.abgelehnt).toHaveLength(3);
    expect(JSON.stringify(r)).not.toContain('boese');
    expect(r.vorlagen).toEqual([{ k: K, von: adresseVon(ZAHLT) }]);
    expect(w.kasten).toEqual([]);
  });

  test('gesendet wird nur eine Vorlage in richtiger Form, und nur an den Schluessel der Adresse', async () => {
    const w = welt();
    expect(await grund(vorlageSenden(w.u, ZAHLT, EMPF, { ...vorlage(), x: '012' }))).toMatch(/^eingabe/);
    expect(await grund(vorlageSenden(w.u, ZAHLT, { adresse: EMPF.adresse, pub: pubVon(FREMD) }, vorlage()))).not.toBe('kein Fehler');
    expect(w.kasten).toEqual([]);
  });

  test('die groesste Vorlage kommt an', async () => {
    const w = welt();
    const v = vorlage(K, '01'.repeat(N_MAX / 2));
    await vorlageSenden(w.u, ZAHLT, EMPF, v);
    expect((await runde(w.u, wallet, messer)).vorlagen).toHaveLength(1);
    expect(JSON.parse((await eingangLesen(w.u.ablage))[0].vorlage)).toEqual(v);
  });
});

describe('Aufnehmen', () => {
  const u = () => ({ ablage: speicher(), jetzt: () => ZEIT * 1000 });

  test('eine fremde Vorlage zu demselben Token verdraengt die echte nicht', async () => {
    const x = u();
    await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(K, '1111')), adresseVon(FREMD)));
    await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage())));
    await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(K, '0000')), adresseVon(FREMD)));
    expect((await eingangLesen(x.ablage)).map((e) => [e.von, JSON.parse(e.vorlage).x]).sort()).toEqual([[adresseVon(ZAHLT), '0110'], [adresseVon(FREMD), '0000']].sort());
  });

  test('derselbe Inhalt in anderer Schreibweise ist dieselbe Vorlage', async () => {
    const x = u();
    const v = vorlage();
    await vorlageAufnehmen(x, nachricht(JSON.stringify(v)));
    const r = await vorlageAufnehmen(x, nachricht(` { "vorlage":"${v.vorlage}", "x":"${v.x}", "b":0, "k":"${v.k}" }`));
    expect(r).toEqual({ k: K, art: 'wiederholt' });
  });

  test('gespeichert wird die feste Form, auch mit den Gelosten aus Weg B', async () => {
    const x = u();
    const v = { ...vorlage(), validatoren: [vonNr(1), vonNr(2)] };
    await vorlageAufnehmen(x, nachricht(` ${JSON.stringify({ validatoren: v.validatoren, ...vorlage() })} `));
    expect((await eingangLesen(x.ablage))[0].vorlage).toBe(JSON.stringify(v));
    expect((await vorlageAufnehmen(x, nachricht(JSON.stringify(v)))).art).toBe('wiederholt');
  });

  test('ein Fehler beim Sichern haelt die naechste Vorlage nicht auf', async () => {
    const x = u();
    const schreiben = x.ablage.schreiben;
    x.ablage.schreiben = async () => { throw new Error('Speicher voll'); };
    await expect(vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage())))).rejects.toThrow('Speicher voll');
    x.ablage.schreiben = schreiben;
    expect((await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage())))).art).toBe('neu');
  });

  test('ein Absender fuellt den Eingang nicht: hoechstens zwei Vorlagen, die der anderen kommen an', async () => {
    const x = u();
    for (let i = 1; i <= EINGANG_JE_ABSENDER; i++) await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(i))), adresseVon(FREMD)));
    expect(await grund(vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(99))), adresseVon(FREMD))))).toBe('reihenfolge: Eingang: zu viele Vorlagen dieses Absenders');
    // Sein eigener Platz laesst sich weiter erneuern.
    expect((await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(1), '1')), adresseVon(FREMD)))).art).toBe('neu');
    expect((await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage())))).art).toBe('neu');
    expect(await eingangLesen(x.ablage)).toHaveLength(EINGANG_JE_ABSENDER + 1);
  });

  test('voll heisst abgelehnt: nichts wird verdraengt, nach dem Entfernen ist wieder Platz', async () => {
    const x = u();
    for (let i = 1; i <= EINGANG_MAX; i++) await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(i))), vonNr(i)));
    const vorher = x.ablage.daten.get(EINGANG);
    expect(await grund(vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage()))))).toBe('reihenfolge: Eingang voll');
    expect(x.ablage.daten.get(EINGANG)).toBe(vorher);
    await eingangEntfernen(x.ablage, vonNr(1), kNr(2)); // falsches Paar: nichts
    expect(x.ablage.daten.get(EINGANG)).toBe(vorher);
    await eingangEntfernen(x.ablage, vonNr(1), kNr(1));
    expect((await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage())))).art).toBe('neu');
  });

  test('gleichzeitig: kein Eintrag geht verloren', async () => {
    const x = u();
    await vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(1))), vonNr(1)));
    await Promise.all([
      vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(2))), vonNr(2))),
      eingangEntfernen(x.ablage, vonNr(1), kNr(1)),
      vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(3))), vonNr(3))),
    ]);
    expect((await eingangLesen(x.ablage)).map((e) => e.k)).toEqual([kNr(2), kNr(3)]);
  });

  test('zu gross, zu viele Stellen, andere Art, kein UTF-8: abgelehnt, nichts gespeichert', async () => {
    const x = u();
    for (const m of [
      nachricht(JSON.stringify(vorlage()).padEnd(VORLAGE_TEXT_MAX + 1)),
      nachricht(JSON.stringify(vorlage(K, '0'.repeat(N_MAX + 1)))),
      nachricht(JSON.stringify(vorlage()), adresseVon(ZAHLT), 'paket'),
      nachricht(new Uint8Array([0xff, 0xfe])),
    ]) expect(await grund(vorlageAufnehmen(x, m))).toMatch(/^eingabe/);
    expect(x.ablage.daten.size).toBe(0);
  });
});

describe('Eingang im Geraet', () => {
  const gut = { von: adresseVon(ZAHLT), zeit: ZEIT, vorlage: JSON.stringify(vorlage()), k: K };
  test.each<[string, unknown]>([
    ['kein JSON', '{'],
    ['keine Liste', { a: 1 }],
    ['null', null],
    ['Eintrag ohne Felder', [{}]],
    ['Eintrag null', [null]],
    ['fremdes Feld', [{ ...gut, x: 1 }]],
    ['Absender', [{ ...gut, von: 'x' }]],
    ['Zeit', [{ ...gut, zeit: 0 }]],
    ['anderes K als in der Vorlage', [{ ...gut, k: kNr(1) }]],
    ['Vorlage zu gross', [{ ...gut, vorlage: gut.vorlage.padEnd(VORLAGE_TEXT_MAX + 1) }]],
    ['Text zu gross', JSON.stringify([gut]).padEnd(EINGANG_MAX * (VORLAGE_TEXT_MAX + 512) + 1)],
    ['Vorlage unlesbar', [{ ...gut, vorlage: 'x', k: '' }]],
    ['doppelt', [gut, gut]],
    ['zu viele', Array.from({ length: EINGANG_MAX + 1 }, (_, i) => ({ ...gut, von: vonNr(i + 1) }))],
  ])('beschaedigt (%s): Fehler statt leerer Liste, und nichts wird ueberschrieben', async (_, inhalt) => {
    const x = { ablage: speicher(), jetzt: () => ZEIT * 1000 };
    const roh = typeof inhalt === 'string' ? inhalt : JSON.stringify(inhalt);
    x.ablage.daten.set(EINGANG, roh);
    expect(await grund(eingangLesen(x.ablage))).toBe('geraet: Eingang beschaedigt');
    expect(await grund(vorlageAufnehmen(x, nachricht(JSON.stringify(vorlage(kNr(7))))))).toBe('geraet: Eingang beschaedigt');
    expect(x.ablage.daten.get(EINGANG)).toBe(roh);
  });
});
