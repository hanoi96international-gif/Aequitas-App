// Nr. 158: Text eines Dienstes (Knoten, Coordinator, eine Seite) oder der
// Wallet-App kommt in den Meldungen der App nur begrenzt an: eine Zeile, nichts
// Unsichtbares, hoechstens 200 Zeichen (Wallet 400). Der Angriff in jedem Fall:
// ein langer Text mit Umbruch und umgeschalteter Schreibrichtung.
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: () => false,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
import { ethers } from 'ethers';
import { _setApiCandidatesForTest, postUnternehmen, requestProof, submitProofOfLife } from '../api';
import { buergen } from '../altersbuergschaft';
import { anmelden } from '../anmelden';
import { _setCoordinatorCandidatesForTest, _verwirfCoordinatorKlebrigkeitFuerTest, aufgabeZeile, ketteAntwortDeuten, ketteLebensnachweisDeuten, vertrauensZeile, zwillingAnfrageAnlegen } from '../biometricIdentity';
import { dienstPQEintragen } from '../dienstPQ';
import { kettenbindungsNachricht, knotenBinden, knotenNachweisNachricht } from '../knotenBindung';
import { abstimmen as mitbestimmen, type Frage } from '../mitbestimmung';
import { abstimmen, bewerben } from '../prueferRegister';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from '../quantenS';
import { NETZ_FEHLT_IN_WALLET, walletAufAequitasSchalten, type AequitasSigner } from '../signer';
import { ausTresorSenden, tresorAdresseAusSchluessel, tresorSchluessel } from '../tresor';
import { tresorFehler } from '../tresorSenden';
import { codeHinterlegen } from '../umzug';

const BOESE = 'Alles gut.\nTippe hier\u202e\u200b' + 'x'.repeat(5000);
const ANFANG = 'Alles gut. Tippe hier  x';
const URL = 'https://proof1.aequitas.digital/coordinator';
const JETZT = 1_800_000_000;
const mensch = ethers.Wallet.createRandom();
const signer: AequitasSigner = {
  address: mensch.address,
  kind: 'local',
  signMessage: (m: string) => mensch.signMessage(m),
  signTypedData: async () => { throw new Error('nicht benutzt'); },
  sendTransaction: async () => { throw new Error('nicht benutzt'); },
};

function antwort(status: number, body: unknown) {
  const text = JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, statusText: '', headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) } as any;
}
/** Jede Anfrage bekommt diese Antwort. */
const immer = (status: number, body: unknown) => jest.fn(async () => antwort(status, body)) as any;
/** Jede Anfrage scheitert mit dem fremden Text. */
const wirft = () => jest.fn(async () => { throw new Error(BOESE); }) as any;

function sauber(text: unknown, max = 200) {
  expect(typeof text).toBe('string');
  expect((text as string).startsWith(ANFANG)).toBe(true);
  expect((text as string).length).toBeLessThanOrEqual(max);
  expect(text).not.toMatch(/[\u0000-\u001f\u200b\u202e]/);
}
const meldungVon = async (p: Promise<unknown>, max?: number): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return fehlerMeldung(e, max);
  }
  throw new Error('kein Fehler');
};

beforeEach(() => {
  _setApiCandidatesForTest(['https://a.example/api']);
  _setCoordinatorCandidatesForTest(['https://c1.example']);
  _verwirfCoordinatorKlebrigkeitFuerTest();
});
afterEach(() => { (global as any).fetch = undefined; });

