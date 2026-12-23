/**
 * components/PhraseSichern.tsx: Die Phrase steht mit nummerierten Woertern da.
 * Kopiert bleibt sie hoechstens ZWISCHENABLAGE_MS in der Zwischenablage; was die
 * Person inzwischen kopiert hat, bleibt.
 */
import React from 'react';
import { Alert } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockAblage = '';
const mockSchreiben = jest.fn(async (t: string) => void (mockAblage = t));
jest.mock('expo-clipboard', () => ({ setStringAsync: (t: string) => mockSchreiben(t), getStringAsync: async () => mockAblage }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));

import PhraseSichern, { ZWISCHENABLAGE_MS } from '../../components/PhraseSichern';

const PHRASE = Array.from({ length: 12 }, (_, i) => `wort${i + 1}`).join(' ');
const onGesichert = jest.fn();
let r: any;
const mitId = (id: string) => r.root.find((n: any) => n.props?.testID === id && n.props.onPress);
const kopieren = () => act(async () => void (await mitId('phrase-kopieren').props.onPress()));

beforeEach(async () => {
  jest.useFakeTimers();
  mockAblage = '';
  mockSchreiben.mockClear();
  onGesichert.mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => {
    r = TestRenderer.create(<PhraseSichern phrase={PHRASE} warnung="warnung" bestaetigung="gesichert" kopiert="hinweis" gesichert={false} onGesichert={onGesichert} testID="haken" />);
  });
});
afterEach(() => {
  act(() => r.unmount());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('zeigt Warnung und alle Woerter; das Haekchen meldet den neuen Stand', async () => {
  const s = JSON.stringify(r.toJSON());
  for (const w of ['warnung', 'gesichert', ...PHRASE.split(' ')]) expect(s).toContain(`"${w}"`);
  await act(async () => mitId('haken').props.onPress());
  expect(onGesichert.mock.calls).toEqual([[true]]);
});

it('leert die Zwischenablage nach der Frist', async () => {
  await kopieren();
  expect(Alert.alert).toHaveBeenCalledWith('common.copied', 'hinweis');
  await act(async () => void (await jest.advanceTimersByTimeAsync(ZWISCHENABLAGE_MS - 1)));
  expect(mockAblage).toBe(PHRASE);
  await act(async () => void (await jest.advanceTimersByTimeAsync(1)));
  expect(mockAblage).toBe('');
});

it('laesst stehen, was die Person inzwischen kopiert hat', async () => {
  await kopieren();
  mockAblage = 'etwas anderes';
  await act(async () => void (await jest.advanceTimersByTimeAsync(ZWISCHENABLAGE_MS)));
  expect(mockAblage).toBe('etwas anderes');
  expect(mockSchreiben).toHaveBeenCalledTimes(1);
});

it('scheitert das Kopieren, heisst es nicht "Kopiert"', async () => {
  mockSchreiben.mockRejectedValueOnce(new Error('Zwischenablage'));
  await kopieren();
  expect((Alert.alert as jest.Mock).mock.calls).toEqual([['common.failedTryAgain']]);
});
