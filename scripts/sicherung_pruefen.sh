#!/usr/bin/env bash
# Prueft nach dem Bau (build-apk.yml), dass die App keine Android-Sicherung
# und keine Uebertragung auf ein anderes Geraet erlaubt.
#
# plugins/withKeineSicherung.js setzt das beim Erzeugen von android/. Erst im
# zusammengefuehrten Manifest zeigt sich, ob es angekommen ist: Ein anderes
# Plugin oder eine Bibliothek kann dieselben Attribute setzen, und ein Bau,
# der das Plugin uebergeht, faellt nur hier auf.
#
# Fail-closed: Das Manifest muss genau ein <application>-Element haben (auch
# ein leeres <application/> zaehlt mit, ebenso eines in einem Kommentar), und
# dieses genau einmal android:allowBackup="false",
# android:dataExtractionRules="@xml/aequitas_keine_uebertragung" und
# android:fullBackupContent="@xml/aequitas_keine_sicherung". Beide
# Regeldateien muessen Byte fuer Byte dem entsprechen, was das Plugin erzeugt.
# Alles andere bricht ab.
#
# Aufruf: sicherung_pruefen.sh MANIFEST XMLORDNER PLUGIN
#   MANIFEST  = zusammengefuehrtes AndroidManifest.xml der gebauten Variante
#   XMLORDNER = android/app/src/main/res/xml
#   PLUGIN    = plugins/withKeineSicherung.js
set -euo pipefail
export LC_ALL=C

fehler() { echo "::error title=Android-Sicherung nicht aus::$1"; exit 1; }

[ "$#" -eq 3 ] || fehler "Aufruf: sicherung_pruefen.sh MANIFEST XMLORDNER PLUGIN"
manifest="$1"; ordner="$2"; plugin="$3"

[ -f "$manifest" ] || fehler "Manifest $manifest fehlt"
[ -f "$plugin" ] || fehler "Plugin $plugin fehlt"

# Zeilen zusammenziehen: Das Manifest schreibt Attribute auf eigene Zeilen.
flach="$(tr '\n\r\t' '   ' < "$manifest")"
anzahl="$(printf '%s' "$flach" | grep -oE '<application([[:space:]/>]|$)' | wc -l | tr -d ' ')"
[ "$anzahl" = 1 ] || fehler "$manifest hat $anzahl <application>-Elemente, erwartet genau eines"
anwendung="$(printf '%s' "$flach" | grep -oE '<application([[:space:]][^>]*)?>')"

genau_einmal() {
  local name="$1" wert="$2" n
  n="$(printf '%s' "$anwendung" | grep -oE "[[:space:]]$name=\"[^\"]*\"" | wc -l | tr -d ' ')"
  [ "$n" = 1 ] || fehler "<application> hat $name $n-mal, erwartet genau einmal"
  printf '%s' "$anwendung" | grep -qF " $name=\"$wert\"" || fehler "<application> hat nicht $name=\"$wert\""
}
genau_einmal 'android:allowBackup' 'false'
genau_einmal 'android:dataExtractionRules' '@xml/aequitas_keine_uebertragung'
genau_einmal 'android:fullBackupContent' '@xml/aequitas_keine_sicherung'

regeln_gleich() {
  local datei="$ordner/$1.xml" funktion="$2"
  [ -f "$datei" ] || fehler "Regeldatei $datei fehlt"
  node -e 'process.stdout.write(require(require("path").resolve(process.argv[1]))[process.argv[2]]())' "$plugin" "$funktion" \
    | cmp -s - "$datei" || fehler "$datei weicht von dem ab, was $plugin erzeugt"
}
regeln_gleich aequitas_keine_uebertragung uebertragungXml
regeln_gleich aequitas_keine_sicherung sicherungXml

echo "Android-Sicherung aus: allowBackup=false, Regeln ohne Daten fuer Cloud und Geraeteuebertragung ($manifest)"