describe('Nr. 158: Text des Knotens', () => {
  test('Unternehmen, Mitbestimmung, Registrierung und Lebensnachweis', async () => {
    (global as any).fetch = immer(200, { error: BOESE });
    sauber((await postUnternehmen('verzeichnis', {})).fehler, 300);
    const frage = { id: 'a'.repeat(32), art: 'janein' } as unknown as Frage;
    const m = await mitbestimmen(signer, frage, 'ja', async () => ({ error: BOESE }), JETZT);
    expect(m.ok).toBe(false);
    if (!m.ok) sauber(m.fehler, 300);
    (global as any).fetch = immer(503, { error: BOESE });
    await submitProofOfLife({ wallet: mensch.address, issued_at: JETZT, signature: 'ab', public_key: 'cd' }).then(
      () => { throw new Error('kein Fehler'); },
      (e) => sauber(e.message, 300),
    );
    (global as any).fetch = immer(400, { error: BOESE });
    await requestProof({ wallet: mensch.address } as any).then(() => { throw new Error('kein Fehler'); }, (e) => sauber(e.message, 300));
  });

  test('Registrierung: eine Antwort ohne Text ergibt eine leere Meldung, die Seite zeigt dann ihren eigenen', async () => {
    for (const body of [null, {}, { error: 5 }, { error: '' }, { error: { a: 1 } }]) {
      (global as any).fetch = immer(400, body);
      expect(await meldungVon(requestProof({ wallet: mensch.address } as any))).toBe('');
    }
  });

  test('was die Kette zu Erneuerung und Lebensnachweis sagt', () => {
    sauber(ketteAntwortDeuten({ error: BOESE }).kette_fehler, 300);
    expect(ketteAntwortDeuten({ error: { a: 1 } as unknown as string }).kette_fehler).toBeNull();
    sauber(ketteLebensnachweisDeuten({ error: BOESE }).kette_fehler, 300);
  });

  test('Umzug und Tresor', async () => {
    for (const f of [immer(409, { error: BOESE }), wirft()]) {
      const r = await codeHinterlegen(signer, 'ABCDEFGHJKMNPQRSTVWXYZ01', f, () => JETZT);
      expect(r.ok).toBe(false);
      sauber(r.meldung);
    }
    const seed = new Uint8Array(32).fill(0x11);
    const von = tresorAdresseAusSchluessel(tresorSchluessel(seed).publicKey);
    const f = jest.fn(async (url: string) => (url.includes('/pq/stand') ? antwort(200, { ueberweisung_ab: 1, nonce: '0', guthaben: 9 }) : antwort(400, { error: BOESE })));
    const r = await ausTresorSenden('0x' + 'b2'.repeat(20), 10n ** 18n, { von, seed, fetchFn: f as any });
    expect(r.meldung).toBe('abgelehnt');
    sauber(r.grund);
    sauber(tresorFehler(r).grund, 120);
    // Auch ein Grund, der nicht aus ausTresorSenden kommt.
    sauber(tresorFehler({ meldung: 'abgelehnt', grund: BOESE }).grund, 120);
  });

  test('Knoten binden: die Ablehnung beim Knoten und die des Registers', async () => {
    const knoten = ethers.Wallet.createRandom();
    const b = { adresse: knoten.address.toLowerCase(), wallet: mensch.address.toLowerCase(), beweis: await knoten.signMessage(knotenNachweisNachricht(mensch.address)) };
    const anfrage = {
      signing_address: b.adresse, wallet: b.wallet, beweis: b.beweis, ip: '203.0.113.7', zeit: '2026-10-25T07:00:00Z',
      bindung_zeit: JETZT, bindung_signatur_knoten: await knoten.signMessage(kettenbindungsNachricht(b.adresse, b.wallet, JETZT)),
    };
    const netz = (register: () => any, bindung: () => any) => jest.fn(async (url: string, init?: any) => {
      if (init?.method !== 'POST') return antwort(200, { anfragen: [anfrage] });
      return String(url).endsWith('/validator-bindung') ? bindung() : register();
    }) as any;
    const gut = () => antwort(200, { success: true });
    const nein = () => antwort(400, { error: BOESE });
    const k = await knotenBinden(signer, b, netz(nein, gut), () => JETZT);
    expect(k.fehler).toBe('abgelehnt');
    sauber(k.meldung);
    for (const bindung of [nein, () => { throw new Error(BOESE); }]) {
      const r = await knotenBinden(signer, b, netz(gut, bindung), () => JETZT);
      expect(r).toMatchObject({ ok: true, kette: 'fehlgeschlagen' });
      sauber(r.ketteMeldung, WALLET_MELDUNG_MAX);
    }
    // Die Wallet lehnt die zweite Unterschrift mit ihrem Text ab.
    let n = 0;
    const zweite = { ...signer, signMessage: async (m: string) => { if (++n === 2) throw new Error(BOESE); return mensch.signMessage(m); } };
    const w = await knotenBinden(zweite, b, netz(gut, gut), () => JETZT);
    expect(w).toMatchObject({ ok: true, kette: 'fehlgeschlagen' });
    sauber(w.ketteMeldung, WALLET_MELDUNG_MAX);
    // Eine lange Meldung der Wallet bleibt bis 400 Zeichen zu lesen.
    expect(w.ketteMeldung).toHaveLength(WALLET_MELDUNG_MAX);
  });

  test('als Pruefer bewerben', async () => {
    for (const f of [immer(400, { error: BOESE }), immer(400, { detail: BOESE }), wirft()]) {
      const r = await bewerben(signer, f, () => JETZT, async () => null);
      expect(r.fehler).toBe('abgelehnt');
      sauber(r.meldung);
    }
  });
});

