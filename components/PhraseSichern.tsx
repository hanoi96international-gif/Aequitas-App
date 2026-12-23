// Zeigt eine eben erzeugte Phrase zum Aufschreiben: die Warnung, die Woerter
// mit Nummern, das Kopieren und das Haekchen "gesichert". Fuer die Seed-Phrase
// der Wallet (app/onboarding.tsx) und die eigene Phrase des Tresors
// (app/tresor.tsx). Die Komponente speichert die Phrase nicht.
import React from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';

/** So lange bleibt eine kopierte Phrase in der Zwischenablage. */
export const ZWISCHENABLAGE_MS = 45_000;

/**
 * Kopiert die Phrase und leert die Zwischenablage nach ZWISCHENABLAGE_MS, wenn
 * dann noch genau sie darin steht: Andere Apps koennen die Zwischenablage
 * lesen, und was die Person inzwischen kopiert hat, bleibt.
 */
async function kopieren(phrase: string): Promise<void> {
  await Clipboard.setStringAsync(phrase);
  setTimeout(async () => {
    try {
      if ((await Clipboard.getStringAsync()) === phrase) await Clipboard.setStringAsync('');
    } catch {
      // Nur ein Versuch.
    }
  }, ZWISCHENABLAGE_MS);
}

export default function PhraseSichern(props: {
  phrase: string;
  warnung: string;
  /** Text am Haekchen. */
  bestaetigung: string;
  gesichert: boolean;
  onGesichert: (an: boolean) => void;
  /** Text nach dem Kopieren, unter "Kopiert". */
  kopiert?: string;
  /** testID des Haekchens. */
  testID: string;
}) {
  const { t } = useLanguage();
  const { phrase, gesichert } = props;
  return (
    <View>
      <View style={S.warnung}>
        <Text style={S.warnText}>{props.warnung}</Text>
      </View>
      <View style={S.woerter}>
        {phrase.split(' ').map((wort, i) => (
          <View key={i} style={S.wort}>
            <Text style={S.nummer}>{i + 1}</Text>
            <Text style={S.wortText}>{wort}</Text>
          </View>
        ))}
      </View>
      <TouchableOpacity
        style={S.kopieren}
        onPress={async () => {
          try {
            await kopieren(phrase);
            Alert.alert(t('common.copied'), props.kopiert);
          } catch {
            Alert.alert(t('common.failedTryAgain'));
          }
        }}
        activeOpacity={0.8}
        accessibilityRole="button"
        testID="phrase-kopieren"
      >
        <Text style={S.kopierenText}>{t('onboarding.copyToClipboard')}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        testID={props.testID}
        style={S.zeile}
        onPress={() => props.onGesichert(!gesichert)}
        activeOpacity={0.8}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: gesichert }}
      >
        <View style={[S.kasten, gesichert && S.kastenAn]}>{gesichert ? <Text style={S.haken}>✓</Text> : null}</View>
        <Text style={S.zeileText}>{props.bestaetigung}</Text>
      </TouchableOpacity>
    </View>
  );
}

const S = StyleSheet.create({
  warnung: { backgroundColor: 'rgba(245,165,36,0.06)', borderWidth: 1, borderColor: 'rgba(245,165,36,0.2)', borderRadius: theme.radiusSm, padding: 12, marginBottom: 16 },
  warnText: { color: theme.gold, fontSize: 12, lineHeight: 18 },
  woerter: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  wort: { flexDirection: 'row', alignItems: 'center', backgroundColor: theme.card2, borderWidth: 1, borderColor: theme.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, gap: 6, width: '31%' },
  nummer: { color: theme.muted, fontSize: 10 },
  wortText: { color: theme.text, fontSize: 13, fontWeight: '600' },
  kopieren: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 15, alignItems: 'center', marginTop: 12 },
  kopierenText: { color: theme.text, fontSize: 12, letterSpacing: 1.5 },
  zeile: { flexDirection: 'row', alignItems: 'center', marginTop: 18, gap: 10 },
  kasten: { width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: theme.borderStrong, alignItems: 'center', justifyContent: 'center' },
  kastenAn: { backgroundColor: theme.purple, borderColor: theme.purple },
  haken: { color: '#fff', fontWeight: 'bold', fontSize: 13 },
  zeileText: { color: theme.text, fontSize: 12, flex: 1 },
});
