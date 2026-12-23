import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// Kopiert ein Geheimnis (die Phrase). expo-clipboard kann eine Kopie weder auf
/// das Geraet beschraenken noch ablaufen lassen.
public class PhrasenSchutzModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PhrasenSchutz")

    // localOnly: Die gemeinsame Zwischenablage gibt die Kopie nicht an andere
    // Geraete weiter. expirationDate: iOS loescht sie nach der Frist selbst,
    // auch wenn die App dann nicht laeuft. Was die Person danach kopiert, ist
    // ein neuer Eintrag und bleibt.
    AsyncFunction("kopieren") { (text: String, ablaufMs: Double) in
      UIPasteboard.general.setItems(
        [[UTType.utf8PlainText.identifier: text]],
        options: [
          .localOnly: true,
          .expirationDate: Date().addingTimeInterval(ablaufMs / 1000)
        ]
      )
    }
  }
}
