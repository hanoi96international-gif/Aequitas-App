/**
 * app/(tabs)/identity.tsx, Weg ueber das Geraetegeheimnis: Meldet
 * getDeviceIdentity GEHEIMNIS_WEG (Geheimnis nach einer Aenderung der
 * Biometrie nicht mehr lesbar), zeigt die Seite eine Rueckfrage mit eigenem
 * Knopf. Nur dieser Knopf ruft getDeviceIdentity mit { neuAnlegen: true }
 * auf; "Menschlichkeit nachweisen" und "Erneut versuchen" nie. Andere Fehler
 * zeigen keine Rueckfrage. lib/identity.ts ist ersetzt; was getDeviceIdentity
 * mit den Optionen tut, pruefen identitaetSchluessel.test.ts.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockGetDeviceIdentity = jest.fn();
jest.mock('@/lib/identity', () => ({
  GEHEIMNIS_WEG: 'GEHEIMNIS_WEG (Attrappe)',
  getDeviceIdentity: (...a: unknown[]) => mockGetDeviceIdentity(...a),
  checkAlreadyRegistered: jest.fn(async () => ({ registered: true, is_human: true })),
  proveAndRegister: jest.fn(),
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
});

describe('Seite Identitaet: Geraetegeheimnis nicht mehr lesbar', () => {
  it('Rueckfrage mit eigenem Knopf; erst dieser legt ein neues Geheimnis an', async () => {
    mockGetDeviceIdentity.mockRejectedValue(new Error(GEHEIMNIS_WEG));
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
});
