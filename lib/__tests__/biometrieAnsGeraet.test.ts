// Geraete-ID, bio_hash, offener Kettenschritt und die beiden Merker der
// Biometrie ziehen beim Start auf iOS an das Geraet um
// (biometrieEintraegeAnsGeraet, app/(tabs)/_layout.tsx), auch wenn die App sie
// sonst selten liest. Danach lesen die Funktionen den Wert vom neuen Namen.
// Die Ablage verhaelt sich wie expo-secure-store auf iOS (ein vorhandener
// Eintrag behaelt seine Zugriffsklasse).
jest.mock('expo-secure-store', () => {
  const ablage = new Map<string, { wert: string; opt: unknown }>();
  return {
    __ablage: ablage,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'nur-dieses-geraet',
    getItemAsync: jest.fn(async (k: string) => ablage.get(k)?.wert ?? null),
    setItemAsync: jest.fn(async (k: string, wert: string, opt?: unknown) => {
      const da = ablage.get(k);
      ablage.set(k, { wert, opt: da ? da.opt : opt });
    }),
    deleteItemAsync: jest.fn(async (k: string) => {
      ablage.delete(k);
    }),
  };
});
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(), randomUUID: jest.fn(() => 'neue-id') }));

import * as SecureStore from 'expo-secure-store';
import { biometrieEintraegeAnsGeraet, geloeschtAt, getOrCreateDeviceId, nachgezogenAt, storedBioHash } from '../biometricIdentity';

const ablage = (SecureStore as unknown as { __ablage: Map<string, { wert: string; opt: unknown }> }).__ablage;
const NUR = { keychainAccessible: 'nur-dieses-geraet' };

beforeEach(() => ablage.clear());

it('zieht alle fuenf alten Eintraege an das Geraet um, die Werte bleiben', async () => {
  const alt: Record<string, string> = {
    aequitas_biometric_device_id_v1: 'geraet-1',
    aequitas_bio_hash_v1: '123456789',
    aequitas_offener_kettenschritt_v1: '{}',
    aequitas_biometric_geloescht_v1: '1700000000',
    aequitas_biometric_nachgezogen_v1: '1700000001',
  };
  for (const [k, w] of Object.entries(alt)) ablage.set(k, { wert: w, opt: undefined });
  await biometrieEintraegeAnsGeraet();
  expect(Object.fromEntries(ablage)).toEqual(
    Object.fromEntries(Object.entries(alt).map(([k, w]) => [k + '.geraet', { wert: w, opt: NUR }])),
  );
  expect(await getOrCreateDeviceId()).toBe('geraet-1');
  expect(await storedBioHash()).toBe('123456789');
  expect(await geloeschtAt()).toBe(1700000000);
  expect(await nachgezogenAt()).toBe(1700000001);
});

it('eine neue Geraete-ID entsteht nur am Geraet', async () => {
  expect(await getOrCreateDeviceId()).toBe('neue-id');
  expect([...ablage]).toEqual([['aequitas_biometric_device_id_v1.geraet', { wert: 'neue-id', opt: NUR }]]);
});
