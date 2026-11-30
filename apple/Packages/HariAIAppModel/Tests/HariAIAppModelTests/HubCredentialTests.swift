// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIAppModel

final class HubCredentialTests: XCTestCase {
    func testSaveReadRemove() {
        let secrets = InMemorySecretStore()
        let store = SecretHubCredentials(secrets: secrets)
        XCTAssertNil(store.endpoint(peerID: "a"))
        store.save(peerID: "a", endpoint: HubEndpoint(base: URL(string: "http://pc.ts.net:47822")!, token: "abc"))
        XCTAssertEqual(store.endpoint(peerID: "a")?.token, "abc")
        XCTAssertEqual(store.endpoint(peerID: "a")?.base.host, "pc.ts.net")
        XCTAssertNil(store.endpoint(peerID: "b"))
        store.remove(peerID: "a")
        XCTAssertNil(store.endpoint(peerID: "a"))
    }

    func testStubSourceGivesNothing() async {
        let p = peer(id: "x", name: "PC", role: .hub)
        let e = await NoTokenSource().endpoint(afterPairingWith: p, host: "pc")
        XCTAssertNil(e)
    }
}
