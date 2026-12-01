// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class FoodVoiceTests: XCTestCase {
    private var cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
    private func at(_ hour: Int, _ minute: Int = 0) -> Date {
        cal.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: hour, minute: minute))!
    }
    private var parser: FoodVoiceParser { FoodVoiceParser(calendar: cal) }
    private func run(_ s: String, hour: Int = 9) -> FoodVoiceResult { parser.parse(s, now: at(hour, 15)) }
    private func entries(_ s: String, hour: Int = 9) -> [FoodEntry] { run(s, hour: hour).draft?.entries ?? [] }

    func testLogTwoEggsAndToastForBreakfast() {
        let r = run("log two eggs and toast for breakfast", hour: 20)
        let e = r.draft!.entries
        XCTAssertEqual(e.map { $0.item }, ["eggs", "toast"])
        XCTAssertEqual(e[0].qty, FoodQty(value: 2))
        XCTAssertTrue(e.allSatisfy { $0.meal == .breakfast })
        XCTAssertTrue(r.needsConfirmation)
        XCTAssertTrue(r.doubts.isEmpty)
    }
    func testIHadChickenBurritoForLunch() {
        let e = entries("I had a chicken burrito for lunch")
        XCTAssertEqual(e.map { $0.item }, ["chicken burrito"])
        XCTAssertEqual(e[0].meal, .lunch)
    }
    func testAddProteinShakeGuessesMealFromTime() {
        let r = run("add a protein shake", hour: 8)
        XCTAssertEqual(r.draft?.entries.map { $0.item }, ["protein shake"])
        XCTAssertEqual(r.draft?.entries[0].meal, .breakfast)
        XCTAssertTrue(r.doubts.contains(.mealGuessedFromTime))
    }
    func testLogCaloriesOfPasta() {
        let e = entries("log 500 calories of pasta", hour: 19)
        XCTAssertEqual(e.count, 1)
        XCTAssertEqual(e[0].item, "pasta")
        XCTAssertEqual(e[0].kcal, 500)
        XCTAssertEqual(e[0].meal, .dinner)
    }
    func testCaloriesAsWords() {
        let e = entries("log five hundred and fifty calories of pasta")
        XCTAssertEqual(e[0].kcal, 550)
        XCTAssertEqual(e[0].item, "pasta")
    }
    func testCompoundNumberWordsForQuantity() {
        let e = entries("log twenty one almonds")
        XCTAssertEqual(e[0].qty, FoodQty(value: 21))
        XCTAssertEqual(e[0].item, "almonds")
    }
    func testHyphenatedNumberWords() {
        XCTAssertEqual(FoodVoiceParser.numberWordsToDigits("thirty-five"), "35")
        XCTAssertEqual(FoodVoiceParser.numberWordsToDigits("a hundred and twenty"), "120")
        XCTAssertEqual(FoodVoiceParser.numberWordsToDigits("one thousand two hundred"), "1200")
        XCTAssertEqual(FoodVoiceParser.numberWordsToDigits("two three"), "2 3")
        XCTAssertEqual(FoodVoiceParser.numberWordsToDigits("eggs and toast"), "eggs and toast")
    }
    func testPoliteFraming() {
        let e = entries("hey, can you please log a banana for me", hour: 15)
        // "for me" is not a meal; the banana still gets through as one item or is held for a yes.
        XCTAssertEqual(e.map { $0.item }, ["banana"])
    }
    func testPleaseAtEnd() {
        XCTAssertEqual(entries("add two slices of pizza please", hour: 13).first?.qty, FoodQty(value: 2, unit: "slice"))
    }
    func testAddToMyLunch() {
        let r = run("add a salad to my lunch", hour: 8)
        XCTAssertEqual(r.draft?.entries[0].meal, .lunch)
        XCTAssertFalse(r.doubts.contains(.mealGuessedFromTime))
    }
    func testDestinationPhraseStripped() {
        let e = entries("add oatmeal to my food log for breakfast")
        XCTAssertEqual(e.map { $0.item }, ["oatmeal"])
        XCTAssertEqual(e[0].meal, .breakfast)
    }
    func testDrankPhrasing() {
        let e = entries("I drank a glass of orange juice with breakfast")
        XCTAssertEqual(e[0].item, "orange juice")
        XCTAssertEqual(e[0].qty, FoodQty(value: 1, unit: "glass"))
        XCTAssertEqual(e[0].meal, .breakfast)
    }
    func testStatedTimeSetsMeal() {
        let r = run("log a sandwich at 1pm", hour: 22)
        XCTAssertEqual(r.draft?.entries[0].time, at(13, 0))
        XCTAssertEqual(r.draft?.entries[0].meal, .lunch)
    }
    func testCaloriesOnOneItemOfSeveral() {
        let e = entries("I ate a 300 calorie bar and an apple for a snack")
        XCTAssertEqual(e.count, 2)
        XCTAssertEqual(e[0].kcal, 300)
        XCTAssertNil(e[1].kcal)
    }
    func testTrailingCaloriesAfterSeveralItemsFlagsDoubt() {
        let r = run("log eggs and toast 400 calories for breakfast")
        XCTAssertTrue(r.needsConfirmation)
        XCTAssertEqual(r.draft?.entries.count, 2)
        XCTAssertTrue(r.doubts.contains(.caloriesUnclear))
    }
    func testNeverEstimatesCalories() {
        XCTAssertNil(entries("log a big mac for lunch")[0].kcal)
    }
    func testEmptyLine() {
        XCTAssertEqual(run(""), .empty)
        XCTAssertEqual(run("   \n  "), .empty)
        XCTAssertFalse(run("").needsConfirmation)
    }
    func testNonFoodLine() {
        XCTAssertEqual(run("what's the weather today"), .notFood)
        XCTAssertEqual(run("add a meeting with Sam"), .notFood)
        XCTAssertEqual(run("log a workout"), .notFood)
        XCTAssertEqual(run("I had a bad day"), .notFood)
    }
    func testBareFoodWithoutCommandIsNotTrusted() {
        XCTAssertEqual(run("two eggs and toast"), .notFood)
    }
    func testCommandOnlyIsNotFood() {
        XCTAssertEqual(run("log"), .notFood)
        XCTAssertEqual(run("please add"), .notFood)
    }
    func testFuturePlanAndNegationRejected() {
        XCTAssertEqual(run("I am going to log a burger tomorrow"), .notFood)
        XCTAssertEqual(run("I did not eat lunch"), .notFood)
    }
    func testDraftSavesNothingUntilConfirmed() {
        let store = InMemoryFoodLogStore(calendar: cal)
        let r = run("log two eggs for breakfast")
        XCTAssertTrue(store.entries(for: at(9)).isEmpty)
        let receipt = r.draft!.confirm(into: store)
        XCTAssertEqual(store.entries(for: at(9)).count, 1)
        receipt.undo(in: store)
        XCTAssertTrue(store.entries(for: at(9)).isEmpty)
    }
    func testSourceTextKeptAndPrompt() {
        let r = run("Log two eggs and toast for breakfast!")
        XCTAssertEqual(r.draft?.sourceText, "Log two eggs and toast for breakfast!")
        XCTAssertEqual(r.draft?.prompt, "Log 2 eggs + toast for breakfast?")
    }
}
