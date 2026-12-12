// Ablage wie der sichere Speicher: ein Wert je Name. Ein Name in mockKlemmt
// laesst sich nicht loeschen, ohne dass das Loeschen einen Fehler meldet (wie
// auf iOS, wenn SecItemDelete scheitert).
const mockAblage = new Map<string, string>();
const mockKlemmt = new Set<string>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => false),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockAblage.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    if (!mockKlemmt.has(k)) mockAblage.delete(k);
  }),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
}));

// wallet.ts uses ensureDeviceAuthentication() (lib/geraetesperre.ts) as a
// supplementary gate for the case where SecureStore's own biometric prompt
// is unavailable -- which is exactly the case the mock above sets up
// (canUseBiometricAuthentication returns false), so every test here runs
// through it. Unmocked, the real module has no native backing under Jest:
// getEnrolledLevelAsync() resolves to undefined, which does not equal
// SecurityLevel.NONE, so the gate keeps going and authenticateAsync() --
// also undefined -- is dereferenced for .success. That is what failed five
// tests, in the gate rather than in anything they assert.
//
// Enrolled + successful is the right default: it is the path where the gate
// lets the caller through, leaving each test to exercise the key handling it
// was written for. A test that wants the refusal can override authenticateAsync.
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 2),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));

// importWallet mit einer Phrase und persistMnemonic stossen pqSpaeterMerken
// an (lib/wallet.ts): Nach setTimeout(0) leitet pqHashMerken den ML-DSA-
// Schluessel ab und schreibt seinen Hash in den sicheren Speicher. Echt liefe
// das nach dem Test weiter, auch nach dem Ende dieser Datei; Jest meldete
// dann einen Import nach dem Abbau der Umgebung, und ein einzelner Lauf
// endete mit Code 1. Hier ersetzt mockPqHashMerken die Funktion, und die
// Tests pruefen nur den Aufruf. Die Ableitung prueft lib/__tests__/pq.test.ts.
const mockPqHashMerken = jest.fn<Promise<void>, [string, string]>(async () => {});
jest.mock('../pq', () => ({
  ...jest.requireActual('../pq'),
  pqHashMerken: (phrase: string, wallet: string) => mockPqHashMerken(phrase, wallet),
}));

// Laesst den Timer von pqSpaeterMerken laufen. Auch nach jedem Test, damit ein
// Aufruf aus einem Test nicht erst im naechsten ankommt.
const nachDemTimer = () => new Promise<void>((fertig) => setTimeout(fertig, 0));
afterEach(nachDemTimer);

import * as SecureStore from 'expo-secure-store';
import { ethers } from 'ethers';
import { Platform } from 'react-native';
import {
  ADRESSE_UNLESBAR,
  deleteWallet,
  EINGABE_UNGUELTIG,
  entsperrterSchluessel,
  generateMnemonic,
  getStoredAddress,
  importWallet,
  lockWallet,
  persistMnemonic,
  signMessage,
  unlockWallet,
  WALLET_VORHANDEN,
} from '../wallet';

describe('generateMnemonic', () => {
  it('produces a 12-word BIP39 mnemonic', () => {
    const mnemonic = generateMnemonic();
    expect(mnemonic.trim().split(/\s+/)).toHaveLength(12);
  });

  it('produces a different mnemonic on each call', () => {
    expect(generateMnemonic()).not.toBe(generateMnemonic());
  });
});

