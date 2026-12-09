plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "br.com.wsdevtech.jornada"
    compileSdk = 36

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    defaultConfig {
        applicationId = "br.com.wsdevtech.jornada.teste.alertas"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1-test"
    }

    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/jornadaAssets"))
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
}

val packageWebApp by tasks.registering {
    val source = rootProject.projectDir.parentFile.resolve("dist/versao")
    val output = layout.buildDirectory.dir("generated/jornadaAssets/www")
    inputs.dir(source)
    outputs.dir(output)
    doLast {
        val target = output.get().asFile
        target.deleteRecursively()
        target.mkdirs()
        source.copyRecursively(target, overwrite = true)
        val device = target.resolve("web-device.js")
        var js = device.readText()
        js = js.replace(
            "function stop() {\n  if (watch !== null) navigator.geolocation.clearWatch(watch);\n  watch = null;\n  gap();\n}",
            "function stop() {\n  if (watch !== null && watch !== -1) navigator.geolocation.clearWatch(watch);\n  if (watch === -1) window.AndroidJornadaNative?.stopTracking();\n  watch = null;\n  gap();\n}\n\nfunction nativeSamples() {\n  if (!window.AndroidJornadaNative || watch !== -1) return;\n  try { for (const point of JSON.parse(window.AndroidJornadaNative.drainFixes() || '[]')) sample({timestamp: point.t, coords: {latitude: point.a, longitude: point.o, accuracy: point.c, speed: point.v}}); } catch {}\n}"
        )
        js = js.replace(
            "function start() {\n  if (!owner || !state.wanted || watch !== null || document.hidden) return;",
            "function start() {\n  if (!owner || !state.wanted || watch !== null) return;\n  if (window.AndroidJornadaNative) {\n    if (window.AndroidJornadaNative.startTracking()) { watch = -1; message = 'GPS ativo em segundo plano.'; nativeSamples(); }\n    else message = 'Permita localização e notificações para iniciar o GPS.';\n    return;\n  }\n  if (document.hidden) return;"
        )
        js = js.replace("now() - at > GPS_GAP", "now() - at > (window.AndroidJornadaNative ? 86400000 : GPS_GAP)")
        js = js.replace(
            "openAccountPage(url) { window.open(url, \"_blank\", \"noopener,noreferrer\"); }",
            "notificationSettings() { window.AndroidJornadaNative?.notificationSettings(); },\n  nativeAlert(text) { window.AndroidJornadaNative?.notifyAlert(text); },\n  openAccountPage(url) { window.open(url, \"_blank\", \"noopener,noreferrer\"); }"
        )
        js = js.replace(
            "setInterval(() => { if (previous && now() - previous > GPS_GAP) gap(); }, 2000);\ndocument.addEventListener(\"visibilitychange\", () => { if (document.hidden) gap(); else start(); });\nwindow.addEventListener(\"pagehide\", stop);",
            "setInterval(() => { nativeSamples(); if (previous && now() - previous > GPS_GAP && !(window.AndroidJornadaNative && document.hidden)) gap(); }, 2000);\ndocument.addEventListener(\"visibilitychange\", () => { if (window.AndroidJornadaNative) { if (!document.hidden) { nativeSamples(); start(); } } else if (document.hidden) gap(); else start(); });\nwindow.addEventListener(\"pagehide\", () => { if (!window.AndroidJornadaNative) stop(); });"
        )
        js += "\nwindow.__nativePermissionDenied = () => { watch = null; message = 'Permissão negada. Ative localização e notificações nas configurações do Android.'; };\n"
        device.writeText(js)

        val app = target.resolve("app.js")
        var appJs = app.readText()
        appJs = appJs.replace(
            "if (!isAndroid && alert && reachedWebAlert !== alert && latest.running) {\n    reachedWebAlert = alert;\n    if (typeof Notification !== \"undefined\" && Notification.permission === \"granted\") {\n      navigator.serviceWorker?.ready.then((worker) => worker.showNotification(\"Aviso de direção\", { body: alert })).catch(() => {});\n    }\n  }",
            "if (alert && reachedWebAlert !== alert && latest.running) {\n    reachedWebAlert = alert;\n    if (isAndroid) device.nativeAlert?.(alert);\n    else if (typeof Notification !== \"undefined\" && Notification.permission === \"granted\") {\n      navigator.serviceWorker?.ready.then((worker) => worker.showNotification(\"Aviso de direção\", { body: alert })).catch(() => {});\n    }\n  }"
        )
        check(appJs.contains("if (isAndroid) device.nativeAlert?.(alert)")) { "Falha ao ligar os avisos de direção às notificações nativas." }
        check(js.contains("nativeAlert(text) { window.AndroidJornadaNative?.notifyAlert(text); }")) { "Falha ao adicionar a ponte de avisos nativos." }
        app.writeText(appJs)

        var timeJs = device.readText()
        timeJs = timeJs.replace(
            "metrics: metrics(state.active, state.last), pending: state.pending, message });",
            "metrics: metrics(state.active, state.last && now() - state.last <= GPS_GAP ? now() : state.last), pending: state.pending, message });"
        )
        timeJs = timeJs.replace(
            "metrics: metrics(state.active, state.last && now() - state.last <= GPS_GAP ? now() : state.last), pending: state.pending, message });",
            "metrics: metrics(state.active, state.last && now() - state.last <= GPS_GAP ? now() : state.last), lastTrip: state.lastTrip, pending: state.pending, message });"
        )
        timeJs = timeJs.replace(
            "state.drive = state.active.metrics.drive;\n    (state.pending ??= []).push(state.active);",
            "state.drive = state.active.metrics.drive;\n    state.lastTrip = { start: state.active.start, end: at };\n    (state.pending ??= []).push(state.active);"
        )
        check(timeJs.contains("state.last && now() - state.last <= GPS_GAP ? now() : state.last")) { "Falha ao atualizar o cronômetro em tempo real." }
        check(timeJs.contains("lastTrip: state.lastTrip")) { "Falha ao manter o total da última viagem." }
        device.writeText(timeJs)

        var timerJs = app.readText()
        timerJs = timerJs.replace(
            "const minutes = Math.floor(Math.max(0, milliseconds) / 60000);\n  return `\${String(Math.floor(minutes / 60)).padStart(2, \"0\")}:\${String(minutes % 60).padStart(2, \"0\")}`;",
            "const seconds = Math.floor(Math.max(0, milliseconds) / 1000);\n  return `\${String(Math.floor(seconds / 3600)).padStart(2, \"0\")}:\${String(Math.floor((seconds % 3600) / 60)).padStart(2, \"0\")}:\${String(seconds % 60).padStart(2, \"0\")}`;"
        )
        check(timerJs.contains("const seconds = Math.floor(Math.max(0, milliseconds) / 1000);")) { "Falha ao ativar a exibição de segundos." }
        timerJs = timerJs.replace(
            "txt(\"stopped\", time(metrics.stopped));",
            "txt(\"stopped\", time(metrics.stopped));\n  txt(\"elapsed\", time(active ? Math.max(0, (active.end ?? Date.now()) - active.start) : latest.lastTrip ? latest.lastTrip.end - latest.lastTrip.start : 0));"
        )
        check(timerJs.contains("latest.lastTrip ? latest.lastTrip.end - latest.lastTrip.start : 0")) { "Falha ao manter o cronômetro após encerrar a viagem." }
        app.writeText(timerJs)

        val page = target.resolve("index.html")
        var html = page.readText()
        html = html.replace(
            "<div><span>Parado na jornada</span><strong id=\"stopped\">00:00</strong></div>\n</div>\n<p id=\"hint\"",
            "<div><span>Parado na jornada</span><strong id=\"stopped\">00:00:00</strong></div>\n<div><span>Tempo total da viagem</span><strong id=\"elapsed\">00:00:00</strong></div>\n</div>\n<p id=\"hint\""
        )
        check(html.contains("id=\"elapsed\"")) { "Falha ao incluir o cronômetro total na tela." }
        page.writeText(html)

        val style = target.resolve("style.css")
        var css = style.readText()
        css = css.replace(".metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:22px 0 12px}", ".metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:22px 0 12px}")
        css = css.replace("@media(max-width:730px){.columns{grid-template-columns:1fr}", "@media(max-width:730px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.columns{grid-template-columns:1fr}")
        check(css.contains("grid-template-columns:repeat(4,minmax(0,1fr))")) { "Falha ao ajustar os cartões do cronômetro." }
        style.writeText(css)
    }
}

tasks.named("preBuild").configure { dependsOn(packageWebApp) }
