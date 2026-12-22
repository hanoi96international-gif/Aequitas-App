/**
 * app/(tabs)/identity.tsx, Weg ueber das Geraetegeheimnis: Meldet
 * getDeviceIdentity GeheimnisWegFehler (Geheimnis nach einer Aenderung der
 * Biometrie nicht mehr lesbar), zeigt die Seite eine Rueckfrage mit eigenem
 * Knopf. Nur dieser Knopf ruft getDeviceIdentity mit { neuAnlegen: true }
 * auf; "Menschlichkeit nachweisen" und "Erneut versuchen" nie. Andere Fehler
 * zeigen keine Rueckfrage, auch nicht mit demselben Text. lib/identity.ts ist ersetzt; was getDeviceIdentity
 * mit den Optionen tut, pruefen identitaetSchluessel.test.ts.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockGetDeviceIdentity = jest.fn();
const mockProveAndRegister = jest.fn();
const mockCheck = jest.fn();
jest.mock('@/lib/identity', () => ({
  GeheimnisWegFehler: class extends Error {
    constructor() {
      super('GEHEIMNIS_WEG (Attrappe)');
    }
  },
  getDeviceIdentity: (...a: unknown[]) => mockGetDeviceIdentity(...a),
  checkAlreadyRegistered: (...a: unknown[]) => mockCheck(...a),
  proveAndRegister: (...a: unknown[]) => mockProveAndRegister(...a),
}));
jest.mock('@/lib/config', () => ({ BIOMETRIC_ENABLED: false, ALLOW_DEVICE_SECRET_REGISTER: true }));
jest.mock('@/contexts/WalletContext', () => ({
  useWallet: () => ({
    address: '0x' + 'ab'.repeat(20),
    signer: { address: '0x' + 'ab'.repeat(20) },
    balance: { is_human: false, balance: 0 },
    refreshBalance: jest.fn(),
  }),
}));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/hooks/use-abfrage', () => ({ useAbfrage: () => false }));
jest.mock('@/lib/biometricIdentity', () => ({
  storedBioHash: jest.fn(async () => null),
  nachgezogenAt: jest.fn(async () => null),
  geloeschtAt: jest.fn(async () => null),
  deleteEnrollment: jest.fn(),
  zwillingWegAbgeschaltet: jest.fn(() => true),
}));
jest.mock('@/lib/api', () => ({
  getBalance: jest.fn(async () => null),
  staffelEingesprochen: jest.fn(() => false),
  staffelErneuerungAb: jest.fn(() => null),
  staffelFreiAb: jest.fn(() => null),
  staffelZweitpruefungFaellig: jest.fn(() => false),
}));
jest.mock('@/lib/tresor', () => ({ tresorAdresse: jest.fn(async () => null) }));
jest.mock('@/components/UmzugKarten', () => ({ UmzugIdentitaet: () => null }));
jest.mock('@/components/QuantenschutzKarte', () => ({ QuantenschutzKarte: () => null }));
jest.mock('@/components/AlterNachholen', () => ({ AlterNachholen: () => null }));
jest.mock('@/components/Lebensnachweis', () => ({ LebensnachweisKarte: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: ({ children }: any) => children }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

import Identity from '../../app/(tabs)/identity';

const { GeheimnisWegFehler } = jest.requireMock('@/lib/identity');
const GEHEIMNIS_WEG = 'GEHEIMNIS_WEG (Attrappe)';

async function zeigen(): Promise<any> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Identity />);
  });
  return r;
}

function text(r: any): string {
  return JSON.stringify(r.toJSON());
}

function knopf(r: any, id: string): any {
  return r.root.findAll((n: any) => n.props?.testID === id && n.props.onPress)[0];
}

async function druecken(r: any, id: string) {
  await act(async () => {
    knopf(r, id).props.onPress({ nativeEvent: {} });
  });
}

beforeEach(() => {
  mockGetDeviceIdentity.mockReset();
  mockProveAndRegister.mockReset();
  mockCheck.mockReset().mockResolvedValue({ registered: true, is_human: true });
});

describe('Seite Identitaet: Geraetegeheimnis nicht mehr lesbar', () => {
  it('Rueckfrage mit eigenem Knopf; erst dieser legt ein neues Geheimnis an', async () => {
    mockGetDeviceIdentity.mockRejectedValue(new GeheimnisWegFehler());
    const r = await zeigen();
    await druecken(r, 'menschsein-beweisen');
    expect(mockGetDeviceIdentity).toHaveBeenLastCalledWith({ neuAnlegen: false });
    expect(text(r)).toContain('identity.geheimnisWeg');
    expect(text(r)).toContain('identity.geheimnisNeuBtn');
    expect(text(r)).not.toContain(GEHEIMNIS_WEG);

    // Missbrauch: "Erneut versuchen" legt kein neues an, die Rueckfrage bleibt.
    await druecken(r, 'menschsein-nochmal');
    expect(mockGetDeviceIdentity).toHaveBeenLastCalledWith({ neuAnlegen: false });
    expect(text(r)).toContain('identity.geheimnisNeuBtn');

    mockGetDeviceIdentity.mockResolvedValue({ bio: '1', salt: '2' });
    await druecken(r, 'geheimnis-neu');
    expect(mockGetDeviceIdentity).toHaveBeenLastCalledWith({ neuAnlegen: true });
    expect(mockGetDeviceIdentity).toHaveBeenCalledTimes(3);
    expect(text(r)).not.toContain('identity.geheimnisNeuBtn');
  });

  it('ein anderer Fehler zeigt keine Rueckfrage', async () => {
    mockGetDeviceIdentity.mockRejectedValue(new Error('Authentifizierung erforderlich'));
    const r = await zeigen();
    await druecken(r, 'menschsein-beweisen');
    expect(text(r)).toContain('identity.retryBtn');
    expect(text(r)).not.toContain('identity.geheimnisNeuBtn');
    expect(knopf(r, 'geheimnis-neu')).toBeUndefined();
    expect(mockGetDeviceIdentity).toHaveBeenCalledWith({ neuAnlegen: false });
  });

  it('Missbrauch: ein Knoten antwortet mit genau diesem Text und loest die Rueckfrage nicht aus', async () => {
    mockGetDeviceIdentity.mockResolvedValue({ bio: '1', salt: '2' });
    mockCheck.mockResolvedValue({ registered: false });
    mockProveAndRegister.mockResolvedValue({ success: false, message: GEHEIMNIS_WEG });
    const r = await zeigen();
    await druecken(r, 'menschsein-beweisen');
    expect(mockProveAndRegister).toHaveBeenCalledTimes(1);
    expect(text(r)).toContain(GEHEIMNIS_WEG);
    expect(text(r)).not.toContain('identity.geheimnisNeuBtn');
    expect(knopf(r, 'geheimnis-neu')).toBeUndefined();
  });
});