describe('importWallet', () => {
  // Jeder Fall beginnt auf einem Geraet ohne Wallet: persistWallet
  // ueberschreibt keine (Faelle unten).
  beforeEach(() => {
    jest.clearAllMocks();
    mockAblage.clear();
  });

  it('recognizes a 12-word phrase as a mnemonic and derives the matching address', async () => {
    const mnemonic = generateMnemonic();
    const { address } = await importWallet(mnemonic);
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(SecureStore.setItemAsync).toHaveBeenCalled();
  });

  it('recognizes a 0x-prefixed hex string as a raw private key, not a mnemonic', async () => {
    // A syntactically valid 32-byte private key that is NOT 12+ words.
    const privateKey = '0x' + '11'.repeat(32);
    const { address } = await importWallet(privateKey);
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it('recognizes a bare (no 0x prefix) hex private key the same way', async () => {
    const withPrefix = await importWallet('0x' + '22'.repeat(32));
    mockAblage.clear();
    const withoutPrefix = await importWallet('22'.repeat(32));
    expect(withoutPrefix.address).toBe(withPrefix.address);
  });

  it('rejects fewer than 12 space-separated words as neither a valid mnemonic nor a valid key', async () => {
    await expect(importWallet('only three words')).rejects.toThrow();
  });

  it('ungueltige Eingabe: feste Meldung ohne die Eingabe, nichts gespeichert', async () => {
    mockAblage.clear();
    const eingaben = [
      'only three words',
      'zwoelf woerter die keine gueltige phrase sind eins zwei drei vier fuenf',
      '0x' + 'zz'.repeat(32),
    ];
    for (const e of eingaben) {
      await expect(importWallet(e)).rejects.toThrow(new Error(EINGABE_UNGUELTIG));
    }
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(mockAblage.size).toBe(0);
  });

  it('scheitert das Speichern, kommt dieser Fehler an, nicht EINGABE_UNGUELTIG', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund voll'));
    await expect(importWallet('0x' + '11'.repeat(32))).rejects.toThrow(new Error('Schluesselbund voll'));
  });
});

// Testbefund vom 11.12.: Den Hash des ML-DSA-Schluessels merkt die App nur
// zu einer Phrase und erst nach dem Speichern der Wallet, im Timer danach.
describe('Hash des ML-DSA-Schluessels merken', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAblage.clear();
  });

  it('importWallet mit einer Phrase: erst nach dem Timer, mit Phrase und Adresse', async () => {
    const phrase = generateMnemonic();
    const { address } = await importWallet('  ' + phrase + '  ');
    expect(mockPqHashMerken).not.toHaveBeenCalled();
    await nachDemTimer();
    expect(mockPqHashMerken).toHaveBeenCalledTimes(1);
    expect(mockPqHashMerken).toHaveBeenCalledWith(phrase, address);
  });

  it('persistMnemonic: erst nach dem Timer, mit Phrase und Adresse', async () => {
    const phrase = generateMnemonic();
    const { address } = await persistMnemonic(phrase);
    expect(mockPqHashMerken).not.toHaveBeenCalled();
    await nachDemTimer();
    expect(mockPqHashMerken).toHaveBeenCalledTimes(1);
    expect(mockPqHashMerken).toHaveBeenCalledWith(phrase, address);
  });

  it('privater Schluessel: kein Hash', async () => {
    await importWallet('0x' + '11'.repeat(32));
    await nachDemTimer();
    expect(mockPqHashMerken).not.toHaveBeenCalled();
  });

  it('scheitert das Speichern, kein Hash', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund voll'));
    await expect(importWallet(generateMnemonic())).rejects.toThrow(new Error('Schluesselbund voll'));
    mockAblage.clear();
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund voll'));
    await expect(persistMnemonic(generateMnemonic())).rejects.toThrow(new Error('Schluesselbund voll'));
    await nachDemTimer();
    expect(mockPqHashMerken).not.toHaveBeenCalled();
  });

  it('steht schon eine Wallet (WALLET_VORHANDEN), kein Hash', async () => {
    await importWallet('0x' + '44'.repeat(32));
    await expect(importWallet(generateMnemonic())).rejects.toThrow(new Error(WALLET_VORHANDEN));
    await expect(persistMnemonic(generateMnemonic())).rejects.toThrow(new Error(WALLET_VORHANDEN));
    await nachDemTimer();
    expect(mockPqHashMerken).not.toHaveBeenCalled();
  });
});

// Befund vom 09.12.: Nach einem Lesefehler beim Start zeigte die App die
// Einrichtung, und eine neue Wallet ersetzte dort den vorhandenen Schluessel.
describe('keine Wallet ueberschreiben', () => {
  const ALT = '0x' + '44'.repeat(32);
  const NEU = '0x' + '55'.repeat(32);
  beforeEach(() => {
    jest.clearAllMocks();
    mockAblage.clear();
  });

  it('steht schon eine Adresse, schreiben Import und Anlegen nichts und melden WALLET_VORHANDEN', async () => {
    const alt = await importWallet(ALT);
    const vorher = new Map(mockAblage);
    (SecureStore.setItemAsync as jest.Mock).mockClear();
    await expect(importWallet(NEU)).rejects.toThrow(new Error(WALLET_VORHANDEN));
    await expect(persistMnemonic(generateMnemonic())).rejects.toThrow(new Error(WALLET_VORHANDEN));
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(mockAblage).toEqual(vorher);
    expect(await getStoredAddress()).toBe(alt.address);
  });

  it('Lesefehler der Adresse, dann Anlegen: nichts geschrieben, der Fehler kommt an', async () => {
    await importWallet(ALT);
    const vorher = new Map(mockAblage);
    (SecureStore.setItemAsync as jest.Mock).mockClear();
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund gesperrt'));
    await expect(persistMnemonic(generateMnemonic())).rejects.toThrow(new Error('Schluesselbund gesperrt'));
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(mockAblage).toEqual(vorher);
  });

  it('getStoredAddress: ein Eintrag, der keine Adresse ist, wirft ohne ihn zu nennen; keiner heisst null', async () => {
    expect(await getStoredAddress()).toBeNull();
    for (const kaputt of ['', 'keine-adresse', '0x' + 'ab'.repeat(19), '0x' + 'zz'.repeat(20)]) {
      mockAblage.clear();
      mockAblage.set('aequitas_wallet_address_v1', kaputt);
      await expect(getStoredAddress()).rejects.toThrow(new Error(ADRESSE_UNLESBAR));
    }
  });
});

