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
        versionCode = 2
        versionName = "0.2-test"
    }

    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/jornadaAssets"))
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.google.android.gms:play-services-location:21.3.0")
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
            "const duration = Math.max(0, (item.end ?? at) - item.start);\n    counts[item.type] += duration;\n    if (item.type === \"moving\") counts.drive += duration;",
            "const duration = Math.max(0, (item.end ?? at) - item.start);\n    if (item.type === \"gap\") {\n      counts.gap += duration;\n      if (item.category === \"break\") counts.rest += duration;\n      const carried = item.category === \"moving\" ? \"moving\" : \"stopped\";\n      counts[carried] += duration;\n      if (carried === \"moving\") {\n        counts.drive += duration;\n        const cycleStart = state.cycleStartedAt ?? item.start;\n        counts.cycle += Math.max(0, (item.end ?? at) - Math.max(item.start, cycleStart));\n      }\n    } else {\n      counts[item.type] += duration;\n      if (item.type === \"moving\") counts.drive += duration;\n    }"
        )
        js = js.replace(
            "if (state.active && state.last) { segment(\"gap\", state.last); save(); }",
            "if (state.active && state.last) { const carried = motion ?? (current()?.type === \"moving\" ? \"moving\" : \"stopped\"); segment(\"gap\", state.last); if (current()?.type === \"gap\" && !current().category) current().category = carried; save(); }"
        )
        js = js.replace(
            "const observed = !Number.isFinite(speed) ? null : speed >= 8 / 3.6 ? \"moving\" :",
            "if (Number.isFinite(speed)) { state.speedKmh = Math.round(Math.max(0, speed * 3.6)); state.speedAt = at; }\n  const observed = !Number.isFinite(speed) ? null : speed >= 8 / 3.6 ? \"moving\" :"
        )
        js = js.replace(
            "metrics: metrics(state.active, state.last), pending: state.pending, message });",
            "metrics: metrics(state.active, now()), speedKmh: state.speedAt && now() - state.speedAt <= 8000 ? state.speedKmh : null, pending: state.pending, message });"
        )
        js = js.replace(
            "metrics: metrics(state.active, now()), speedKmh: state.speedAt && now() - state.speedAt <= 8000 ? state.speedKmh : null, pending: state.pending, message });",
            "metrics: metrics(state.active, now()), speedKmh: state.speedAt && now() - state.speedAt <= 8000 ? state.speedKmh : null, lastTrip: state.lastTrip, pending: state.pending, message });"
        )
        js = js.replace(
            "state.drive = state.active.metrics.drive;\n    (state.pending ??= []).push(state.active);",
            "state.drive = state.active.metrics.drive;\n    state.lastTrip = { start: state.active.start, end: at };\n    (state.pending ??= []).push(state.active);"
        )
        check(js.contains("speedKmh: state.speedAt && now() - state.speedAt <= 8000")) { "Falha ao preparar o velocímetro GPS." }
        check(js.contains("const carried = item.category === \"moving\" ? \"moving\" : \"stopped\";")) { "Falha ao contabilizar períodos sem leitura do GPS." }
        check(js.contains("lastTrip: state.lastTrip")) { "Falha ao manter o total da última viagem." }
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
        timerJs = timerJs.replace(
            "txt(\"gps\", latest.running ? \"GPS monitorando\" : latest.wanted ? \"GPS aguardando\" : \"GPS desligado\");",
            "txt(\"gps\", latest.running ? \"GPS monitorando\" : latest.wanted ? \"GPS aguardando\" : \"GPS desligado\");\n  txt(\"vehicleSpeed\", latest.speedKmh == null ? \"-- km/h\" : `\${latest.speedKmh} km/h`);"
        )
        check(timerJs.contains("txt(\"vehicleSpeed\", latest.speedKmh == null")) { "Falha ao mostrar a velocidade do veículo." }
        app.writeText(timerJs)

        val page = target.resolve("index.html")
        var html = page.readText()
        html = html.replace(
            "<div><span id=\"restLabel\">Última pausa</span><strong id=\"rest\">00:00</strong></div>\n</div>\n<p id=\"hint\"",
            "<div><span id=\"restLabel\">Última pausa</span><strong id=\"rest\">00:00:00</strong></div>\n<div><span>Tempo total da viagem</span><strong id=\"elapsed\">00:00:00</strong></div>\n</div>\n<p id=\"hint\""
        )
        check(html.contains("id=\"elapsed\"")) { "Falha ao incluir o cronômetro total na tela." }
        html = html.replace(
            "<span class=\"badge\" id=\"gps\">GPS desligado</span>",
            "<span class=\"speedBadge\" id=\"vehicleSpeed\">-- km/h</span><span class=\"badge\" id=\"gps\">GPS desligado</span>"
        )
        check(html.contains("id=\"vehicleSpeed\"")) { "Falha ao colocar a velocidade no topo." }
        page.writeText(html)

        val style = target.resolve("style.css")
        var css = style.readText()
        css = css.replace(".metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:22px 0 12px}", ".metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:22px 0 12px}")
        css = css.replace(".columns{display:grid;grid-template-columns:1fr 1fr;", ".speedBadge{border:1px solid #d9f284;border-radius:999px;color:#d9f284;padding:3px 8px;font-size:.82rem;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}.columns{display:grid;grid-template-columns:1fr 1fr;")
        css = css.replace("@media(max-width:730px){.columns{grid-template-columns:1fr}", "@media(max-width:730px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.columns{grid-template-columns:1fr}")
        check(css.contains("grid-template-columns:repeat(4,minmax(0,1fr))")) { "Falha ao ajustar os cartões do cronômetro." }
        style.writeText(css)
    }
}

tasks.named("preBuild").configure { dependsOn(packageWebApp) }
