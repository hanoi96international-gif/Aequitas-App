/**
 * lib/anmelden.ts: „Mit Aequitas anmelden“ v1. Pruefvektor gleich dem der
 * Bibliothek fuer Seiten (Aequitas-Repo test/anmelden_sdk.ts), und jeder
 * Missbrauchsfall aus docs/ANMELDEN_MIT_AEQUITAS.md Abschnitt 4/5, der die App
 * betrifft: fremde Ziele, Heimnetz, IP, Weiterleitung, kaputte Links,
 * fremde Unterschrift, riesige Antworten.
 */
import { ethers } from 'ethers';
import {
  anmelden, aufgabeAusLink, aufgabeAusParametern, domain, hostGueltig, nachricht, rueckwegGueltig, ursprungGueltig, ziel,
  type Aufgabe,
} from '../anmelden';
import type { AequitasSigner } from '../signer';

const SCHLUESSEL = '0x' + '11'.repeat(32);
const JETZT = 1_800_000_000;
const AUFGABE: Aufgabe = { ursprung: 'https://forum.example', nonce: '0123456789abcdef0123456789abcdef', bis: JETZT + 300, rueckweg: '/aequitas/anmelden' };
const LINK =
  'aequitasapp://anmelden?ursprung=https%3A%2F%2Fforum.example&nonce=0123456789abcdef0123456789abcdef&bis=1800000300&rueckweg=%2Faequitas%2Fanmelden';

// Pruefvektor (identisch in test/anmelden_sdk.ts im Aequitas-Repo).
const VEKTOR_NACHRICHT =
  'forum.example wants you to sign in with your Ethereum account:\n' +
  '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A\n\n' +
  'Mit Aequitas anmelden: ein Mensch, ein Konto. Die Seite sieht diese Adresse.\n\n' +
  'URI: https://forum.example/aequitas/anmelden\n' +
  'Version: 1\n' +
  'Chain ID: 1926\n' +
  'Nonce: 0123456789abcdef0123456789abcdef\n' +
  'Issued At: 2027-01-15T08:00:00Z\n' +
  'Expiration Time: 2027-01-15T08:05:00Z';
const VEKTOR_SIG =
  '0x13d7064ac7712a6f57477aacced3db42b3b209e6dfe7235fc6195ccd62b2b61f51eb23c18774cfc4434101e2567c24f6d35d810576377af943c58808d1f7248e1c';

function unterzeichner(schluessel = SCHLUESSEL): AequitasSigner {
  const w = new ethers.Wallet(schluessel);
  return {
    address: w.address, kind: 'local', signMessage: (m: string) => w.signMessage(m),
    signTypedData: async () => { throw new Error('nicht gebraucht'); },
    sendTransaction: async () => { throw new Error('nicht gebraucht'); },
  };
}

function antwort(body: string, status = 200, header: Record<string, string> = {}) {
  return new Response(body, { status, headers: header });
}

describe('Pruefvektor wie die Bibliothek der Seiten', () => {
  it('Nachricht und Unterschrift Byte fuer Byte', async () => {
    expect(nachricht(AUFGABE, '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a', 1926, JETZT)).toBe(VEKTOR_NACHRICHT);
    expect(await new ethers.Wallet(SCHLUESSEL).signMessage(VEKTOR_NACHRICHT)).toBe(VEKTOR_SIG);
    expect(() => nachricht(AUFGABE, '0x' + '1'.repeat(40), 1, JETZT)).toThrow();
  });

  it('Link wie aufgabeErzeugen/link der Seite', () => {
    expect(aufgabeAusLink(LINK, JETZT)).toEqual(AUFGABE);
    expect(domain(AUFGABE)).toBe('forum.example');
    expect(ziel(AUFGABE)).toBe('https://forum.example/aequitas/anmelden');
  });
});

