import { Tabs } from 'expo-router';
import React, { useEffect } from 'react';

import { HapticTab } from '@/components/haptic-tab';
import { IconSymbol } from '@/components/ui/icon-symbol';
import { theme } from '@/constants/aequitas-theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { useBindungsanfragen } from '@/contexts/BindungsanfragenContext';
import { biometrieEintraegeAnsGeraet } from '@/lib/biometricIdentity';

export default function TabLayout() {
  const { t } = useLanguage();
  // Punkt am Node-Tab, solange ein Server auf die Bestaetigung wartet.
  const { anfragen } = useBindungsanfragen();
  // Eintraege der Biometrie auf iOS an das Geraet umziehen, sobald die Tabs
  // erscheinen (lib/geraetSpeicher.ts). Wirft nie.
  useEffect(() => {
    void biometrieEintraegeAnsGeraet();
  }, []);
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.muted,
        headerShown: false,
        tabBarButton: HapticTab,
        // Wie die Navigationsleiste der Website: Seitenhintergrund, feine
        // Trennlinie, Akzent Blau fuer den aktiven Reiter.
        tabBarStyle: { backgroundColor: theme.bg, borderTopColor: theme.border, borderTopWidth: 1 },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600', letterSpacing: 0.3 },
      }}>
      <Tabs.Screen
        name="index"
        options={{
          title: t('tabs.home'),
          tabBarIcon: ({ color }) => <IconSymbol size={26} name="house.fill" color={color} />,
        }}
      />
      <Tabs.Screen
        name="wallet"
        options={{
          title: t('tabs.wallet'),
          tabBarIcon: ({ color }) => <IconSymbol size={26} name="wallet.pass.fill" color={color} />,
        }}
      />
      <Tabs.Screen
        name="run-node"
        options={{
          title: t('tabs.node'),
          tabBarIcon: ({ color }) => <IconSymbol size={26} name="server.rack" color={color} />,
          tabBarBadge: anfragen.length > 0 ? anfragen.length : undefined,
          tabBarBadgeStyle: { backgroundColor: theme.gold, color: theme.bg, fontWeight: '700' },
        }}
      />
      <Tabs.Screen
        name="trade"
        options={{
          title: t('tabs.trade'),
          tabBarIcon: ({ color }) => <IconSymbol size={26} name="arrow.left.arrow.right" color={color} />,
        }}
      />
      <Tabs.Screen
        name="identity"
        options={{
          title: t('tabs.identity'),
          tabBarIcon: ({ color }) => <IconSymbol size={26} name="checkmark.seal.fill" color={color} />,
        }}
      />
    </Tabs>
  );
}
