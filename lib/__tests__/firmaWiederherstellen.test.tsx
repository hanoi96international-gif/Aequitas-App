/**
 * app/unternehmen.tsx: Beim Wiederherstellen heisst es nur dann "Phrase
 * falsch", wenn ausPhrase die Phrase nicht annimmt. Scheitert die Abfrage der
 * Kette oder das Speichern auf dem Geraet, kommt die Meldung zum Wiederholen.
 * Ein Konto, das kein Unternehmen ist, wird nicht gespeichert; im Gutfall
 * steht das Unternehmen danach in der Liste. Nur im Gutfall laeuft fertig()
 * und liest die Liste neu. Scheitert die Abfrage, ist das Konto kein
 * Unternehmen oder scheitert schon das Schreiben des Schluessels, liest beim
 * Druecken niemand die Liste. Beim Anmelden zeigt PhraseSichern die neue
 * Phrase, nie als markierbaren Text.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockAblage = new Map<string, string>();
let mockSigner: any = null;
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
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => ({ address: mockSigner?.address ?? null, signer: mockSigner }) }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/api', () => ({ getWirtschaftKonto: jest.fn(), postUnternehmen: jest.fn() }));
jest.mock('@/components/Kasse', () => ({ Kasse: () => null }));
jest.mock('phrasen-schutz', () => ({ kopieren: jest.fn(async () => undefined), leerenWennNoch: jest.fn(async () => 'geleert'), verbergen: jest.fn(async () => undefined) }));

import * as SecureStore from 'expo-secure-store';
import { getWirtschaftKonto } from '@/lib/api';
import Unternehmen from '../../app/unternehmen';
import PhraseSichern from '../../components/PhraseSichern';
import PhraseVerborgen from '../../components/PhraseVerborgen';

const PHRASE = 'test test test test test test test test test test test junk';

// Lesezugriffe auf die Liste der Unternehmen (fertig() liest sie neu,
// speichern liest sie vor dem Schreiben) und ihre Zahl beim letzten Druecken.
const listenLesungen = () =>
  (SecureStore.getItemAsync as jest.Mock).mock.calls.filter(([k]) => String(k).startsWith('aequitas_unternehmen_v1')).length;
let listeBeimDruecken = 0;

// Wartet, bis die Liste geladen ist, gibt die Phrase ein, drueckt
// "Wiederherstellen" und gibt den gerenderten Baum als Text zurueck.
async function wiederherstellen(phrase: string): Promise<string> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Unternehmen />);
  });
  const mit = (id: string, prop: string) => r.root.findAll((n: any) => n.props?.testID === id && n.props[prop])[0];
  for (let i = 0; i < 20 && !mit('firma-phrase', 'onChangeText'); i++) {
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 0));
    });
  }
  await act(async () => {
    mit('firma-phrase', 'onChangeText').props.onChangeText(phrase);
  });
  // Schutz vor Bildschirmfotos neben dem Feld.
  expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(1);
  // Tastaturen sollen die Phrase weder pruefen noch vorschlagen.
  expect(mit('firma-phrase', 'onChangeText').props).toMatchObject({ autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off', spellCheck: false, importantForAutofill: 'no' });
  const vorher = listenLesungen();
  await act(async () => {
    await mit('firma-wiederherstellen', 'onPress').props.onPress();
  });
  listeBeimDruecken = listenLesungen() - vorher;
  // Der Schutz steht genau so lange da wie das Feld.
  expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(mit('firma-phrase', 'onChangeText') ? 1 : 0);
  return JSON.stringify(r.toJSON());
}

describe('Unternehmen wiederherstellen: Meldung', () => {
  beforeEach(() => {
    mockAblage.clear();
    jest.clearAllMocks();
    (getWirtschaftKonto as jest.Mock).mockReset();
  });

  it('falsche Phrase: "Phrase falsch", keine Abfrage', async () => {
    const text = await wiederherstellen('eins zwei drei');
    expect(text).toContain('firma.phraseFalsch');
    expect(text).not.toContain('common.failedTryAgain');
    expect(getWirtschaftKonto).not.toHaveBeenCalled();
  });

  it('Kette nicht erreichbar: Meldung zum Wiederholen, nicht "Phrase falsch"', async () => {
    (getWirtschaftKonto as jest.Mock).mockRejectedValueOnce(new Error('Network request failed'));
    const text = await wiederherstellen(PHRASE);
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('firma.phraseFalsch');
    expect(listeBeimDruecken).toBe(0);
  });

  it('Gutfall: keine Meldung, Schluessel und Liste gespeichert, die Liste zeigt das Unternehmen', async () => {
    // Nach dem Wiederherstellen fragt auch der Kopf des Unternehmens das Konto ab.
    (getWirtschaftKonto as jest.Mock).mockResolvedValue({ art: 'unternehmen', name: 'Laden' });
    const text = await wiederherstellen(PHRASE);
    expect(text).not.toContain('firma.phraseFalsch');
    expect(text).not.toContain('common.failedTryAgain');
    expect(text).not.toContain('firma.keinUnternehmen');
    expect([...mockAblage.keys()].some((k) => k.startsWith('aequitas_unternehmen_v1'))).toBe(true);
    expect(text).toContain('Laden');
    expect(text).not.toContain('firma.phraseEingeben');
  });

  it('kein Unternehmen: eigene Meldung, nichts gespeichert', async () => {
    (getWirtschaftKonto as jest.Mock).mockResolvedValue({ art: 'frei' });
    const text = await wiederherstellen(PHRASE);
    expect(text).toContain('firma.keinUnternehmen');
    expect(text).not.toContain('firma.phraseFalsch');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(listeBeimDruecken).toBe(0);
  });

  it('Speichern scheitert: Meldung zum Wiederholen, nicht "Phrase falsch"', async () => {
    (getWirtschaftKonto as jest.Mock).mockResolvedValueOnce({ art: 'unternehmen', name: 'Laden' });
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Schluesselbund voll'));
    const text = await wiederherstellen(PHRASE);
    expect(getWirtschaftKonto).toHaveBeenCalledTimes(1);
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('firma.phraseFalsch');
    expect(listeBeimDruecken).toBe(0);
  });
});

// Die neue Phrase zeigt PhraseSichern: Kopieren nur ueber den Knopf, der die
// Kopie schuetzt. Als markierbarer Text landete sie ohne Kennzeichen und ohne
// Ablauf in der Zwischenablage. Ganz, in einem Text, steht sie nirgends.
describe('Unternehmen anmelden: die neue Phrase', () => {
  it('Missbrauch: kein markierbarer Text; eroeffnen geht erst nach dem Haekchen', async () => {
    mockAblage.clear();
    mockSigner = { address: '0x' + '11'.repeat(20), signMessage: jest.fn() };
    let r: any;
    await act(async () => {
      r = TestRenderer.create(<Unternehmen />);
    });
    await act(async () => new Promise<void>((ok) => setImmediate(ok)));
    const knopf = (text: string) => r.root.findAll((n: any) => typeof n.type !== 'string' && n.props?.onPress && n.findAll((m: any) => m.type === 'Text' && m.props.children === text).length > 0)[0];
    await act(async () => {
      r.root.findAll((n: any) => n.props?.placeholder === 'firma.name' && n.props.onChangeText)[0].props.onChangeText('Laden');
    });
    await act(async () => knopf('firma.weiter').props.onPress());
    expect(r.root.findAllByType(PhraseSichern)).toHaveLength(1);
    const { phrase, warnung } = r.root.findByType(PhraseSichern).props;
    expect(phrase.split(' ')).toHaveLength(12);
    expect(warnung).toBe('firma.phraseHinweis');
    expect(r.root.findAll((n: any) => n.props?.selectable === true)).toHaveLength(0);
    const texte = r.root.findAll((n: any) => typeof n.type === 'string').flatMap((n: any) => [[n.props.children].flat(9).filter((k) => typeof k !== 'object').join(''), n.props.value, n.props.accessibilityLabel]);
    expect(texte).toContain(phrase.split(' ')[0]);
    expect(texte.filter((x: any) => String(x).includes(phrase))).toEqual([]);
    expect(knopf('firma.eroeffnenBtn').props.disabled).toBe(true);
    await act(async () => r.root.findAll((n: any) => n.props?.testID === 'firma-phrase-bestaetigt' && n.props.onPress)[0].props.onPress());
    expect(knopf('firma.eroeffnenBtn').props.disabled).toBe(false);
    act(() => r.unmount());
    mockSigner = null;
  });
});