describe('Link pruefen, bevor etwas angezeigt wird', () => {
  it('Missbrauch: fremde, private und verwechselbare Ziele', () => {
    for (const u of [
      'http://forum.example', 'https://forum.example/', 'https://forum.example/pfad', 'https://Forum.example',
      'https://192.168.1.1', 'https://10.0.0.1:8443', 'https://127.0.0.1', 'https://localhost', 'https://router.local',
      'https://nas.home.arpa', 'https://drucker.lan', 'https://x.internal', 'https://forum.example:443',
      'https://forum.example:99999', 'https://user@forum.example', 'https://forum', 'https://-a.example', 'https://[::1]',
      'https://fórum.example', 'https://forum.example#x', 'javascript:alert(1)',
    ]) {
      expect(ursprungGueltig(u)).toBe(false);
    }
    expect(ursprungGueltig('https://xn--frum-qqa.example:8443')).toBe(true);
    expect(hostGueltig('a'.repeat(64) + '.example')).toBe(false);
  });

  it('Missbrauch: Rueckweg auf einen anderen Ursprung', () => {
    for (const r of ['a', '//boese.example', '/a//b', '/a/../b', '/./a', '/a?x=1', '/a#f', '/a\\b', '/a@b', '/' + 'a'.repeat(200), '/a%2F']) {
      expect(rueckwegGueltig(r)).toBe(false);
    }
  });

  it('Missbrauch: doppelte, fremde oder fehlende Felder, abgelaufen, zu lang gueltig, zu langer Link', () => {
    const p = { ursprung: AUFGABE.ursprung, nonce: AUFGABE.nonce, bis: String(AUFGABE.bis), rueckweg: AUFGABE.rueckweg };
    expect(aufgabeAusParametern(p, JETZT)).toEqual(AUFGABE);
    expect(aufgabeAusParametern({ ...p, extra: 'x' }, JETZT)).toBeNull();
    expect(aufgabeAusParametern({ ...p, nonce: [p.nonce, p.nonce] }, JETZT)).toBeNull();
    expect(aufgabeAusParametern({ ursprung: p.ursprung, nonce: p.nonce, bis: p.bis }, JETZT)).toBeNull();
    expect(aufgabeAusParametern({ ...p, nonce: p.nonce.toUpperCase() }, JETZT)).toBeNull();
    expect(aufgabeAusParametern({ ...p, bis: '1800000300.5' }, JETZT)).toBeNull();
    expect(aufgabeAusParametern(p, AUFGABE.bis)).toBeNull(); // abgelaufen
    expect(aufgabeAusParametern({ ...p, bis: String(JETZT + 601) }, JETZT)).toBeNull(); // zu lang
    expect(aufgabeAusLink(LINK + '&nonce=' + p.nonce, JETZT)).toBeNull();
    expect(aufgabeAusLink(LINK + '&x=' + 'a'.repeat(1100), JETZT)).toBeNull();
    expect(aufgabeAusLink(LINK.replace('anmelden?', 'anmelden2?'), JETZT)).toBeNull();
    expect(aufgabeAusLink(LINK + '#frag', JETZT)).toBeNull();
    expect(aufgabeAusLink(LINK.replace('%2Faequitas', '%E0%A4%A'), JETZT)).toBeNull();
    expect(aufgabeAusLink(42, JETZT)).toBeNull();
  });
});

describe('anmelden', () => {
  it('Gutfall: POST nur an die angezeigte Seite, ohne Weiterleitung, Unterschrift passt', async () => {
    const aufrufe: any[] = [];
    const senden = async (url: string, init: RequestInit) => {
      aufrufe.push({ url, init });
      return antwort('{"ok":true}');
    };
    const e = await anmelden(unterzeichner(), AUFGABE, 1926, { jetzt: JETZT, senden });
    expect(e).toEqual({ ok: true });
    expect(aufrufe).toHaveLength(1);
    const { url, init } = aufrufe[0];
    expect(url).toBe('https://forum.example/aequitas/anmelden');
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    const body = JSON.parse(init.body);
    expect(Object.keys(body).sort()).toEqual(['nachricht', 'sig']);
    expect(body.nachricht).toBe(VEKTOR_NACHRICHT);
    expect(body.sig).toBe(VEKTOR_SIG);
  });

  it('Missbrauch: fremde Unterschrift wird nicht gesendet', async () => {
    const s = unterzeichner();
    const fremd = new ethers.Wallet('0x' + '22'.repeat(32));
    const boese: AequitasSigner = { ...s, signMessage: (m: string) => fremd.signMessage(m) };
    const senden = jest.fn();
    expect(await anmelden(boese, AUFGABE, 1926, { jetzt: JETZT, senden })).toEqual({ ok: false, grund: 'unterschrift' });
    expect(await anmelden({ ...s, signMessage: async () => 'kaputt' }, AUFGABE, 1926, { jetzt: JETZT, senden })).toEqual({ ok: false, grund: 'unterschrift' });
    expect(senden).not.toHaveBeenCalled();
  });

  it('abgelaufen: nichts wird unterschrieben', async () => {
    const s = unterzeichner();
    const sign = jest.spyOn(s, 'signMessage');
    expect(await anmelden(s, AUFGABE, 1926, { jetzt: AUFGABE.bis, senden: jest.fn() })).toEqual({ ok: false, grund: 'abgelaufen' });
    expect(sign).not.toHaveBeenCalled();
  });

  it('Antwort der Seite: Ablehnung, Netzfehler, riesige oder kaputte Antwort gelten nicht als Erfolg', async () => {
    const s = unterzeichner();
    const mit = (r: () => Promise<Response>) => anmelden(s, AUFGABE, 1926, { jetzt: JETZT, senden: r });
    expect(await mit(async () => antwort('{"ok":false,"fehler":"nonce"}', 409))).toEqual({ ok: false, grund: 'abgelehnt', text: 'nonce' });
    expect(await mit(async () => { throw new Error('weg'); })).toEqual({ ok: false, grund: 'netz' });
    expect((await mit(async () => antwort('{"ok":true}', 200, { 'content-length': '999999' }))).ok).toBe(false);
    expect((await mit(async () => antwort('kein json'))).ok).toBe(false);
    expect((await mit(async () => antwort('{"ok":"true"}'))).ok).toBe(false);
    expect((await mit(async () => antwort('{"ok":true}', 500))).ok).toBe(false);
  });
});
