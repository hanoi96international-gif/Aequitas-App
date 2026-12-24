import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// Kopiert ein Geheimnis (die Phrase). expo-clipboard kann eine Kopie weder auf
/// das Geraet beschraenken noch ablaufen lassen. Dazu verdeckt es die App in der
/// App-Uebersicht, solange eine Phrase zu sehen ist.
public class PhrasenSchutzModule: Module {
  // Beide nur auf dem Hauptthread.
  private var verbirgt = false
  private var decke: UIView?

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

    AsyncFunction("verbergen") { (an: Bool) in
      self.verbirgt = an
      if !an {
        self.aufdecken()
      } else if UIApplication.shared.applicationState != .active {
        // willResignActive ist schon vorbei.
        self.zudecken()
      }
    }.runOnQueue(.main)

    // iOS macht das Bild fuer die App-Uebersicht, nachdem die App inaktiv wurde.
    OnCreate {
      let zentrale = NotificationCenter.default
      zentrale.addObserver(self, selector: #selector(self.zudecken), name: UIApplication.willResignActiveNotification, object: nil)
      zentrale.addObserver(self, selector: #selector(self.aufdecken), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    OnDestroy {
      NotificationCenter.default.removeObserver(self)
      DispatchQueue.main.async {
        self.aufdecken()
      }
    }
  }

  // Nur das Schluesselfenster; das der Tastatur bleibt frei. An den Feldern fuer
  // die Phrase schlaegt sie nichts vor (autoCorrect aus).
  @objc
  private func zudecken() {
    let fenster = UIApplication.shared.connectedScenes
      .flatMap { ($0 as? UIWindowScene)?.windows ?? [] }
      .last { $0.isKeyWindow }
    guard verbirgt, decke == nil, let fenster else {
      return
    }
    let neu = UIView(frame: fenster.bounds)
    neu.backgroundColor = .black
    neu.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    fenster.addSubview(neu)
    decke = neu
  }

  @objc
  private func aufdecken() {
    decke?.removeFromSuperview()
    decke = nil
  }
}
