/**
 * contexts/WalletContext.tsx beim Start: Laesst sich die gespeicherte
 * Adresse nicht lesen oder ist der Eintrag keine Adresse, setzt der Kontext
 * ladeFehler und keine Adresse. Er gibt die Einrichtung so nicht frei, in
 * der eine neue Wallet den vorhandenen Schluessel ersetzen koennte;
 * nochmalLaden liest erneut. Das Log nennt weder den Eintrag noch den Text
 * eines Lesefehlers. Der sichere Speicher ist ein Ersatz je Name.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  canUseBiometricAuthentication: jest.fn(() => false),
  getItemAsync: jest.fn(async (k: string) => mockAblage.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockAblage.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockAblage.delete(k);
  }),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
}));
jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(async () => 2),
  authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
jest.mock('../walletconnect', () => ({
  appKit: null,
  resetWalletConnectStorage: jest.fn(async () => {}),
  useWalletConnect: () => ({}),
}));
jest.mock('../api', () => ({
  getBalance: jest.fn(async () => null),
  getStatus: jest.fn(async () => null),
}));
jest.mock('../../hooks/use-abfrage', () => ({ useAbfrageImVordergrund: () => {} }));
jest.mock('../../contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));

import * as SecureStore from 'expo-secure-store';
import { WalletProvider, useWallet } from '../../contexts/WalletContext';

const ADRESSE = '0x' + 'ab'.repeat(20);
const NAME = 'aequitas_wallet_address_v1';

let stand: { hydrating: boolean; ladeFehler: boolean; address: string | null; nochmalLaden: () => void };
function Zeige() {
  const w = useWallet();
  stand = { hydrating: w.hydrating, ladeFehler: w.ladeFehler, address: w.address, nochmalLaden: w.nochmalLaden };
  return null;
}

async function starten() {
  await act(async () => {
    TestRenderer.create(
      <WalletProvider>
        <Zeige />
      </WalletProvider>,
    );
  });
}

describe('WalletContext beim Start', () => {
  let log: jest.SpyInstance;
  beforeEach(() => {
    mockAblage.clear();
    jest.clearAllMocks();
    log = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  it('Gutfall: gespeicherte Adresse geladen, kein Ladefehler', async () => {
    mockAblage.set(NAME, ADRESSE);
    await starten();
    expect(stand).toMatchObject({ hydrating: false, ladeFehler: false, address: ADRESSE });
  });

  it('ohne Wallet: keine Adresse, kein Ladefehler (Einrichtung)', async () => {
    await starten();
    expect(stand).toMatchObject({ hydrating: false, ladeFehler: false, address: null });
  });

  it('Lesefehler: Ladefehler statt Einrichtung, nochmalLaden liest erneut', async () => {
    mockAblage.set(NAME, ADRESSE);
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund gesperrt'));
    await starten();
    expect(stand).toMatchObject({ hydrating: false, ladeFehler: true, address: null });
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    await act(async () => {
      stand.nochmalLaden();
    });
    expect(stand).toMatchObject({ hydrating: false, ladeFehler: false, address: ADRESSE });
  });

  it('ein Eintrag, der keine Adresse ist: Ladefehler statt Einrichtung, das Log nennt ihn nicht', async () => {
    mockAblage.set(NAME, 'keine-adresse');
    await starten();
    expect(stand).toMatchObject({ hydrating: false, ladeFehler: true, address: null });
    expect(log).toHaveBeenCalled();
    const geloggt = JSON.stringify(log.mock.calls.map((c) => c.map(String)));
    expect(geloggt).not.toContain('keine-adresse');
    expect(geloggt).toContain('Eintrag ist keine Adresse');
  });

  // Fehlertexte von expo-secure-store auf Android nennen den Eintrag (etwa
  // "Could not decrypt the value for key '...' under keychain '...'"). Das
  // Log nennt nur die Art des Fehlers.
  it('Lesefehler, dessen Text den Eintrag nennt: das Log nennt weder den Namen noch den Text', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error(`Could not decrypt the value for key '${NAME}' under keychain 'key_v1'. Caused by: unknown`),
    );
    await starten();
    expect(stand).toMatchObject({ hydrating: false, ladeFehler: true, address: null });
    expect(log).toHaveBeenCalled();
    const geloggt = JSON.stringify(log.mock.calls.map((c) => c.map(String)));
    expect(geloggt).not.toContain('aequitas_wallet');
    expect(geloggt).not.toContain('Could not');
    expect(geloggt).toContain('Lesefehler des sicheren Speichers');
  });
});
