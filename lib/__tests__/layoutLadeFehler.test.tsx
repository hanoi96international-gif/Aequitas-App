/**
 * app/_layout.tsx: Liess sich die gespeicherte Wallet beim Start nicht lesen
 * (ladeFehler aus WalletContext), zeigt die App weder die Einrichtung noch
 * die Tabs, sondern eine Meldung mit "erneut versuchen". Der Kontext ist hier
 * ersetzt; expo-router rendert die Namen der freigegebenen Bildschirme.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockWallet: any;
jest.mock('@/contexts/WalletContext', () => ({
  WalletProvider: ({ children }: any) => children,
  useWallet: () => mockWallet,
}));
jest.mock('@/contexts/LanguageContext', () => ({
  LanguageProvider: ({ children }: any) => children,
  useLanguage: () => ({ t: (k: string) => k, lang: 'de' }),
}));
jest.mock('@/contexts/BindungsanfragenContext', () => ({ BindungsanfragenProvider: ({ children }: any) => children }));
jest.mock('@/lib/walletconnect', () => ({ appKit: null }));
jest.mock('@/lib/globalErrorHandler', () => ({}));
jest.mock('@/components/NetworkSetupOverlay', () => () => null);
jest.mock('@/components/WalletConnectErrorBoundary', () => ({ WalletConnectErrorBoundary: ({ children }: any) => children }));
jest.mock('react-native-reanimated', () => ({}));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('expo-router', () => {
  const { Text } = require('react-native');
  function Stack({ children }: any) {
    return children;
  }
  function Screen({ name }: any) {
    return <Text>{'bildschirm:' + name}</Text>;
  }
  function Protected({ guard, children }: any) {
    return guard ? children : null;
  }
  Stack.Screen = Screen;
  Stack.Protected = Protected;
  return { Stack };
});

import RootLayout from '../../app/_layout';

async function zeigen(): Promise<{ text: string; r: any }> {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<RootLayout />);
  });
  return { text: JSON.stringify(r.toJSON()), r };
}

describe('Start: Ladefehler der Wallet', () => {
  it('Ladefehler: Meldung und Knopf, keine Einrichtung, keine Tabs', async () => {
    const nochmalLaden = jest.fn();
    mockWallet = { hydrating: false, ladeFehler: true, address: null, nochmalLaden };
    const { text, r } = await zeigen();
    expect(text).toContain('common.failedTryAgain');
    expect(text).not.toContain('bildschirm:onboarding');
    expect(text).not.toContain('bildschirm:(tabs)');
    await act(async () => {
      r.root.find((n: any) => n.props?.testID === 'wallet-nochmal-laden' && n.props.onPress).props.onPress();
    });
    expect(nochmalLaden).toHaveBeenCalledTimes(1);
  });

  it('ohne Wallet und ohne Ladefehler: Einrichtung', async () => {
    mockWallet = { hydrating: false, ladeFehler: false, address: null, nochmalLaden: jest.fn() };
    const { text } = await zeigen();
    expect(text).toContain('bildschirm:onboarding');
    expect(text).not.toContain('common.failedTryAgain');
  });

  it('mit Wallet: Tabs', async () => {
    mockWallet = { hydrating: false, ladeFehler: false, address: '0x' + 'ab'.repeat(20), nochmalLaden: jest.fn() };
    const { text } = await zeigen();
    expect(text).toContain('bildschirm:(tabs)');
    expect(text).not.toContain('bildschirm:onboarding');
  });
});
