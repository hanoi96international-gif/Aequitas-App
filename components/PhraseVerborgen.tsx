// Steht neben jeder Phrase und jedem Wiederherstellungscode, den eine Seite zeigt
// oder annimmt. Solange eine Seite damit offen ist, auch unter einer anderen im
// Stapel, bleibt der Bildschirm vertraulich (modules/phrasen-schutz). Das gilt,
// weil keine Seite eingefroren wird: Eine eingefrorene gaebe den Schutz ab.
import { useLayoutEffect, useState } from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import { verbergen } from 'phrasen-schutz';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';

let offen = 0;

// Im Browser gibt es das Modul nicht.
const stelle = async (an: boolean) => {
  if (Platform.OS !== 'web') await verbergen(an);
};

export default function PhraseVerborgen() {
  const { t } = useLanguage();
  const [gescheitert, setGescheitert] = useState(false);
  // Als Layout-Effekt, damit der Schutz angefordert ist, bevor die Phrase
  // gezeichnet wird. Jede weitere Stelle fordert ihn wieder an, falls es vorher
  // scheiterte.
  useLayoutEffect(() => {
    let da = true;
    offen++;
    stelle(true).catch(() => {
      if (da) setGescheitert(true);
    });
    return () => {
      da = false;
      if (--offen === 0) stelle(false).catch(() => {});
    };
  }, []);
  // Die Seite zeigt das Geheimnis trotzdem: Ohne es zu sehen, kann die Person es
  // nicht aufschreiben.
  return gescheitert ? <Text style={S.warnung}>{t('common.nichtVerborgen')}</Text> : null;
}

const S = StyleSheet.create({ warnung: { color: theme.red, fontSize: 13, marginBottom: 8 } });
