import SwiftUI

struct ContentView: View {
    @StateObject private var model = AppModel()

    var body: some View {
        ZStack {
            if model.running {
                ARMeasureView(model: model).ignoresSafeArea()
                VStack {
                    statusBar
                    Spacer()
                    Text(model.lastResult)
                        .font(.system(size: 22, weight: .semibold, design: .rounded))
                        .padding(.horizontal, 16).padding(.vertical, 8)
                        .background(.black.opacity(0.55), in: Capsule())
                        .padding(.bottom, 24)
                }.padding(.top, 8)
            } else {
                connectForm
            }
        }
        .preferredColorScheme(.dark)
    }

    private var statusBar: some View {
        HStack(spacing: 14) {
            dot("Serwer", model.connected)
            dot("MatePad", model.peer)
            Text(model.tracking).font(.caption).foregroundStyle(.secondary)
            Spacer()
            Button("Rozłącz") { model.stop() }
                .font(.caption).padding(.horizontal, 12).padding(.vertical, 6)
                .background(.white.opacity(0.12), in: Capsule())
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(.black.opacity(0.4), in: Capsule())
        .padding(.horizontal, 12)
    }

    private func dot(_ label: String, _ on: Bool) -> some View {
        HStack(spacing: 5) {
            Circle().fill(on ? .green : .red).frame(width: 9, height: 9)
            Text(label).font(.caption)
        }
    }

    private var connectForm: some View {
        VStack(spacing: 18) {
            Text("DOMENA SCAN").font(.system(size: 20, weight: .bold)).tracking(4)
            Text("Sensor LiDAR (iPhone)").foregroundStyle(.secondary).font(.subheadline)

            if !AppModel.deviceHasLidar {
                Text("Uwaga: to urządzenie nie ma LiDAR. Pomiar głębi nie zadziała.")
                    .font(.footnote).foregroundStyle(.orange).multilineTextAlignment(.center)
            }

            VStack(spacing: 12) {
                field("Serwer", text: $model.serverURL, keyboard: .URL)
                field("Pokój", text: $model.room, keyboard: .default)
                Text("Domyślnie chmura (wss://domena.kingops.eu/ws). Tablet musi mieć ten sam „pokój”.")
                    .font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }.frame(maxWidth: 320)

            Button {
                model.start()
            } label: {
                Text("Połącz").font(.headline).frame(maxWidth: 320).padding(.vertical, 14)
                    .background(Color.blue, in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .padding(24)
    }

    private func field(_ title: String, text: Binding<String>, keyboard: UIKeyboardType) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            TextField(title, text: text)
                .keyboardType(keyboard).autocorrectionDisabled().textInputAutocapitalization(.never)
                .padding(12).background(.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
        }
    }
}
