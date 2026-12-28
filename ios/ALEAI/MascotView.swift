import SwiftUI

struct MascotView: View {
    var state: MascotState
    var mouthOpen: Double = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: reduceMotion ? 1 : 1 / 30, paused: reduceMotion)) { timeline in
            let time = reduceMotion ? 0.4 : timeline.date.timeIntervalSinceReferenceDate
            Canvas { context, size in
                draw(context: &context, size: size, time: time)
            }
        }
        .accessibilityLabel("Ale, \(state.rawValue)")
    }

    private func draw(context: inout GraphicsContext, size: CGSize, time: TimeInterval) {
        let pose = Pose.make(state: state, time: time, mouthHint: mouthOpen)
        let scale = min(size.width / 240, size.height / 280)
        context.translateBy(x: (size.width - 240 * scale) / 2, y: (size.height - 280 * scale) / 2)
        context.scaleBy(x: scale, y: scale)

        if pose.confetti > 0.05 {
            for index in 0..<16 {
                let x = 18 + Double((index * 37) % 200)
                let y = (time * (28 + Double(index) * 3) + Double(index) * 17).truncatingRemainder(dividingBy: 250)
                let rect = CGRect(x: x, y: y, width: 6, height: 9)
                context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(confettiColor(index).opacity(pose.confetti)))
            }
        }

        if pose.treadmill > 0.05 {
            context.fill(Path(roundedRect: CGRect(x: 48, y: 236, width: 144, height: 16), cornerRadius: 8), with: .color(Color(red: 0.84, green: 0.86, blue: 0.89).opacity(pose.treadmill)))
        }

        context.translateBy(x: pose.bodyX, y: pose.bodyY)
        context.fill(Path(ellipseIn: CGRect(x: 58, y: 250, width: 124, height: 14)), with: .color(.black.opacity(0.08)))

        limb(&context, x: 98, y: 214, rotation: pose.legL, height: 36)
        limb(&context, x: 142, y: 214, rotation: pose.legR, height: 36)
        limb(&context, x: 68, y: 132 + pose.armLiftL, rotation: pose.armL, height: 58)
        context.fill(Path(ellipseIn: CGRect(x: 58, y: 86, width: 124, height: 140)), with: .color(AleTheme.cream))
        limb(&context, x: 172, y: 132 + pose.armLiftR, rotation: pose.armR, height: 58)

        context.fill(Path(ellipseIn: CGRect(x: 73, y: 45, width: 26, height: 26)), with: .color(Color(red: 0.91, green: 0.83, blue: 0.74)))
        context.fill(Path(ellipseIn: CGRect(x: 142, y: 43, width: 24, height: 24)), with: .color(Color(red: 0.91, green: 0.83, blue: 0.74)))
        context.fill(Path(ellipseIn: CGRect(x: 42, y: 36, width: 156, height: 144)), with: .color(Color(red: 0.92, green: 0.84, blue: 0.75)))
        context.fill(Path(ellipseIn: CGRect(x: 74, y: 54, width: 92, height: 84)), with: .color(Color(red: 1, green: 0.98, blue: 0.95)))

        context.fill(Path(ellipseIn: CGRect(x: 83, y: 103, width: 18, height: 11)), with: .color(Color(red: 0.95, green: 0.72, blue: 0.69).opacity(pose.blush)))
        context.fill(Path(ellipseIn: CGRect(x: 139, y: 103, width: 18, height: 11)), with: .color(Color(red: 0.95, green: 0.72, blue: 0.69).opacity(pose.blush)))

        eye(&context, x: 104, open: pose.eyeOpen, lookX: pose.eyeX, lookY: pose.eyeY)
        eye(&context, x: 136, open: pose.eyeOpen, lookX: pose.eyeX, lookY: pose.eyeY)

        if pose.mouthOpen > 0.1 {
            let height = 4 + pose.mouthOpen * 14
            context.fill(Path(ellipseIn: CGRect(x: 113, y: 118 - height / 2, width: 14, height: height)), with: .color(Color(red: 0.16, green: 0.14, blue: 0.12)))
        } else {
            var smile = Path()
            smile.move(to: CGPoint(x: 110, y: 116))
            smile.addQuadCurve(to: CGPoint(x: 130, y: 116), control: CGPoint(x: 120, y: 116 + pose.smile * 8))
            context.stroke(smile, with: .color(Color(red: 0.16, green: 0.14, blue: 0.12)), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
        }

        if pose.headphones > 0.05 {
            var band = Path()
            band.move(to: CGPoint(x: 78, y: 92))
            band.addQuadCurve(to: CGPoint(x: 162, y: 92), control: CGPoint(x: 120, y: 42))
            context.stroke(band, with: .color(.black.opacity(pose.headphones)), style: StrokeStyle(lineWidth: 8, lineCap: .round))
            context.fill(Path(roundedRect: CGRect(x: 66, y: 86, width: 18, height: 28), cornerRadius: 8), with: .color(.black.opacity(pose.headphones)))
            context.fill(Path(roundedRect: CGRect(x: 156, y: 86, width: 18, height: 28), cornerRadius: 8), with: .color(.black.opacity(pose.headphones)))
        }

        if pose.laptop > 0.05 {
            context.fill(Path(roundedRect: CGRect(x: 78, y: 188, width: 84, height: 52), cornerRadius: 8), with: .color(Color(red: 0.93, green: 0.94, blue: 0.96).opacity(pose.laptop)))
        }
        if pose.book > 0.05 {
            context.fill(Path(roundedRect: CGRect(x: 86, y: 196, width: 68, height: 46), cornerRadius: 6), with: .color(.white.opacity(pose.book)))
        }
        if pose.card > 0.05 {
            context.fill(Path(roundedRect: CGRect(x: 92, y: 188, width: 56, height: 36), cornerRadius: 8), with: .color(.white.opacity(pose.card)))
            context.fill(Path(roundedRect: CGRect(x: 112, y: 198, width: 5, height: 16), cornerRadius: 2), with: .color(AleTheme.blue.opacity(pose.card)))
            context.fill(Path(roundedRect: CGRect(x: 123, y: 198, width: 5, height: 16), cornerRadius: 2), with: .color(AleTheme.blue.opacity(pose.card)))
        }
        if pose.question > 0.05 {
            context.draw(Text("?").font(.system(size: 28, weight: .bold)).foregroundColor(AleTheme.blue.opacity(pose.question)), at: CGPoint(x: 186, y: 40))
        }
        if pose.zzz > 0.05 {
            context.draw(Text("z").font(.system(size: 18, weight: .semibold)).foregroundColor(.gray.opacity(pose.zzz)), at: CGPoint(x: 176, y: 40))
        }
        if pose.alert > 0.05 {
            context.draw(Text("!").font(.system(size: 20, weight: .bold)).foregroundColor(Color.red.opacity(pose.alert)), at: CGPoint(x: 180, y: 70))
        }
    }

    private func limb(_ context: inout GraphicsContext, x: Double, y: Double, rotation: Double, height: Double) {
        var copy = context
        copy.translateBy(x: x, y: y)
        copy.rotate(by: .degrees(rotation))
        copy.fill(Path(roundedRect: CGRect(x: -10, y: 0, width: 20, height: height), cornerRadius: 10), with: .color(AleTheme.cream))
    }

    private func eye(_ context: inout GraphicsContext, x: Double, open: Double, lookX: Double, lookY: Double) {
        let height = max(2, 18 * open)
        context.fill(Path(ellipseIn: CGRect(x: x - 7.5 + lookX, y: 94 - height / 2 + lookY, width: 15, height: height)), with: .color(.black))
        if open > 0.4 {
            context.fill(Path(ellipseIn: CGRect(x: x + lookX, y: 88 + lookY, width: 4.5, height: 4.5)), with: .color(.white))
        }
    }

    private func confettiColor(_ index: Int) -> Color {
        let colors = [AleTheme.blue, Color.orange, Color.pink, Color.green, Color.cyan]
        return colors[index % colors.count]
    }
}

