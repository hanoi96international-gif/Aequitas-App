// Zeigt eine eben erzeugte Phrase zum Aufschreiben: die Warnung, die Woerter
// mit Nummern, das Kopieren und das Haekchen "gesichert" (app/onboarding.tsx,
// app/tresor.tsx, app/unternehmen.tsx).
// Die Komponente speichert die Phrase nicht; nur kopieren() haelt sie im
// Speicher, bis die Zwischenablage geleert ist oder die Versuche oder ihre Zeit um sind.
import React from 'react';
import { Alert, AppState, Platform, StyleSheet, Text, TouchableOpacity, View, type NativeEventSubscription } from 'react-native';
import * as PhrasenSchutz from 'phrasen-schutz';
import PhraseVerborgen from '@/components/PhraseVerborgen';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';
import { withTimeout } from '@/lib/signer';

/** So lange bleibt eine kopierte Phrase in der Zwischenablage, auf Android nur, wenn die App dann vorn ist. */
export const ZWISCHENABLAGE_MS = 45_000;
/** So oft versucht kopieren() das Leeren danach hoechstens. */
export const LEER_VERSUCHE = 10;
/** Antwortet das System so lange nicht, gilt ein Versuch als gescheitert. */
export const LEER_VERSUCH_MS = 60_000;
/** So lange nach dem ersten Versuch wartet es hoechstens auf einen, der gelingt. */
export const LEER_HOECHSTENS_MS = 3_600_000;
/** Ist diese Zeit bei der Rueckkehr der App schon um, bleibt noch so viel fuer den Fokus. */
export const LEER_NACHFRIST_MS = 5_000;

/** Beendet das Leeren der vorigen Kopie; es wartet immer nur eines. */
let beenden: (() => void) | null = null;
let kopieNr = 0;

/**
 * Kopiert die Phrase fuer ZWISCHENABLAGE_MS (modules/phrasen-schutz). iOS
 * loescht sie dann selbst. Android kennt keine Frist je Kopie; dort leert die
 * App die Zwischenablage, wenn noch genau die Phrase darin steht: Andere Apps
 * koennen sie lesen, und was die Person inzwischen kopiert hat, bleibt.
 *
 * Im Hintergrund stehen die Uhren der App still, und Android gibt die
 * Zwischenablage nur der App mit Fokus. Darum versucht kopieren() es nach der
 * Frist bei jeder Rueckkehr der App wieder, bis es etwas gelesen hat. Android
 * meldet eine Rueckkehr meist zweimal (aktiv, dann Fokus): LEER_VERSUCHE sind
 * etwa halb so viele Rueckkehren.
 */
async function kopieren(phrase: string): Promise<void> {
  await PhrasenSchutz.kopieren(phrase, ZWISCHENABLAGE_MS);
  if (Platform.OS !== 'android') return;
  beenden?.();
  const nr = ++kopieNr;
  let versuche = 0;
  let liest = false;
  let nochmal = false;
  const hoerer: NativeEventSubscription[] = [];
  const uhren: ReturnType<typeof setTimeout>[] = [];
  const nach = (ms: number, tu: () => void) => void uhren.push(setTimeout(tu, ms));
  const ende = () => {
    uhren.forEach((u) => clearTimeout(u));
    hoerer.forEach((h) => h.remove());
    if (kopieNr === nr) beenden = null;
  };
  const leeren = async () => {
    // Immer nur ein Versuch zugleich; kommt dabei der Fokus, folgt gleich noch einer.
    nochmal = liest;
    if (liest) return;
    liest = true;
    const was = await withTimeout(PhrasenSchutz.leerenWennNoch(phrase), LEER_VERSUCH_MS, 'zwischenablage').catch(() => 'unlesbar');
    // Inzwischen neu kopiert: Dann gilt deren Frist.
    if (kopieNr !== nr) return;
    liest = false;
    if (was !== 'unlesbar' || ++versuche >= LEER_VERSUCHE) ende();
    else if (nochmal) void leeren();
  };
  nach(ZWISCHENABLAGE_MS, () => {
    hoerer.push(
      AppState.addEventListener('change', (stand) => void (stand === 'active' && leeren())),
      AppState.addEventListener('focus', () => void leeren())
    );
    nach(LEER_HOECHSTENS_MS, () => nach(LEER_NACHFRIST_MS, ende));
    void leeren();
  });
  beenden = ende;
}

export default function PhraseSichern(props: {
  phrase: string;
  warnung: string;
  /** Text am Haekchen. */
  bestaetigung: string;
  gesichert: boolean;
  /** Schaltet das Haekchen um. */
  onGesichert: () => void;
  /** Text nach dem Kopieren, vor den Hinweisen auf die Frist und das Offenlassen. */
  kopiert?: string;
  /** testID des Haekchens. */
  testID: string;
}) {
  const { t } = useLanguage();
  const { phrase, gesichert } = props;
  return (
    <View>
      <PhraseVerborgen />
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
            const frist = t('onboarding.kopiertFrist').replace('{s}', String(ZWISCHENABLAGE_MS / 1000));
            // Nur auf Android leert die App selbst und muss dafuer offen bleiben.
            const offen = Platform.OS === 'android' && t('onboarding.kopiertOffen');
            Alert.alert(t('common.copied'), [props.kopiert, frist, offen].filter(Boolean).join(' '));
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
        onPress={props.onGesichert}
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
