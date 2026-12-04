#!/usr/bin/env bash
# Tests fuer sicherung_pruefen.sh: die Gutfaelle und jeder Weg, eine
# erlaubte Sicherung, fremde oder fehlende Regeln, ein doppeltes Attribut,
# ein zweites <application> oder veraenderte Regeldateien durchzubringen.
set -euo pipefail
cd "$(dirname "$0")"
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
ok=0; schlecht=0
PLUGIN=../plugins/withKeineSicherung.js

# Die Regeldateien, wie das Plugin sie erzeugt.
mkdir -p "$t/xml"
node -e 'const p = require(require("path").resolve(process.argv[1])); const fs = require("fs");
  fs.writeFileSync(process.argv[2] + "/aequitas_keine_uebertragung.xml", p.uebertragungXml());
  fs.writeFileSync(process.argv[2] + "/aequitas_keine_sicherung.xml", p.sicherungXml());' "$PLUGIN" "$t/xml"

# Manifest mit genau diesem <application>-Kopf (Attribute je Zeile).
manifest() { # ziel kopf [vorher]
  {
    echo '<?xml version="1.0" encoding="utf-8"?>'
    echo '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="digital.aequitas.app">'
    echo '    <uses-permission android:name="android.permission.CAMERA" />'
    printf '%s\n' "${3:-}"
    printf '    %s\n' "$2"
    echo '        <activity android:name=".MainActivity" android:exported="true" />'
    echo '    </application>'
    echo '</manifest>'
  } > "$1"
}
A='android:allowBackup="false"'
D='android:dataExtractionRules="@xml/aequitas_keine_uebertragung"'
F='android:fullBackupContent="@xml/aequitas_keine_sicherung"'
kopf() { printf '<application\n        android:name=".MainApplication"\n        %s\n        android:label="@string/app_name" >' "$*"; }

soll() { # erwartung beschreibung manifest [xmlordner] [plugin]
  if bash ./sicherung_pruefen.sh "$3" "${4:-$t/xml}" "${5:-$PLUGIN}" >/dev/null 2>&1; then ist=an; else ist=ab; fi
  if [ "$ist" = "$1" ]; then ok=$((ok + 1)); else echo "FALSCH: $2 (erwartet $1, war $ist)"; schlecht=$((schlecht + 1)); fi
}
xml_kopie() { rm -rf "$t/x2"; cp -r "$t/xml" "$t/x2"; } # veraenderbare Kopie der Regeln

# Gutfaelle
manifest "$t/m" "$(kopf "$A" "$D" "$F")"; soll an "alle drei Attribute" "$t/m"
manifest "$t/m" "$(kopf "$F" "$A" "$D")"; soll an "andere Reihenfolge" "$t/m"
manifest "$t/m" "<application $A $D $F>"; soll an "alles auf einer Zeile" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" "$F")"; sed -i 's/$/\r/' "$t/m"; soll an "Zeilenenden CRLF" "$t/m"

# Sicherung erlaubt oder Attribut fehlt, falsch oder doppelt
manifest "$t/m" "$(kopf 'android:allowBackup="true"' "$D" "$F")"; soll ab "allowBackup=true" "$t/m"
manifest "$t/m" "$(kopf "$D" "$F")"; soll ab "allowBackup fehlt" "$t/m"
manifest "$t/m" "$(kopf "$A" 'android:allowBackup="true"' "$D" "$F")"; soll ab "allowBackup doppelt" "$t/m"
manifest "$t/m" "$(kopf 'android:allowBackup=" false"' "$D" "$F")"; soll ab "allowBackup mit Leerzeichen" "$t/m"
manifest "$t/m" "$(kopf 'android:allowbackup="false"' "$D" "$F")"; soll ab "allowbackup klein geschrieben" "$t/m"
manifest "$t/m" "$(kopf "$A" "$F")"; soll ab "dataExtractionRules fehlt" "$t/m"
manifest "$t/m" "$(kopf "$A" 'android:dataExtractionRules="@xml/secure_store_data_extraction_rules"' "$F")"; soll ab "Regeln von expo-secure-store (Uebertragung)" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" "$D" "$F")"; soll ab "dataExtractionRules doppelt" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D")"; soll ab "fullBackupContent fehlt" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" 'android:fullBackupContent="@xml/secure_store_backup_rules"')"; soll ab "Regeln von expo-secure-store (Sicherung)" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" 'android:fullBackupContent="false"')"; soll ab "fullBackupContent=false" "$t/m"

