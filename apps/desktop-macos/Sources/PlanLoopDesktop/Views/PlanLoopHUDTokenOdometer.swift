/*
MIT License

Copyright (c) 2026 SaiHoninbo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import Foundation
import SwiftUI
import CodexUsageStatusCore

struct PlanLoopHUDDailyTokenObservation: Equatable {
    let sourceIsAvailable: Bool
    let observedAt: Date?
    let value: Int64?

    static func make(from snapshot: CodexUsageProjectionSnapshot) -> Self {
        let metric = snapshot.localTokenMetrics?.first { $0.label == "今日累積 token" }
        let rawValue = metric?.value ?? ""
        let digits = String(rawValue.filter(\.isNumber))
        let value = rawValue.hasSuffix("+") ? nil : Int64(digits)
        return Self(
            sourceIsAvailable: snapshot.availability == .available && value != nil,
            observedAt: snapshot.localTokenMetricsLastObservedAt,
            value: value
        )
    }
}

struct PlanLoopHUDDailyTokenFeedback: Equatable {
    let generation: UInt64
    let previousTokens: Int64
    let tokens: Int64
}

enum PlanLoopHUDTokenOdometerPolicy {
    static let maximumNumericValue: Int64 = 9_999_999_999
    static let normalDuration = 0.6
    static let reduceMotionDuration = 0.18

    static func displayText(for value: Int64?) -> String {
        guard let value else { return "—" }
        guard value <= maximumNumericValue else { return "9,999,999,999+" }
        let digits = String(value)
        var grouped = ""
        for (index, character) in digits.enumerated() {
            if index > 0 && (digits.count - index).isMultiple(of: 3) { grouped.append(",") }
            grouped.append(character)
        }
        return grouped
    }

    static func feedback(
        from previous: PlanLoopHUDDailyTokenObservation,
        to current: PlanLoopHUDDailyTokenObservation,
        generation: UInt64,
        calendar: Calendar = .current
    ) -> PlanLoopHUDDailyTokenFeedback? {
        guard previous.sourceIsAvailable,
              current.sourceIsAvailable,
              let previousTokens = previous.value,
              let tokens = current.value,
              tokens > previousTokens,
              let previousObservedAt = previous.observedAt,
              let observedAt = current.observedAt,
              observedAt > previousObservedAt,
              calendar.isDate(previousObservedAt, inSameDayAs: observedAt) else {
            return nil
        }
        return PlanLoopHUDDailyTokenFeedback(
            generation: generation,
            previousTokens: previousTokens,
            tokens: tokens
        )
    }

    static func slots(previous: Int64, current: Int64) -> [PlanLoopHUDTokenOdometerSlot] {
        let oldCharacters = Array(displayText(for: previous))
        let newCharacters = Array(displayText(for: current))
        let width = max(oldCharacters.count, newCharacters.count)
        let oldPadded = Array(repeating: Character(" "), count: width - oldCharacters.count) + oldCharacters
        let newPadded = Array(repeating: Character(" "), count: width - newCharacters.count) + newCharacters
        return (0..<width).map { index in
            PlanLoopHUDTokenOdometerSlot(
                offset: index,
                previousCharacter: oldPadded[index],
                currentCharacter: newPadded[index]
            )
        }
    }
}

struct PlanLoopHUDTokenOdometerSlot: Equatable, Identifiable {
    let offset: Int
    let previousCharacter: Character?
    let currentCharacter: Character

    var id: Int { offset }

    var isChangedDigit: Bool {
        guard let previousCharacter,
              previousCharacter != currentCharacter else { return false }
        return previousCharacter.isNumber && currentCharacter.isNumber
    }
}

struct PlanLoopHUDTokenReelPlan: Equatable {
    static let staggerStep = 0.02
    static let maximumStaggerDelay = 0.08

    let forwardSequence: [Int]
    let startDelay: Double

    var finalLandingIndex: Int { forwardSequence.count - 1 }

    static func make(
        previousCharacter: Character?,
        currentCharacter: Character,
        startDelay: Double = 0
    ) -> Self? {
        guard let previousDigit = previousCharacter?.wholeNumberValue,
              let currentDigit = currentCharacter.wholeNumberValue,
              (0...9).contains(previousDigit),
              (0...9).contains(currentDigit),
              previousDigit != currentDigit else {
            return nil
        }
        let delta = (currentDigit - previousDigit + 10) % 10
        let stepCount = 10 + delta
        let sequence = (0...stepCount).map { (previousDigit + $0) % 10 }
        return Self(
            forwardSequence: sequence,
            startDelay: min(max(0, startDelay), maximumStaggerDelay)
        )
    }

    static func startDelay(forChangedRankFromRight rank: Int) -> Double {
        min(Double(max(0, rank)) * staggerStep, maximumStaggerDelay)
    }
}

struct PlanLoopHUDTokenOdometer: View {
    let displayText: String
    let feedback: PlanLoopHUDDailyTokenFeedback?
    let scaleFactor: CGFloat
    let palette: PlanLoopHUDPalette
    let reduceMotion: Bool

    private var slots: [PlanLoopHUDTokenOdometerSlot] {
        if let feedback {
            return PlanLoopHUDTokenOdometerPolicy.slots(
                previous: feedback.previousTokens,
                current: feedback.tokens
            )
        }
        return Array(displayText).enumerated().map {
            PlanLoopHUDTokenOdometerSlot(offset: $0.offset, previousCharacter: nil, currentCharacter: $0.element)
        }
    }

    private var changedOffsetsFromRight: [Int] {
        slots.filter(\.isChangedDigit).map(\.offset).sorted(by: >)
    }

    private func reelPlan(for slot: PlanLoopHUDTokenOdometerSlot) -> PlanLoopHUDTokenReelPlan? {
        guard slot.isChangedDigit,
              let rank = changedOffsetsFromRight.firstIndex(of: slot.offset) else {
            return nil
        }
        return PlanLoopHUDTokenReelPlan.make(
            previousCharacter: slot.previousCharacter,
            currentCharacter: slot.currentCharacter,
            startDelay: PlanLoopHUDTokenReelPlan.startDelay(forChangedRankFromRight: rank)
        )
    }

    var body: some View {
        HStack(spacing: max(0.5, 1 * scaleFactor)) {
            ForEach(slots) { slot in
                digit(slot)
            }
        }
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityHidden(true)
        .accessibilityIdentifier("hud.token-odometer")
    }

    @ViewBuilder
    private func digit(_ slot: PlanLoopHUDTokenOdometerSlot) -> some View {
        if slot.currentCharacter.isNumber {
            let plan = reduceMotion ? nil : reelPlan(for: slot)
            Group {
                if let plan, let feedback {
                    reel(plan, currentDigit: slot.currentCharacter, generation: feedback.generation, offset: slot.offset)
                } else {
                    character(slot.currentCharacter, size: fontSize)
                        .frame(height: slotHeight)
                        .contentTransition(
                            slot.isChangedDigit && reduceMotion ? .opacity : .identity
                        )
                        .animation(
                            .easeOut(duration: PlanLoopHUDTokenOdometerPolicy.reduceMotionDuration),
                            value: feedback?.generation ?? 0
                        )
                }
            }
            .frame(width: slotWidth, height: slotHeight)
            .background(
                palette.elevatedSurface,
                in: RoundedRectangle(cornerRadius: max(2.5, 4 * scaleFactor), style: .continuous)
            )
            .overlay {
                RoundedRectangle(cornerRadius: max(2.5, 4 * scaleFactor), style: .continuous)
                    .stroke(palette.tokenHeroBorder.opacity(plan == nil ? 0.72 : 1), lineWidth: max(0.6, 0.8 * scaleFactor))
            }
        } else {
            character(slot.currentCharacter, size: fontSize)
                .foregroundStyle(slot.currentCharacter == "+" ? palette.primaryText : palette.secondaryText)
                .frame(
                    width: slot.currentCharacter == "+" ? max(8, 12 * scaleFactor) : separatorWidth,
                    height: slotHeight,
                )
        }
    }

    private func reel(
        _ plan: PlanLoopHUDTokenReelPlan,
        currentDigit: Character,
        generation: UInt64,
        offset: Int
    ) -> some View {
        PlanLoopHUDTokenReelDigit(
            sequence: plan.forwardSequence,
            startDelay: plan.startDelay,
            generation: generation,
            offset: offset,
            scaleFactor: scaleFactor,
            palette: palette,
            fallbackCharacter: currentDigit
        )
    }

    private func character(_ value: Character, size: CGFloat) -> some View {
        Text(String(value == " " ? Character("\u{00A0}") : value))
            .font(.system(size: size, weight: .bold, design: .rounded))
            .foregroundStyle(palette.primaryText)
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.42)
            .allowsTightening(true)
    }

    private var fontSize: CGFloat { max(12, 19 * scaleFactor) }
    private var slotHeight: CGFloat { max(19, 26 * scaleFactor) }
    private var slotWidth: CGFloat { max(12, 16 * scaleFactor) }
    private var separatorWidth: CGFloat { max(3, 5 * scaleFactor) }
}

private struct PlanLoopHUDTokenReelDigit: View {
    let sequence: [Int]
    let startDelay: Double
    let generation: UInt64
    let offset: Int
    let scaleFactor: CGFloat
    let palette: PlanLoopHUDPalette
    let fallbackCharacter: Character

    @State private var animatedStep = 0

    private var slotHeight: CGFloat { max(19, 26 * scaleFactor) }
    private var slotWidth: CGFloat { max(12, 16 * scaleFactor) }
    private var fontSize: CGFloat { max(12, 19 * scaleFactor) }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(sequence.enumerated()), id: \.offset) { _, digit in
                Text(String(digit))
                    .font(.system(size: fontSize, weight: .bold, design: .rounded))
                    .foregroundStyle(palette.primaryText)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.42)
                    .allowsTightening(true)
                    .frame(height: slotHeight, alignment: .center)
            }
        }
        .fixedSize(horizontal: true, vertical: true)
        .offset(y: -CGFloat(animatedStep) * slotHeight)
        .frame(width: slotWidth, height: slotHeight, alignment: .top)
        .clipped()
        .id("\(generation)-\(offset)")
        .onAppear {
            var transaction = Transaction()
            transaction.animation = nil
            withTransaction(transaction) { animatedStep = 0 }
            DispatchQueue.main.async {
                withAnimation(.easeOut(duration: PlanLoopHUDTokenOdometerPolicy.normalDuration).delay(startDelay)) {
                    animatedStep = max(0, sequence.count - 1)
                }
            }
        }
        .accessibilityLabel(String(fallbackCharacter))
    }
}


struct PlanLoopHUDComposerButtonStyle: ButtonStyle {
    let palette: PlanLoopHUDPalette
    let fill: Color
    let foreground: Color
    let isEnabled: Bool
    let isOutlined: Bool
    let isHovered: Bool
    let reduceMotion: Bool

    func makeBody(configuration: Configuration) -> some View {
        let backgroundColor: Color
        if isEnabled && !isOutlined {
            backgroundColor = fill.opacity(isHovered ? palette.actionHoverOpacity : palette.filledActionOpacity)
        } else {
            backgroundColor = isHovered && isEnabled ? palette.controlSurface : palette.neutralActionSurface
        }
        let pressedDelta = isOutlined
            ? 0.12
            : max(0.10, palette.actionPressedOpacity - palette.filledActionOpacity)

        return configuration.label
            .foregroundStyle(isEnabled ? (isOutlined ? palette.primaryText : foreground) : palette.primaryText)
            .background {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(backgroundColor)
            }
            .overlay {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .stroke(
                        isOutlined
                            ? palette.border.opacity(isEnabled ? 0.72 : 0.32)
                            : fill.opacity(isHovered ? palette.actionPressedOpacity : palette.actionHoverOpacity),
                        lineWidth: 0.8,
                    )
            }
            .overlay {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(palette.primaryText.opacity(configuration.isPressed && isEnabled ? pressedDelta : 0))
            }
            .opacity(isEnabled ? 1 : palette.disabledActionOpacity)
            .scaleEffect(configuration.isPressed && isEnabled ? 0.985 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.08), value: configuration.isPressed)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: isHovered)
    }
}
