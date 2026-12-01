// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class FoodLogTests: XCTestCase {
    private var cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
    private func at(_ hour: Int, _ minute: Int = 0) -> Date {
        cal.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: hour, minute: minute))!
    }
    private var parser: FoodLogParser { FoodLogParser(calendar: cal) }
    private func entries(_ s: String, hour: Int = 8) -> [FoodEntry] { parser.parse(s, now: at(hour, 30)).draft?.entries ?? [] }

    // MARK: Basic phrasings and meal words

    func testTwoEggsAndToastForBreakfast() {
        let e = entries("I ate two eggs and toast for breakfast")
        XCTAssertEqual(e.map { $0.item }, ["eggs", "toast"])
        XCTAssertEqual(e[0].qty, FoodQty(value: 2))
        XCTAssertNil(e[1].qty)
        XCTAssertTrue(e.allSatisfy { $0.meal == .breakfast && $0.kcal == nil })
    }
    func testProteinShake() {
        let e = entries("had a protein shake")
        XCTAssertEqual(e.map { $0.item }, ["protein shake"])
        XCTAssertNil(e[0].qty)
    }
    func testChipotleLunchAtOnePM() {
        let e = entries("I had chipotle for lunch at 1pm", hour: 20)
        XCTAssertEqual(e.count, 1)
        XCTAssertEqual(e[0].item, "chipotle")
        XCTAssertEqual(e[0].meal, .lunch)
        XCTAssertEqual(e[0].time, at(13, 0))
    }
    func testStatedCaloriesOfRice() {
        let e = entries("ate 300 calories of rice")
        XCTAssertEqual(e.count, 1)
        XCTAssertEqual(e[0].item, "rice")
        XCTAssertEqual(e[0].kcal, 300)
        XCTAssertNil(e[0].qty)
    }
    func testDinnerWord() { XCTAssertEqual(entries("I had pasta for dinner").first?.meal, .dinner) }
    func testSupperIsDinner() { XCTAssertEqual(entries("ate soup for supper").first?.meal, .dinner) }
    func testSnackWord() { XCTAssertEqual(entries("I had an apple as a snack").first?.meal, .snack) }
    func testSnackedOn() {
        let e = entries("snacked on almonds", hour: 12)
        XCTAssertEqual(e.first?.item, "almonds")
        XCTAssertEqual(e.first?.meal, .snack)
    }
    func testBrunchIsBreakfast() { XCTAssertEqual(entries("had pancakes for brunch", hour: 14).first?.meal, .breakfast) }
    func testThisMorning() { XCTAssertEqual(entries("I ate a bagel this morning", hour: 15).first?.meal, .breakfast) }
    func testTonight() { XCTAssertEqual(entries("had tacos tonight", hour: 9).first?.meal, .dinner) }
    func testMealBeforeVerb() {
        let e = entries("for lunch I had a sandwich", hour: 9)
        XCTAssertEqual(e.first?.item, "sandwich")
        XCTAssertEqual(e.first?.meal, .lunch)
    }
    func testWithDinner() {
        let e = entries("I had wine with dinner")
        XCTAssertEqual(e.first?.item, "wine")
        XCTAssertEqual(e.first?.meal, .dinner)
    }
    func testBareMealWordInItem() {
        let e = entries("had a breakfast burrito", hour: 16)
        XCTAssertEqual(e.first?.item, "breakfast burrito")
        XCTAssertEqual(e.first?.meal, .breakfast)
    }
    func testConflictingMealsBecomeUnknown() {
        let e = entries("I ate a salad for lunch and a burger for dinner")
        XCTAssertTrue(e.allSatisfy { $0.meal == .unknown })
    }
    func testContractionsAndFillers() {
        XCTAssertEqual(entries("I just ate some pizza").first?.item, "pizza")
        XCTAssertEqual(entries("Ive had a banana").first?.item, "banana")
        XCTAssertEqual(entries("I've eaten a burrito").first?.item, "burrito")
        XCTAssertEqual(entries("I'm having soup").first?.item, "soup")
        XCTAssertEqual(entries("I drank a smoothie").first?.item, "smoothie")
    }
    func testTrailingPunctuationAndCase() {
        XCTAssertEqual(entries("I Ate A Bagel For Breakfast!").first?.item, "bagel")
    }

    // MARK: Meal from time

    func testMealFromClock() {
        XCTAssertEqual(entries("had a banana", hour: 7).first?.meal, .breakfast)
        XCTAssertEqual(entries("had a banana", hour: 12).first?.meal, .lunch)
        XCTAssertEqual(entries("had a banana", hour: 16).first?.meal, .snack)
        XCTAssertEqual(entries("had a banana", hour: 19).first?.meal, .dinner)
        XCTAssertEqual(entries("had a banana", hour: 23).first?.meal, .snack)
        XCTAssertEqual(entries("had a banana", hour: 3).first?.meal, .snack)
    }
    func testMealFromStatedTimeBeatsNow() {
        XCTAssertEqual(entries("I had oatmeal at 7:30 am", hour: 21).first?.meal, .breakfast)
        XCTAssertEqual(entries("I had steak at 8 pm", hour: 9).first?.meal, .dinner)
    }
    func testWordsBeatTime() { XCTAssertEqual(entries("had cereal for dinner at 7am").first?.meal, .dinner) }
    func testTwentyFourHourTime() {
        let e = entries("ate rice at 18:45", hour: 9)
        XCTAssertEqual(e.first?.time, at(18, 45))
        XCTAssertEqual(e.first?.meal, .dinner)
    }
    func testNoon() {
        let e = entries("had a wrap at noon", hour: 20)
        XCTAssertEqual(e.first?.time, at(12, 0))
        XCTAssertEqual(e.first?.meal, .lunch)
    }
    func testMidnightPM12AM12() {
        XCTAssertEqual(entries("had toast at 12am").first?.time, at(0, 0))
        XCTAssertEqual(entries("had toast at 12pm").first?.time, at(12, 0))
    }
    func testNoStatedTimeUsesNow() { XCTAssertEqual(entries("had toast", hour: 9).first?.time, at(9, 30)) }
    func testUnknownWhenInferenceOff() {
        let p = FoodLogParser(calendar: cal, inferMealFromTime: false)
        XCTAssertEqual(p.parse("had a banana", now: at(12)).draft?.entries.first?.meal, .unknown)
    }

    // MARK: Splitting

    func testCommasAndAnd() {
        XCTAssertEqual(entries("I ate eggs, bacon, and toast").map { $0.item }, ["eggs", "bacon", "toast"])
    }
    func testAmpersandAndPlus() {
        XCTAssertEqual(entries("had rice & beans").map { $0.item }, ["rice", "beans"])
        XCTAssertEqual(entries("had rice and beans").map { $0.item }, ["rice and beans"])
        XCTAssertEqual(entries("had chicken + salad").map { $0.item }, ["chicken", "salad"])
    }
    func testProtectedCompounds() {
        XCTAssertEqual(entries("I had mac and cheese").map { $0.item }, ["mac and cheese"])
        XCTAssertEqual(entries("ate fish and chips and a soda").map { $0.item }, ["fish and chips", "soda"])
    }
    func testWithStaysOneItem() { XCTAssertEqual(entries("had toast with butter").map { $0.item }, ["toast with butter"]) }
    func testSharedMealAndTimeAcrossItems() {
        let e = entries("I ate a salad and a soda for lunch at 12:30 pm", hour: 20)
        XCTAssertEqual(e.count, 2)
        XCTAssertTrue(e.allSatisfy { $0.meal == .lunch && $0.time == at(12, 30) })
    }

    // MARK: Quantities

    func testQtyDigitsAndUnit() {
        let e = entries("I ate 2 slices of pizza")
        XCTAssertEqual(e[0].item, "pizza")
        XCTAssertEqual(e[0].qty, FoodQty(value: 2, unit: "slice"))
    }
    func testQtyAUnit() {
        let e = entries("had a cup of rice")
        XCTAssertEqual(e[0].qty, FoodQty(value: 1, unit: "cup"))
        XCTAssertEqual(e[0].item, "rice")
    }
    func testQtyGramsAttached() {
        let e = entries("ate 200g chicken")
        XCTAssertEqual(e[0].qty, FoodQty(value: 200, unit: "g"))
        XCTAssertEqual(e[0].item, "chicken")
    }
    func testQtyGramsSeparate() {
        let e = entries("ate 150 grams of salmon")
        XCTAssertEqual(e[0].qty, FoodQty(value: 150, unit: "g"))
        XCTAssertEqual(e[0].item, "salmon")
    }
    func testQtyHalf() {
        XCTAssertEqual(entries("had half a pizza")[0].qty, FoodQty(value: 0.5))
        XCTAssertEqual(entries("had half a pizza")[0].item, "pizza")
    }
    func testQtyFractionAndMixed() {
        XCTAssertEqual(entries("had 3/4 cup of oats")[0].qty, FoodQty(value: 0.75, unit: "cup"))
        XCTAssertEqual(entries("had 1 1/2 cups of oats")[0].qty, FoodQty(value: 1.5, unit: "cup"))
    }
    func testQtyDozenAndCouple() {
        XCTAssertEqual(entries("ate a dozen wings")[0].qty, FoodQty(value: 12))
        XCTAssertEqual(entries("ate a couple of cookies")[0].qty, FoodQty(value: 2))
        XCTAssertEqual(entries("ate a couple of cookies")[0].item, "cookies")
    }
    func testQtyDecimal() { XCTAssertEqual(entries("had 1.5 cups of coffee")[0].qty, FoodQty(value: 1.5, unit: "cup")) }
    func testNoQtyWithoutNumber() {
        XCTAssertNil(entries("had a sandwich")[0].qty)
        XCTAssertNil(entries("had some soup")[0].qty)
    }
    func testUnitWordAsItem() {
        let e = entries("had two bars")
        XCTAssertEqual(e[0].item, "bars")
        XCTAssertEqual(e[0].qty, FoodQty(value: 2))
    }

    // MARK: Calories are never guessed

    func testNoCaloriesStatedMeansNil() {
        for s in ["I ate a big mac", "had a whole pizza", "ate a salad for lunch", "had two eggs and toast"] {
            XCTAssertTrue(entries(s).allSatisfy { $0.kcal == nil }, s)
        }
    }
    func testKcalVariants() {
        XCTAssertEqual(entries("ate a 500 calorie burrito")[0].kcal, 500)
        XCTAssertEqual(entries("ate a 500 calorie burrito")[0].item, "burrito")
        XCTAssertEqual(entries("had a bar, 250 kcal")[0].kcal, 250)
        XCTAssertEqual(entries("had a latte (180 cal)")[0].kcal, 180)
        XCTAssertEqual(entries("had about 1,200 calories of pasta")[0].kcal, 1200)
    }
    func testKcalPerItem() {
        let e = entries("had a 400 calorie salad and a 150 calorie soda")
        XCTAssertEqual(e.map { $0.kcal }, [400, 150])
    }
    func testKcalWithMixedItems() {
        let e = entries("had toast and 300 calories of rice")
        XCTAssertNil(e[0].kcal)
        XCTAssertEqual(e[1].kcal, 300)
    }
    func testAmbiguousTrailingTotalIsNotGuessedAcrossItems() {
        let e = entries("ate two eggs and toast, 300 calories")
        XCTAssertEqual(e.count, 2)
        XCTAssertTrue(e.allSatisfy { $0.kcal == nil })
    }
    func testLoneTrailingTotalAttachesToTheOneItem() {
        XCTAssertEqual(entries("ate a burger, 600 calories")[0].kcal, 600)
    }
    func testCaloriesWordWithoutNumber() {
        XCTAssertNil(entries("had a low calorie dinner bar")[0].kcal)
    }

    // MARK: Not food

    func testNotFoodSentences() {
        let nope = [
            "I had a meeting at 3pm", "had a great day", "I had to go to the store", "I had an idea",
            "what did I eat yesterday?", "I am going to eat pizza", "I want to eat sushi", "set a timer for 5 minutes",
            "play some music", "remind me to call mom", "I haven't eaten today", "I didn't eat lunch",
            "should I eat now", "I ate nothing but not really", "", "   ", "hello there",
            "I had a really good time at the party last weekend", "I'll have pizza tomorrow",
        ]
        for s in nope { XCTAssertEqual(parser.parse(s, now: at(12)), .notFood, s) }
    }
    func testBareMealWordIsNotAnItem() { XCTAssertEqual(parser.parse("I had lunch", now: at(12)), .notFood) }
    func testCaloriesWithoutFoodIsNotFood() { XCTAssertEqual(parser.parse("I ate 300 calories", now: at(12)), .notFood) }
    func testNonFoodItemDroppedFromList() {
        XCTAssertEqual(entries("I had a sandwich and a meeting").map { $0.item }, ["sandwich"])
    }

    // MARK: Draft / confirm

    func testDraftPrompt() {
        let d = parser.parse("I ate two eggs and toast for breakfast", now: at(12)).draft!
        XCTAssertEqual(d.prompt, "Log 2 eggs + toast for breakfast?")
        XCTAssertEqual(d.meal, .breakfast)
    }
    func testDraftPromptUnitsAndUnknownMeal() {
        let p = FoodLogParser(calendar: cal, inferMealFromTime: false)
        XCTAssertEqual(p.parse("ate 2 slices of pizza and 200g chicken", now: at(12)).draft?.prompt,
                       "Log 2 slices of pizza + 200 g chicken?")
    }
    func testDraftDoesNotSaveUntilConfirmed() {
        let store = InMemoryFoodLogStore(calendar: cal)
        let d = parser.parse("had toast", now: at(8)).draft!
        XCTAssertTrue(store.entries(for: at(8)).isEmpty)
        d.confirm(into: store)
        XCTAssertEqual(store.entries(for: at(8)).count, 1)
    }
    func testDraftRemoveItemBeforeConfirm() {
        var d = parser.parse("had eggs and toast", now: at(8)).draft!
        d.remove(id: d.entries[0].id)
        XCTAssertEqual(d.entries.map { $0.item }, ["toast"])
        XCTAssertEqual(d.prompt, "Log toast for breakfast?")
    }

    // MARK: Store, totals, undo

    func testTotalsCountsAndPartialFlag() {
        let store = InMemoryFoodLogStore(calendar: cal)
        parser.parse("had eggs and toast for breakfast", now: at(8)).draft!.confirm(into: store)
        parser.parse("ate 300 calories of rice for lunch", now: at(12)).draft!.confirm(into: store)
        parser.parse("had a 150 calorie yogurt as a snack", now: at(16)).draft!.confirm(into: store)
        let t = store.dayTotals(for: at(9))
        XCTAssertEqual(t.entryCount, 4)
        XCTAssertEqual(t.countByMeal[.breakfast], 2)
        XCTAssertEqual(t.countByMeal[.lunch], 1)
        XCTAssertEqual(t.countByMeal[.snack], 1)
        XCTAssertEqual(t.countByMeal[.dinner], 0)
        XCTAssertEqual(t.kcal, 450)
        XCTAssertTrue(t.kcalIsPartial)
    }
    func testTotalsNotPartialWhenAllStated() {
        let store = InMemoryFoodLogStore(calendar: cal)
        parser.parse("had a 400 calorie salad and a 150 calorie soda", now: at(12)).draft!.confirm(into: store)
        let t = store.dayTotals(for: at(12))
        XCTAssertEqual(t.kcal, 550)
        XCTAssertFalse(t.kcalIsPartial)
    }
    func testTotalsNoCaloriesStated() {
        let store = InMemoryFoodLogStore(calendar: cal)
        parser.parse("had toast", now: at(8)).draft!.confirm(into: store)
        let t = store.dayTotals(for: at(8))
        XCTAssertNil(t.kcal)
        XCTAssertTrue(t.kcalIsPartial)
    }
    func testEmptyDayTotals() {
        let t = InMemoryFoodLogStore(calendar: cal).dayTotals(for: at(8))
        XCTAssertEqual(t.entryCount, 0)
        XCTAssertNil(t.kcal)
        XCTAssertFalse(t.kcalIsPartial)
    }
    func testEntriesForDayAreSeparate() {
        let store = InMemoryFoodLogStore(calendar: cal)
        parser.parse("had toast", now: at(8)).draft!.confirm(into: store)
        let tomorrow = cal.date(byAdding: .day, value: 1, to: at(8))!
        parser.parse("had rice", now: tomorrow).draft!.confirm(into: store)
        XCTAssertEqual(store.entries(for: at(8)).map { $0.item }, ["toast"])
        XCTAssertEqual(store.entries(for: tomorrow).map { $0.item }, ["rice"])
    }
    func testEntriesSortedByTime() {
        let store = InMemoryFoodLogStore(calendar: cal)
        parser.parse("had dinner rice at 7pm", now: at(8)).draft!.confirm(into: store)
        parser.parse("had toast at 8am", now: at(8)).draft!.confirm(into: store)
        XCTAssertEqual(store.entries(for: at(8)).map { $0.item }, ["toast", "dinner rice"])
    }
    func testUndoSingleEntry() {
        let store = InMemoryFoodLogStore(calendar: cal)
        let d = parser.parse("had eggs and toast", now: at(8)).draft!
        d.confirm(into: store)
        let removed = store.remove(id: d.entries[0].id)
        XCTAssertEqual(removed?.item, "eggs")
        XCTAssertEqual(store.entries(for: at(8)).map { $0.item }, ["toast"])
        XCTAssertNil(store.remove(id: d.entries[0].id))
    }
    func testUndoWholeSaveViaReceipt() {
        let store = InMemoryFoodLogStore(calendar: cal)
        parser.parse("had cereal", now: at(8)).draft!.confirm(into: store)
        let receipt = parser.parse("had eggs and toast", now: at(8)).draft!.confirm(into: store)
        XCTAssertEqual(store.entries(for: at(8)).count, 3)
        receipt.undo(in: store)
        XCTAssertEqual(store.entries(for: at(8)).map { $0.item }, ["cereal"])
        XCTAssertEqual(store.dayTotals(for: at(8)).entryCount, 1)
    }
}