# Attribute am falschen Element oder mehr als ein <application>
manifest "$t/m" "$(kopf 'android:icon="@mipmap/ic_launcher"')" "    <activity $A $D $F />"; soll ab "Attribute nur an einer Activity" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" "$F")" "    <application android:allowBackup=\"true\"></application>"; soll ab "zweites <application>" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" "$F")" "    <!-- <application $A $D $F> -->"; soll ab "zweites <application> in einem Kommentar" "$t/m"
# Ein zweites <application> ohne die drei Attribute: Die Pruefung der
# Attribute sieht hier nichts Falsches, nur die Zaehlung der Elemente.
manifest "$t/m" "$(kopf "$A" "$D" "$F")" '    <application android:name=".Zweite" />'; soll ab "zweites <application> ohne die drei Attribute" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" "$F")" "    <application/>"; soll ab "zweites, leeres <application/>" "$t/m"
manifest "$t/m" "$(kopf "$A" "$D" "$F")" "    <application />"; soll ab "zweites, leeres <application />" "$t/m"
printf '<manifest>\n</manifest>\n' > "$t/m"; soll ab "kein <application>" "$t/m"
: > "$t/m"; soll ab "leeres Manifest" "$t/m"
soll ab "Manifest fehlt" "$t/gibt-es-nicht"

# Regeldateien fehlen oder weichen ab
manifest "$t/m" "$(kopf "$A" "$D" "$F")"
xml_kopie; rm "$t/x2/aequitas_keine_uebertragung.xml"; soll ab "Regeln fuer die Uebertragung fehlen" "$t/m" "$t/x2"
xml_kopie; rm "$t/x2/aequitas_keine_sicherung.xml"; soll ab "Regeln fuer die Sicherung fehlen" "$t/m" "$t/x2"
xml_kopie; grep -v 'domain="database"' "$t/xml/aequitas_keine_uebertragung.xml" > "$t/x2/aequitas_keine_uebertragung.xml"; soll ab "Datenbank nicht ausgenommen" "$t/m" "$t/x2"
xml_kopie; sed -i 's#<device-transfer>#<device-transfer>\n    <include domain="database" path="RKStorage" />#' "$t/x2/aequitas_keine_uebertragung.xml"; soll ab "Uebertragung mit include" "$t/m" "$t/x2"
xml_kopie; sed -i '/<device-transfer>/,/<\/device-transfer>/d' "$t/x2/aequitas_keine_uebertragung.xml"; soll ab "ohne Abschnitt device-transfer" "$t/m" "$t/x2"
xml_kopie; printf ' ' >> "$t/x2/aequitas_keine_sicherung.xml"; soll ab "Sicherungsregeln mit Leerzeichen am Ende" "$t/m" "$t/x2"
xml_kopie; : > "$t/x2/aequitas_keine_sicherung.xml"; soll ab "leere Sicherungsregeln" "$t/m" "$t/x2"
soll ab "Plugin fehlt" "$t/m" "$t/xml" "$t/gibt-es-nicht.js"
echo 'module.exports = {};' > "$t/leer.js"; soll ab "Plugin ohne die Funktionen" "$t/m" "$t/xml" "$t/leer.js"

# Aufruf
if bash ./sicherung_pruefen.sh >/dev/null 2>&1; then echo "FALSCH: ohne Argumente angenommen"; schlecht=$((schlecht + 1)); else ok=$((ok + 1)); fi
if bash ./sicherung_pruefen.sh "$t/m" "$t/xml" >/dev/null 2>&1; then echo "FALSCH: zwei Argumente angenommen"; schlecht=$((schlecht + 1)); else ok=$((ok + 1)); fi
if bash ./sicherung_pruefen.sh "$t/m" "$t/xml" "$PLUGIN" x >/dev/null 2>&1; then echo "FALSCH: vier Argumente angenommen"; schlecht=$((schlecht + 1)); else ok=$((ok + 1)); fi

echo "sicherung_pruefen: $ok richtig, $schlecht falsch"
[ "$schlecht" -eq 0 ]