describe('signMessage', () => {
  const PRIVATE_KEY = '0x' + '33'.repeat(32);

  beforeEach(async () => {
    jest.clearAllMocks();
    mockAblage.clear();
    mockKlemmt.clear();
    lockWallet();
    // unlockWallet entsperrt nur, wenn der Schluessel zur gespeicherten
    // Adresse gehoert.
    mockAblage.set('aequitas_wallet_secret_v1', PRIVATE_KEY);
    mockAblage.set('aequitas_wallet_address_v1', new ethers.Wallet(PRIVATE_KEY).address);
    await unlockWallet();
  });

  it('signs a plain-text message as UTF-8 (personal_sign semantics)', async () => {
    const sig1 = await signMessage('hello');
    // Re-signing the identical plain-text message must reproduce the exact
    // same signature (deterministic ECDSA) -- a cheap way to confirm the
    // UTF-8 encoding path is stable rather than e.g. accidentally hex
    // -interpreting an ASCII string that happens to contain only hex chars.
    const sig2 = await signMessage('hello');
    expect(sig1).toBe(sig2);
    expect(sig1).toMatch(/^0x[0-9a-fA-F]+$/);
  });

  it('signs an already-hex message as raw bytes, not as its UTF-8 text', async () => {
    const hexMessage = '0x' + 'ab'.repeat(32);
    const hexSig = await signMessage(hexMessage);
    // If the hex/utf8 disambiguation broke and this string were signed as
    // literal UTF-8 text instead of decoded to 32 raw bytes, the resulting
    // signature would differ from signing the actual byte value directly.
    const plainTextSig = await signMessage('some unrelated plain text');
    expect(hexSig).not.toBe(plainTextSig);
    expect(hexSig).toMatch(/^0x[0-9a-fA-F]+$/);
  });
});

// Wallet entfernen: Scheitert ein Loeschen, wirft deleteWallet, damit die
// Wallet angezeigt bleibt. Den entsperrten Schluessel vergisst es trotzdem.
describe('deleteWallet', () => {
  const PRIVATE_KEY = '0x' + '44'.repeat(32);
  // Die Adresse dieses Schluessels: unlockWallet entsperrt sonst nicht.
  const ADRESSE = new ethers.Wallet(PRIVATE_KEY).address;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockAblage.clear();
    mockKlemmt.clear();
    lockWallet();
    // Wie vor dem Umzug: die Adresse noch unter dem alten Namen. unlockWallet
    // liest sie und zieht sie unter iOS dabei auf den neuen Namen um
    // (lib/geraetSpeicher.ts).
    mockAblage.set('aequitas_wallet_secret_v1', PRIVATE_KEY);
    mockAblage.set('aequitas_wallet_address_v1', ADRESSE);
    await unlockWallet();
    expect(entsperrterSchluessel()).not.toBeNull();
    expect(mockAblage.get('aequitas_wallet_address_v1.geraet')).toBe(ADRESSE);
    expect(mockAblage.has('aequitas_wallet_address_v1')).toBe(false);
  });
  afterEach(() => mockKlemmt.clear());

  it('loescht im Gutfall Schluessel und Adresse und vergisst den Schluessel', async () => {
    await deleteWallet();
    expect(mockAblage.size).toBe(0);
    expect(entsperrterSchluessel()).toBeNull();
  });

  it('iOS: bleibt die Adresse nach dem Loeschen stehen, wirft es und vergisst den Schluessel', async () => {
    expect(Platform.OS).toBe('ios');
    mockKlemmt.add('aequitas_wallet_address_v1.geraet');
    await expect(deleteWallet()).rejects.toThrow('aequitas_wallet_address_v1.geraet nicht geloescht');
    expect(entsperrterSchluessel()).toBeNull();
    // Die Wallet bleibt sichtbar; ein zweiter Versuch ist moeglich.
    expect(mockAblage.get('aequitas_wallet_address_v1.geraet')).toBe(ADRESSE);
  });

  it('Android: wirft das Loeschen selbst, vergisst es den Schluessel ebenso', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Could not delete'));
      await expect(deleteWallet()).rejects.toThrow('Could not delete');
      expect(entsperrterSchluessel()).toBeNull();
    } finally {
      os.restore();
    }
  });
});

