import XCTest

@MainActor final class Checks: XCTestCase {
    private lazy var app = XCUIApplication()
    private var page: XCUIElement { app.webViews.firstMatch }

    private func shot(_ title: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = title
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func find(_ text: String, type: XCUIElement.ElementType = .any) -> XCUIElement {
        page.descendants(matching: type).matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
    }

    private func tap(_ title: String, timeout: TimeInterval = 20) {
        let button = find(title, type: .button)
        XCTAssertTrue(button.waitForExistence(timeout: timeout), "Missing button: \(title)")
        button.tap()
    }

    private func launch(_ scenario: String) {
        continueAfterFailure = false
        app.launchEnvironment = ["DISC_TEST": scenario]
        app.launchArguments = ["--fresh"]
        app.launch()
        XCTAssertTrue(find("Engine ready").waitForExistence(timeout: 35))
        if scenario == "cd" { shot("Loaded") }
        tap("Choose files")
    }

    private func convert(_ scenario: String) {
        launch(scenario)
        tap("Create CHD")
        tap("Verify", timeout: 120)
        XCTAssertTrue(find("Verified.").waitForExistence(timeout: 60))
        shot("Verified-" + scenario)
    }

    private func download() {
        tap("Download")
        // run.js compares the captured hash to the native build on the Mac.
        XCTAssertTrue(app.staticTexts["captured"].waitForExistence(timeout: 30))
    }

    func testCD() {
        convert("cd")
        download()
    }

    func testDVDRecovery() {
        convert("dvd")
        app.terminate()
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(find("From your last visit").waitForExistence(timeout: 35))
        shot("Recovered")
        download()
    }

    func testMixedQueue() {
        launch("queue")
        XCTAssertTrue(find("Start all", type: .button).waitForExistence(timeout: 30))
        XCTAssertTrue(find("2 ready").waitForExistence(timeout: 15))
        shot("Mixed")
        tap("Missing ax101")
        XCTAssertTrue(find("Add missing files", type: .button).wait(for: \.isHittable, toEqual: true, timeout: 10))
        shot("Jump")
    }
}