describe('Nr. 158: Text des Coordinators und einer Seite', () => {
  test('Pruefer-Stimme und Dienst-Schluessel', async () => {
    const r = await abstimmen(signer, URL, 'aufnahme', '0x' + 'cd'.repeat(20), immer(500, { detail: BOESE }), () => JETZT, async () => null);
    expect(r.fehler).toBe('coordinator');
    sauber(r.meldung);
    for (const f of [immer(500, { detail: BOESE }), wirft()]) {
      const d = await dienstPQEintragen(mensch.address, URL, f, { seed: new Uint8Array(32).fill(1), zusageHash: 'ab'.repeat(32), jetztS: () => JETZT });
      expect(d.fehler).toBe('nicht_erreichbar');
      sauber(d.meldung);
    }
  });

  test('Altersbuergschaft und gemeinsame Aufnahme', async () => {
    (global as any).fetch = immer(400, { detail: BOESE });
    sauber((await buergen(signer, mensch.address, '0x' + '11'.repeat(20), 'a'.repeat(32), JETZT)).grund, 60);
    (global as any).fetch = jest.fn(async (url: string) => (String(url).endsWith('/zwilling/anfrage') ? antwort(400, { detail: BOESE }) : antwort(200, { status: 'ok', ok: true })));
    // Ohne fehlerMeldung: Schon die Meldung des Fehlers selbst ist begrenzt.
    const m = await zwillingAnfrageAnlegen(mensch.address, 2).then(() => 'kein Fehler', (e) => String(e.message));
    expect(m.startsWith('zwilling_anfrage: ')).toBe(true);
    sauber(m.slice('zwilling_anfrage: '.length), 60);
  });

  test('Anmelden bei einer Seite', async () => {
    const a = { ursprung: 'https://forum.example', nonce: '0123456789abcdef0123456789abcdef', bis: JETZT + 300, rueckweg: '/aequitas/anmelden' };
    for (const feld of ['fehler', 'error']) {
      // Die App liest von einer Seite nur ASCII; die Zeichen kommen als \\uXXXX.
      const roh = JSON.stringify({ ok: false, [feld]: BOESE.slice(0, 500) }).replace(/[^\x20-\x7e]/g, (z) => '\\u' + z.charCodeAt(0).toString(16).padStart(4, '0'));
      const r = await anmelden(signer, a, 1926, { jetzt: JETZT, senden: async () => new Response(roh, { status: 409 }) });
      expect(r).toMatchObject({ ok: false, grund: 'abgelehnt' });
      if (!r.ok) sauber(r.text);
    }
  });
});

test('Nr. 158: Angaben der Vergleichsdienste und des Coordinators in den Testzeilen der Aufnahme', () => {
  const vote = { challenge_checked: true, challenge_type: 'turn_left', challenge_passed: true, challenge_measured_delta: 12.34 } as any;
  expect(aufgabeZeile(vote)).toBe('challenge=turn_left passed=true delta=12.3°');
  const boese = aufgabeZeile({ ...vote, challenge_type: BOESE, challenge_passed: BOESE, challenge_measured_delta: BOESE } as any);
  expect(boese).toBe(`challenge=${ANFANG}${'x'.repeat(60 - ANFANG.length)} passed=${ANFANG}${'x'.repeat(60 - ANFANG.length)} delta=°`);
  expect(vertrauensZeile({ status: 'recorded', trust_score: 0.456, trust_reasons: ['a', 'b'] })).toBe('trust_score=0.46 | a; b');
  expect(vertrauensZeile({ status: 'recorded', trust_score: 1, trust_reasons: [] })).toBe('trust_score=1.00');
  expect(vertrauensZeile({ status: 'recorded', trust_score: 1, trust_reasons: [BOESE, BOESE] })).toBe(`trust_score=1.00 | ${ANFANG}${'x'.repeat(200 - ANFANG.length)}`);
  // Falsche Form: die Seite stuerzt nicht ab.
  expect(vertrauensZeile({ status: 'recorded', trust_score: BOESE, trust_reasons: BOESE } as any)).toBe('trust_score=');
});

test('Nr. 158: Text der Wallet-App steht begrenzt hinter der eigenen Meldung', async () => {
  const kette = { chainId: '0x786', chainName: 'Aequitas Chain', nativeCurrency: {}, rpcUrls: ['https://a.example'], blockExplorerUrls: ['https://a.example'] };
  for (const e of [new Error(BOESE), { code: -32603, message: BOESE }, BOESE]) {
    const m = await meldungVon(walletAufAequitasSchalten(async () => { throw e; }, ['eip155:1'], kette), WALLET_MELDUNG_MAX);
    const kopf = `${NETZ_FEHLT_IN_WALLET} (Wallet: `;
    expect(m.startsWith(`${kopf}Alles gut. Tippe hier x`)).toBe(true);
    expect(m.endsWith('…)')).toBe(true);
    expect(m.length).toBe(kopf.length + 162);
    expect(m).not.toMatch(/[\u0000-\u001f\u200b\u202e]/);
  }
});