private struct Pose {
    var bodyX = 0.0
    var bodyY = 0.0
    var armL = 12.0
    var armR = -12.0
    var armLiftL = 0.0
    var armLiftR = 0.0
    var legL = 0.0
    var legR = 0.0
    var eyeOpen = 1.0
    var eyeX = 0.0
    var eyeY = 0.0
    var smile = 0.7
    var mouthOpen = 0.0
    var blush = 0.85
    var laptop = 0.0
    var book = 0.0
    var headphones = 0.0
    var card = 0.0
    var question = 0.0
    var zzz = 0.0
    var alert = 0.0
    var confetti = 0.0
    var treadmill = 0.0

    static func make(state: MascotState, time: TimeInterval, mouthHint: Double) -> Pose {
        var pose = Pose()
        let wave = sin(time * .pi * 2)
        switch state {
        case .idle:
            pose.bodyY = wave * 1.5
        case .blinking:
            let phase = time.truncatingRemainder(dividingBy: 1.6) / 1.6
            pose.eyeOpen = phase > 0.35 && phase < 0.62 ? 0 : 1
        case .breathing:
            pose.bodyY = sin(time * 1.6) * 3
        case .listening:
            pose.headphones = 1
            pose.armR = -48
        case .thinking:
            pose.eyeX = -3
            pose.eyeY = -4
            pose.smile = 0.25
        case .talking:
            pose.mouthOpen = mouthHint > 0 ? mouthHint : abs(sin(time * 10)) * 0.7
            pose.headphones = 0.35
        case .walking:
            pose.legL = wave * 18
            pose.legR = -wave * 18
            pose.armL = -wave * 16
            pose.armR = wave * 16
            pose.bodyY = abs(wave) * -4
        case .running:
            pose.treadmill = 1
            pose.legL = sin(time * .pi * 4) * 28
            pose.legR = -sin(time * .pi * 4) * 28
            pose.bodyY = abs(sin(time * .pi * 4)) * -6
        case .typing:
            pose.laptop = 1
            pose.headphones = 1
            pose.armL = 42
            pose.armR = -42
            pose.armLiftL = 10
            pose.armLiftR = 10
        case .reading:
            pose.book = 1
            pose.eyeY = 4
        case .browsing:
            pose.armR = -50
            pose.eyeX = 3
        case .celebrating:
            pose.confetti = 1
            pose.armL = 150
            pose.armR = -150
            pose.bodyY = abs(wave) * -10
            pose.smile = 1
        case .confused:
            pose.question = 1
            pose.smile = -0.15
        case .sleeping:
            pose.eyeOpen = 0
            pose.zzz = 1
        case .waitingPermission:
            pose.card = 1
            pose.eyeY = -3
        case .error:
            pose.alert = 1
            pose.smile = -0.45
            pose.blush = 0.5
        }
        if state != .sleeping && state != .blinking {
            let phase = time.truncatingRemainder(dividingBy: 5.2)
            if phase > 0.2 && phase < 0.36 { pose.eyeOpen = 0.05 }
        }
        return pose
    }
}