describe('walletLink', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { walletLink } = require('../walletconnect');
  it('takes the wallet app scheme from the session', () => {
    expect(walletLink({ peer: { metadata: { redirect: { native: 'metamask://' } } } })).toBe('metamask://');
  });
  it('refuses web links and other schemes that are not an app jump', () => {
    for (const n of ['https://evil.example', 'http://x', 'javascript:alert(1)', 'intent://x', 'data:text/html,x', '', 'kein-link', 'a'.repeat(300) + '://']) {
      expect(walletLink({ peer: { metadata: { redirect: { native: n } } } })).toBeNull();
    }
    expect(walletLink(undefined)).toBeNull();
    expect(walletLink({ peer: {} })).toBeNull();
  });
});

// Chain-ID-Wechsel 1926 -> 19260930: gesendet wird nur mit der live
// gemeldeten ID (lib/ketteLive.ts), nie ueber einen Provider mit fester ID.
describe('sendeUeberweisung (Chain-ID live)', () => {
  // Ohne RPC-Ersatzadressen: mit ihnen ist der Provider ein FallbackProvider,
  // dessen getNetwork() die echten Knoten nach ihrer Chain-ID fragt -- der
  // Test hinge dann am Netz (im APK-Build sind EXPO_PUBLIC_RPC_FALLBACKS
  // gesetzt: Zeitueberschreitung bzw. "no runners"). Geprueft wird hier nur,
  // mit welcher ID signiert wird.
  let sendeUeberweisung: typeof import('../wallet').sendeUeberweisung;
  jest.isolateModules(() => {
    jest.doMock('../config', () => ({ ...jest.requireActual('../config'), RPC_FALLBACKS: [] }));
    ({ sendeUeberweisung } = require('../wallet'));
  });
  const ZIEL = '0x' + '22'.repeat(20);
  function schluessel() {
    const gesendet: any[] = [];
    const verbunden: any[] = [];
    const s: any = {
      connect: jest.fn((p: any) => {
        verbunden.push(p);
        return { sendTransaction: jest.fn(async (tx: any) => { gesendet.push(tx); return { hash: '0xabc' }; }) };
      }),
    };
    return { s, gesendet, verbunden };
  }

  it('signiert mit der ID, die der Knoten meldet -- vor und nach dem Stichtag', async () => {
    for (const cid of [1926, 19260930]) {
      const { s, gesendet, verbunden } = schluessel();
      await expect(sendeUeberweisung(s, ZIEL, 5n, async () => cid)).resolves.toBe('0xabc');
      expect(gesendet[0]).toEqual({ to: ZIEL, value: 5n, chainId: BigInt(cid) });
      expect((await verbunden[0].getNetwork()).chainId).toBe(BigInt(cid));
    }
  });

  it('Knoten unerreichbar oder fremde ID: nichts wird signiert', async () => {
    for (const lesen of [async () => { throw new Error('Aequitas-Netz nicht bestätigt'); }, async () => 1, async () => 1927, async () => NaN]) {
      const { s, gesendet } = schluessel();
      await expect(sendeUeberweisung(s, ZIEL, 5n, lesen)).rejects.toThrow();
      expect(s.connect).not.toHaveBeenCalled();
      expect(gesendet).toHaveLength(0);
    }
  });

  it('ein entsperrter Schluessel haengt an keinem Provider (kein Senden an der Live-Pruefung vorbei)', async () => {
    const pk = '0x' + '33'.repeat(32);
    mockAblage.clear();
    await importWallet(pk);
    const w = await unlockWallet();
    expect(w.provider).toBeNull();
    await expect(w.sendTransaction({ to: ZIEL, value: 1n })).rejects.toThrow();
    lockWallet();
  });
});
