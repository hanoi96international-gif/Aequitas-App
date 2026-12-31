import '@/lib/globalErrorHandler';
import 'react-native-get-random-values';
import { DarkTheme, ThemeProvider, type Theme } from '@react-navigation/native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Text, TouchableOpacity, View } from 'react-native';
import 'react-native-reanimated';

import { theme } from '@/constants/aequitas-theme';
import { WalletProvider, useWallet } from '@/contexts/WalletContext';
import { LanguageProvider, useLanguage } from '@/contexts/LanguageContext';
import { BindungsanfragenProvider } from '@/contexts/BindungsanfragenContext';
import { QuantengeldProvider } from '@/contexts/QuantengeldContext';
import { appKit } from '@/lib/walletconnect';
import { WalletConnectErrorBoundary } from '@/components/WalletConnectErrorBoundary';
import NetworkSetupOverlay from '@/components/NetworkSetupOverlay';

function Navigation() {
  const { hydrating, address, ladeFehler, nochmalLaden } = useWallet();
  const { t } = useLanguage();

  if (hydrating) return null;

  // Liess sich die gespeicherte Wallet beim Start nicht lesen, zeigt die App
  // weder die Einrichtung (eine neue Wallet koennte dort den vorhandenen
  // Schluessel ersetzen) noch die Tabs, sondern diese Meldung. Wie bei
  // hydrating ist der Stack dann noch nicht da.
  if (ladeFehler) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg, justifyContent: 'center', padding: 24 }}>
        <Text style={{ color: theme.text, fontSize: 16, textAlign: 'center', marginBottom: 20 }}>{t('common.failedTryAgain')}</Text>
        <TouchableOpacity testID="wallet-nochmal-laden" onPress={nochmalLaden} style={{ alignSelf: 'center', padding: 14 }}>
          <Text style={{ color: theme.accent, fontWeight: '700' }}>{t('identity.retryBtn')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // FIX (real-device crash: "TypeError: Cannot read property 'ErrorBoundary'
  // of undefined" inside expo-router's ContextNavigator/getQualifiedRouteComponent,
  // production builds only): this used to render an ENTIRELY DIFFERENT set of
  // Stack.Screen children depending on `address` (either just "onboarding", or
  // "(tabs)"+"modal") -- a known expo-router crash class, since the static
  // route manifest built at bundle time expects a stable declared route tree,
  // not one whose children swap out wholesale at runtime. Stack.Protected
  // (expo-router 6+) is the supported fix: every route stays declared,
  // `guard` only gates navigation/redirect behavior.
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!address}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>

      <Stack.Protected guard={!!address}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'Modal', headerShown: true }} />
        <Stack.Screen name="biometric-capture" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen name="knoten-binden" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen name="coordinator-binden" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen name="pruefer" options={{ headerShown: false }} />
        <Stack.Screen name="quantengeld" options={{ headerShown: false }} />
        <Stack.Screen name="bezahlen" options={{ headerShown: false }} />
        <Stack.Screen name="empfangen" options={{ headerShown: false }} />
        <Stack.Screen name="quanten-token" options={{ headerShown: false }} />
        <Stack.Screen name="quanten-ausgabe" options={{ headerShown: false }} />
        <Stack.Screen name="umzug" options={{ headerShown: false }} />
        <Stack.Screen name="wiederherstellungscode" options={{ headerShown: false }} />
        <Stack.Screen name="quantenschutz" options={{ headerShown: false }} />
        <Stack.Screen name="tresor" options={{ headerShown: false }} />
        <Stack.Screen name="schluessel-wiederherstellen" options={{ headerShown: false }} />
        <Stack.Screen name="wallet-holen" options={{ headerShown: false }} />
        <Stack.Screen name="unternehmen" options={{ headerShown: false }} />
        <Stack.Screen name="verzeichnis" options={{ headerShown: false }} />
        <Stack.Screen name="mitbestimmung" options={{ headerShown: false }} />
        <Stack.Screen name="anmelden" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen name="alter-buergen" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen name="zwilling" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen name="zwilling-bestaetigen" options={{ presentation: 'modal', headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}

// Immer dunkel, in den Farben der Website (aequitas.digital). Vorher hing das
// am Systemmodus: im hellen Modus lag der weisse Navigations-Hintergrund
// zwischen den dunklen Bildschirmen und blitzte bei jedem Wechsel auf.
const navTheme: Theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: theme.accent,
    background: theme.bg,
    card: theme.bg,
    text: theme.text,
    border: theme.border,
    notification: theme.red,
  },
};

function AppShell() {
  return (
    <ThemeProvider value={navTheme}>
      <Navigation />
      <NetworkSetupOverlay />
      <StatusBar style="light" />
    </ThemeProvider>
  );
}

export default function RootLayout() {
  const content = (
    <LanguageProvider>
      <WalletProvider>
        <BindungsanfragenProvider>
          <QuantengeldProvider>
            <AppShell />
          </QuantengeldProvider>
        </BindungsanfragenProvider>
      </WalletProvider>
    </LanguageProvider>
  );

  // Lazily required, not statically imported at the top of this file — see
  // lib/walletconnect.ts's own comment on appKit for why: this is the ROOT
  // route expo-router loads first, before any error boundary exists, so a
  // top-level `import { AppKit, AppKitProvider } from '@reown/...'` here
  // crashed the entire app on launch if that SDK ever threw during its own
  // module evaluation. By the time appKit is truthy, this require() has
  // already succeeded once (inside walletconnect.ts's own try/catch), so
  // this just returns the cached module.
  if (appKit) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppKit, AppKitProvider } = require('@reown/appkit-react-native');
    return (
      <AppKitProvider instance={appKit}>
        {content}
        <WalletConnectErrorBoundary>
          <AppKit />
        </WalletConnectErrorBoundary>
      </AppKitProvider>
    );
  }
  return content;
}
